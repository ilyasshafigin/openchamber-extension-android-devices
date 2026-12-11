import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";

const MAX_LINE_BYTES = 1024 * 1024;
const MAX_PENDING = 16;
const REQUEST_TIMEOUT_MS = 2000;
type Command = { cmd: "screenrecord"; op: "status" | "stop" } |
  { cmd: "screenrecord"; op: "start"; path: string; format: "mp4"; fps: 15; maxSeconds: 600 };
type ScreenrecordEvent = { path: string; state: "stopped" | "failed" };
type Pending = { resolve: (result: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };

export class SimulatorControlRejected extends Error {
  constructor() { super("Android Simulator control request failed."); }
}

/** Internal JSONL channel; it never executes a subprocess or forwards raw wire responses to HTTP. */
export class SimulatorControl {
  private readonly prefix = `android-devices-${randomUUID()}`;
  private sequence = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly recordObservers = new Set<{ event: (event: ScreenrecordEvent) => void; closed: () => void }>();
  private readonly line = Buffer.allocUnsafe(MAX_LINE_BYTES);
  private length = 0;
  private discard: boolean;
  private closed = false;

  constructor(
    private readonly stdout: Readable,
    private readonly stdin: Writable,
    private readonly signal: AbortSignal,
    discardPartialLine = false,
    private readonly onClosed = () => {},
  ) {
    this.discard = discardPartialLine;
    stdout.on("data", this.read);
    stdout.once("end", this.close);
    stdout.once("close", this.close);
    stdout.once("error", this.close);
    stdin.once("finish", this.close);
    stdin.once("close", this.close);
    stdin.once("error", this.close);
    signal.addEventListener("abort", this.close, { once: true });
    if (signal.aborted || stdout.destroyed || stdout.readableEnded || !stdin.writable) this.close();
  }

  get available() { return !this.closed && this.stdin.writable; }

  observeScreenrecord(event: (event: ScreenrecordEvent) => void, closed: () => void) {
    const observer = { event, closed };
    if (this.closed) closed();
    else this.recordObservers.add(observer);
    return () => { this.recordObservers.delete(observer); };
  }

  request(command: Command, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
    if (this.closed || !this.stdin.writable || this.stdin.writableNeedDrain || this.pending.size >= MAX_PENDING) {
      return Promise.reject(new Error("Android Simulator control is unavailable."));
    }
    const id = `${this.prefix}-${++this.sequence}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Android Simulator control request timed out."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.stdin.write(`${JSON.stringify({ ...command, id })}\n`, (error) => {
          if (error) this.close();
        });
      } catch { this.close(); }
    });
  }

  private readonly close = () => {
    if (this.closed) return;
    this.closed = true;
    this.signal.removeEventListener("abort", this.close);
    this.stdout.off("data", this.read);
    this.stdout.resume();
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error("Android Simulator control closed."));
    }
    this.pending.clear();
    for (const observer of this.recordObservers) observer.closed();
    this.recordObservers.clear();
    this.onClosed();
  };

  private readonly read = (chunk: Buffer) => {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(0x0a, start);
      const boundary = end < 0 ? chunk.length : end;
      if (!this.discard) {
        const bytes = boundary - start;
        if (this.length + bytes > MAX_LINE_BYTES) this.discard = true;
        else {
          chunk.copy(this.line, this.length, start, boundary);
          this.length += bytes;
        }
      }
      if (end < 0) return;
      if (!this.discard) this.receive(this.line.toString("utf8", 0, this.length));
      this.length = 0;
      this.discard = false;
      start = end + 1;
    }
  };

  private receive(line: string) {
    let value: unknown;
    try { value = JSON.parse(line); }
    catch { return; }
    if (!value || typeof value !== "object") return;
    if ("event" in value) {
      if (value.event === "screenrecord" && "path" in value && typeof value.path === "string" &&
          "format" in value && value.format === "mp4" &&
          "state" in value && (value.state === "stopped" || value.state === "failed")) {
        const event: ScreenrecordEvent = { path: value.path, state: value.state };
        for (const observer of this.recordObservers) observer.event(event);
      }
      return;
    }
    if (!("id" in value) || typeof value.id !== "string" || !("ok" in value) || typeof value.ok !== "boolean") return;
    const pending = this.pending.get(value.id);
    if (!pending) return;
    this.pending.delete(value.id);
    clearTimeout(pending.timer);
    if (value.ok && "result" in value) pending.resolve(value.result);
    else if (!value.ok) pending.reject(new SimulatorControlRejected());
    else pending.reject(new Error("Android Simulator control returned an invalid reply."));
  }
}

export function isScreenrecordStatus(result: unknown) {
  return !!result && typeof result === "object" && "state" in result &&
    (result.state === "idle" || result.state === "recording");
}
