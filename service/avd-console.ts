import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_RESPONSE_BYTES = 4096;
const MAX_TOKEN_BYTES = 256;
const unavailable = () => new Error("Could not verify the local emulator console.");

export function supportsExternalAvdStop() {
  return (process.platform === "darwin" || process.platform === "linux") &&
    ["ADB_SERVER_SOCKET", "ANDROID_ADB_SERVER_ADDRESS", "ANDROID_ADB_SERVER_PORT", "ADB_SERVER_PORT", "ADB_SERVER_HOST"]
      .every((key) => process.env[key] === undefined);
}

export function consolePort(serial: unknown): number | null {
  if (typeof serial !== "string" || !/^emulator-[0-9]{4}(?![\s\S])/.test(serial)) return null;
  const port = Number(serial.slice("emulator-".length));
  return port >= 5554 && port <= 5584 && port % 2 === 0 ? port : null;
}

async function authToken() {
  // Do not use a path advertised by the console. Nonblocking + regular file
  // prevents a substituted pipe from hanging prepare; bound the read as well.
  const file = await open(join(homedir(), ".emulator_console_auth_token"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw unavailable();
    const bytes = Buffer.alloc(MAX_TOKEN_BYTES + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const token = bytes.subarray(0, size).toString("utf8");
    if (size > MAX_TOKEN_BYTES || !/^[!-~]+(?:\r?\n)?(?![\s\S])/.test(token)) throw unavailable();
    return token.replace(/\r?\n$/, "");
  } finally { await file.close(); }
}

const banner = (lines: string[]) =>
  lines.length === 5 && lines[0] === "Android Console: Authentication required" &&
  lines[1] === "Android Console: type 'auth <auth_token>' to authenticate" &&
  lines[2] === "Android Console: you can find your <auth_token> in " &&
  /^'[^'\r\n]+'$/.test(lines[3]) && lines[4] === "OK";
const helpLine = "Android Console: type 'help' for a list of commands";
const authenticated = (lines: string[]) => lines.length === 2 && lines[0] === helpLine && lines[1] === "OK";

type Waiter = {
  lines: string[];
  accepts: (lines: string[]) => boolean;
  terminal: boolean;
  finish: () => void;
  fail: () => void;
};

export class AvdConsole {
  private waiter?: Waiter;
  private incoming = Buffer.alloc(0);
  private received = 0;
  private closed = false;

  private constructor(private socket: Socket) {
    socket.on("data", (data: Buffer) => this.receive(data));
    socket.on("error", () => this.close());
    socket.on("end", () => this.close());
    socket.on("close", () => this.close());
  }

  get isOpen() { return !this.closed && !this.socket.destroyed && !this.socket.readableEnded && this.socket.writable; }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.waiter?.fail();
    this.socket.destroy();
  }

  private receive(data: Buffer) {
    const waiter = this.waiter;
    this.received += data.length;
    if (!waiter || this.received > MAX_RESPONSE_BYTES) return this.close();
    this.incoming = Buffer.concat([this.incoming, data]);
    let newline: number;
    while ((newline = this.incoming.indexOf(10)) !== -1) {
      const line = this.incoming.subarray(0, newline).toString("utf8").replace(/\r$/, "");
      this.incoming = this.incoming.subarray(newline + 1);
      waiter.lines.push(line);
      if (/^KO(?:$|:)/.test(line)) return this.close();
      if (/^OK(?:$|:)/.test(line)) {
        // No data may be carried into a later command's reply. The exact
        // final kill acknowledgment has no later command; AOSP can append OK.
        if (!waiter.accepts(waiter.lines) || (!waiter.terminal && this.incoming.length)) return this.close();
        waiter.finish();
        return;
      }
    }
  }

  private expectReply(accepts: Waiter["accepts"], signal: AbortSignal, write?: () => void, terminal = false) {
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted || !this.isOpen || this.waiter) return reject(unavailable());
      const settle = (settled: () => void) => {
        this.waiter = undefined;
        signal.removeEventListener("abort", cancel);
        settled();
      };
      const cancel = () => this.close();
      this.waiter = {
        lines: [], accepts, terminal, finish: () => settle(resolve), fail: () => settle(() => reject(unavailable())),
      };
      signal.addEventListener("abort", cancel, { once: true });
      try { write?.(); } catch { this.close(); }
    });
  }

  static async prepare(port: number, name: string, signal: AbortSignal,
    verify: () => Promise<void>, allowed: () => boolean) {
    let peer: AvdConsole | undefined;
    try {
      const token = await authToken();
      await verify();
      if (signal.aborted || !allowed()) throw unavailable();
      peer = new AvdConsole(createConnection({ host: "127.0.0.1", port, family: 4 }));
      const console = peer;
      await console.expectReply(banner, signal);
      await console.expectReply((lines) => lines.length === 2 && lines[0] === name && lines[1] === "OK",
        signal, () => console.socket.write("avd name\n"));
      await console.expectReply(authenticated, signal, () => {
        if (!allowed()) throw unavailable();
        console.socket.write(`auth ${token}\n`);
      });
      if (!console.isOpen || signal.aborted || !allowed()) throw unavailable();
      return console;
    } catch {
      peer?.close();
      throw unavailable();
    }
  }

  async kill(signal: AbortSignal, allowed: () => boolean) {
    let dispatched = false;
    try {
      await this.expectReply((lines) => lines.length === 1 && lines[0] === "OK: killing emulator, bye bye", signal, () => {
        // This is synchronous with the write on the retained socket. No
        // reconnect, asynchronous check or fallback may occur here.
        if (signal.aborted || !this.isOpen || !allowed()) throw unavailable();
        dispatched = true;
        this.socket.write("kill\n");
      }, true);
    } catch {
      if (dispatched) throw new Error("The emulator stop outcome is unknown. Check its status before trying again.");
      throw unavailable();
    }
  }
}
