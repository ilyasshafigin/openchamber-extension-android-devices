import { lstatSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const REPORT_SECONDS = 5;
const REPORT_DEADLINE_MS = 90_000;
const MAX_SOCKET_BYTES = 100;

export type AvdStartReport = {
  argument: string; readonly serial: string | undefined; readonly available: boolean;
  settled: Promise<void>; close: () => void;
};

/** One private, read-only handshake with the emulator process. Never uses TCP. */
export async function prepareAvdStartReport(signal: AbortSignal): Promise<AvdStartReport | undefined> {
  if (signal.aborted) return;
  let directory: string;
  try { directory = mkdtempSync(join(tmpdir(), "oc-a-")); }
  catch { return; }
  const path = join(directory, "r");
  const server = createServer();
  let client: Socket | undefined;
  let serial: string | undefined;
  let closed = false;
  let listened!: (success: boolean) => void;
  const listening = new Promise<boolean>((resolve) => { listened = resolve; });
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => { settle = resolve; });
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    clearTimeout(timer);
    client?.destroy();
    server.close();
    try { rmSync(directory, { recursive: true, force: true }); }
    catch { /* Best-effort teardown of our private temporary directory. */ }
    listened(false);
    settle();
  };
  // The emulator can take substantial time to reach its console report.
  // max= limits its connection attempts once it arrives, not that boot time.
  const timer = setTimeout(close, REPORT_DEADLINE_MS);
  timer.unref();
  signal.addEventListener("abort", close, { once: true });
  server.on("error", close);
  server.on("connection", (socket) => {
    if (closed || client) { socket.destroy(); return; }
    client = socket;
    let text = "";
    socket.on("error", close);
    socket.on("close", close);
    socket.on("data", (chunk: Buffer) => {
      if (text.length + chunk.length > 4) { close(); return; }
      text += chunk.toString("latin1");
    });
    socket.once("end", () => {
      const port = /^[0-9]{4}(?![\s\S])/.test(text) ? Number(text) : 0;
      if (port >= 5554 && port <= 5682 && port % 2 === 0) serial = `emulator-${port}`;
      close();
    });
  });
  try {
    const mode = lstatSync(directory).mode & 0o777;
    if (mode !== 0o700 || !isAbsolute(path) || path.includes(",") || Buffer.byteLength(path) > MAX_SOCKET_BYTES) {
      close();
      return;
    }
    server.listen(path, () => {
      // An abort before the listen callback must not leave a late listener.
      if (closed) server.close();
      else listened(true);
    });
    if (!await listening || closed) return;
  } catch { close(); return; }
  return {
    argument: `unix:${path},max=${REPORT_SECONDS}`,
    get serial() { return serial; },
    get available() { return !closed && server.listening && !client; },
    settled,
    close,
  };
}
