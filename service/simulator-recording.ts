import { randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, linkSync, lstatSync, openSync, readSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import type { RecordingResult } from "./recording";
import { SimulatorControlRejected, type SimulatorControl } from "./simulator-control";

export const simulatorRecordingFailed = { message: "Could not save the Simulator recording. Check Simulator FFmpeg with libx264 and access to Downloads." };
const busy = { status: 409, message: "The Simulator is already recording or could not confirm that its recorder is idle." };
const notReady = { status: 502, ...simulatorRecordingFailed };
const TERMINAL_GRACE_MS = 250;
type Ready = { status: 200 } | { status: number; message: string };
type State = "recording" | "stopped";
type Terminal = "stopped" | "failed";

export type SimulatorRecording = {
  ready: Promise<Ready>;
  done: Promise<RecordingResult>;
  acknowledge: () => void;
  finish: () => Promise<RecordingResult>;
  cancel: () => Promise<RecordingResult>;
  invalidate: () => void;
};

function stateIs(value: unknown, state: string) {
  return !!value && typeof value === "object" && "state" in value && value.state === state;
}

function matches(value: unknown, state: State, path: string) {
  return stateIs(value, state) && !!value && typeof value === "object" &&
    "path" in value && value.path === path && "format" in value && value.format === "mp4";
}

// Keep the final check and no-clobber publication in one synchronous turn after liveness checks.
// The staging path is in our private directory on the same volume, not taken from a response.
function publishMp4(file: string, destination: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = fstatSync(fd);
    const header = Buffer.alloc(16);
    if (!stats.isFile() || stats.size < header.length || readSync(fd, header, 0, header.length, 0) !== header.length ||
        header.toString("ascii", 4, 8) !== "ftyp" || header.readUInt32BE(0) < 16 ||
        header.readUInt32BE(0) > stats.size) throw new Error("Invalid Simulator MP4.");
    const entry = lstatSync(file);
    if (!entry.isFile() || stats.ino !== entry.ino || stats.dev !== entry.dev) throw new Error("Invalid Simulator MP4.");
    fchmodSync(fd, 0o600);
    linkSync(file, destination); // Atomic and refuses an existing destination.
  } finally { closeSync(fd); }
}

export function startSimulatorRecording(
  control: SimulatorControl,
  downloads: string,
  current: () => boolean,
  verifyBinding: () => Promise<boolean>,
  disable: () => void,
): SimulatorRecording {
  let stage: string | undefined;
  let file = "";
  let destination = "";
  let sent = false;
  let accepted = false;
  let discard = false;
  let invalid = false;
  let settling = false;
  let idle = false;
  let attemptedStop = false;
  let stopSettled = false;
  let terminal: Terminal | undefined;
  let wakeTerminal: (() => void) | undefined;
  let unsubscribe = () => {};
  let resolveDone!: (result: RecordingResult) => void;
  const done = new Promise<RecordingResult>((resolve) => { resolveDone = resolve; });

  const finish = () => {
    if (!settling) {
      settling = true;
      void settle();
    }
    return done;
  };
  const invalidate = () => {
    invalid = discard = true;
    wakeTerminal?.();
    if (sent) disable();
    void finish();
  };
  const live = () => !invalid && control.available;
  const verify = async () => live() && await verifyBinding() && live();
  const waitForTerminal = () => {
    if (terminal || discard || !live()) return;
    return new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        wakeTerminal = undefined;
        resolve();
      };
      const timer = setTimeout(wake, TERMINAL_GRACE_MS);
      wakeTerminal = wake;
    });
  };

  const ready = (async (): Promise<Ready> => {
    try {
      if (!current() || !live()) return notReady;
      await mkdir(downloads, { recursive: true });
      const root = await realpath(downloads);
      stage = await mkdtemp(join(root, ".android-simulator-recording-"));
      file = join(stage, "capture.mp4");
      destination = join(root, `android-recording-${randomUUID()}.mp4`);
      if (!current() || !await verify() || !current()) return notReady;
      const status = await control.request({ cmd: "screenrecord", op: "status" });
      if (!stateIs(status, "idle")) return busy;
      if (!current() || !live()) return notReady;
      unsubscribe = control.observeScreenrecord((event) => {
        if (!sent || terminal || event.path !== file) return;
        terminal = event.state;
        wakeTerminal?.();
        if (accepted) void finish();
      }, invalidate);
      if (!live()) return notReady;
      sent = true;
      const started = await control.request({ cmd: "screenrecord", op: "start", path: file, format: "mp4", fps: 15, maxSeconds: 600 }, 4_000);
      if (matches(started, "recording", file)) return { status: 200 };
    } catch { /* Return a fixed message, never command errors or raw paths. */ }
    if (sent) disable(); // Unconfirmed start: never guess whether it started.
    return notReady;
  })();

  async function settle() {
    let result: RecordingResult = simulatorRecordingFailed;
    try {
      const started = await ready;
      if (started.status === 200 && await verify()) {
        if (!terminal) {
          // The upstream protocol cannot combine comparison and stop in one operation.
          const status = await control.request({ cmd: "screenrecord", op: "status" });
          idle = stateIs(status, "idle");
          if (!terminal && matches(status, "recording", file) && live()) {
            attemptedStop = true;
            try {
              const response = await control.request({ cmd: "screenrecord", op: "stop" }, 8_000);
              stopSettled = matches(response, "stopped", file);
              if (stopSettled) terminal ??= "stopped";
            } catch (error) {
              // An explicit rejection can race a matching auto-stop. A timeout
              // is different: the unacknowledged stop might still run later.
              stopSettled = error instanceof SimulatorControlRejected;
              if (stopSettled) await waitForTerminal();
            }
          } else if (idle) {
            // The auto-stop event can be forwarded after its status reply, in a
            // different stdout chunk. An idle reply alone cannot prove completion.
            await waitForTerminal();
          }
        }
        if (terminal === "stopped" && accepted && !discard && await verify() && !discard && live()) {
          publishMp4(file, destination);
          result = { path: destination };
        }
      }
    } catch { /* Invalid binding, result or file: publish nothing. */ }
    finally {
      // A stop with no exact reply might still run later, even if an event proves our file ended.
      if (sent && ((!terminal && !idle) || (attemptedStop && !stopSettled))) disable();
      unsubscribe();
      if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {});
      resolveDone(result);
    }
  }

  return {
    ready, done, finish, invalidate,
    acknowledge: () => {
      accepted = true;
      if (terminal) void finish();
    },
    cancel: () => {
      discard = true;
      wakeTerminal?.();
      return finish();
    },
  };
}
