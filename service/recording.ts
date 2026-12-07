import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { linkSync } from "node:fs";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Writable } from "node:stream";

export type RecordingFrame = {
  seq: number;
  data: Buffer;
  mime: "image/png" | "image/jpeg";
  width: number;
  height: number;
};

export type RecordingResult = { path: string } | { message: string };

export type RecordingJob = {
  ready: Promise<void>;
  offer(frame: RecordingFrame): void;
  finish(): Promise<RecordingResult>;
  cancel(): Promise<RecordingResult>;
  done: Promise<RecordingResult>;
};

export type H264RecordingJob = {
  ready: Promise<void>;
  offerUnit(data: Buffer, receivedAtMs: number): void;
  finish(): Promise<RecordingResult>;
  cancel(): Promise<RecordingResult>;
  done: Promise<RecordingResult>;
};

const FPS = 5;
const FRAME_LIMIT = 32 * 1024 * 1024;
const DURATION_LIMIT = 10 * 60 * 1000;
const IO_TIMEOUT = 5_000;
const FINALIZE_TIMEOUT = 10_000;
const KILL_TIMEOUT = 1_000;
const RAW_PENDING_BYTES = 16 * 1024 * 1024;
const RAW_PENDING_UNITS = 256;
const IVF_PACKET_HEADER_BYTES = 12;

// IVF is only the pipe transport into FFmpeg, so the original H.264 packets can
// carry explicit timestamps. FFmpeg learns dimensions from SPS; count is unknown.
const IVF_HEADER = Buffer.alloc(32);
IVF_HEADER.write("DKIF", 0, "ascii");
IVF_HEADER.writeUInt16LE(IVF_HEADER.length, 6);
IVF_HEADER.write("H264", 8, "ascii");
IVF_HEADER.writeUInt32LE(1_000_000, 16);
IVF_HEADER.writeUInt32LE(1, 20);

class H264RecordingError extends Error {}

function defer<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function bounded<T>(promise: Promise<T>, ms: number, message: string, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      cleanup();
      reject(signal?.reason);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(message));
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    void promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ffmpeg(args: string[], env: NodeJS.ProcessEnv, captureOutput = false) {
  const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", ...args], {
    env,
    stdio: ["pipe", captureOutput ? "pipe" : "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-2048);
  });
  // Writes observe errors via their callbacks; also handle idle pipe errors.
  child.stdin!.on("error", () => {});
  const launched = defer<void>();
  child.once("spawn", () => launched.resolve(undefined));
  child.on("error", (error) => {
    launched.reject(new Error(`Could not start FFmpeg. Make sure ffmpeg is installed and on the service PATH (${detail(error)}).`));
  });
  const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
  return {
    child,
    input: child.stdin!,
    launched: launched.promise,
    closed,
    error: (message: string) => new Error(stderr.trim() ? `${message}: ${stderr.trim()}` : message),
  };
}

type FFmpeg = ReturnType<typeof ffmpeg>;

async function terminate(process: FFmpeg): Promise<void> {
  process.input.destroy();
  process.child.kill("SIGTERM");
  try {
    await bounded(process.closed, KILL_TIMEOUT, "FFmpeg did not stop.");
  } catch {
    process.child.kill("SIGKILL");
    await bounded(process.closed, KILL_TIMEOUT, "Could not reap FFmpeg.").catch(() => {});
  }
}

function writeFrame(input: Writable, data: Buffer, signal?: AbortSignal): Promise<void> {
  const write = new Promise<void>((resolve, reject) => {
    input.write(data, (error) => (error ? reject(error) : resolve()));
  });
  return bounded(write, IO_TIMEOUT, "FFmpeg stopped accepting recording frames.", signal);
}

async function jpegFromPng(frame: RecordingFrame, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<Buffer> {
  const process = ffmpeg([
    "-xerror", "-f", "png_pipe", "-threads", "1", "-i", "pipe:0",
    "-frames:v", "1", "-threads", "1", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1",
  ], env, true);
  const output: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  let completed = false;
  const abort = () => {
    process.input.destroy();
    process.child.kill("SIGKILL");
  };
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  process.child.stdout!.on("data", (chunk: Buffer) => {
    if (tooLarge) return;
    size += chunk.length;
    if (size > FRAME_LIMIT) {
      tooLarge = true;
      abort();
    } else {
      output.push(chunk);
    }
  });
  try {
    await process.launched;
    // The one-frame PNG demuxer needs EOF as well as the image data.
    process.input.end(frame.data);
    const code = await bounded(process.closed, IO_TIMEOUT, "FFmpeg timed out converting a PNG frame.");
    completed = true;
    if (signal.aborted) throw new Error("Recording stopped during PNG conversion.");
    if (tooLarge) throw new Error("Converted recording frame exceeded the size limit.");
    if (code !== 0 || size === 0) throw process.error("FFmpeg could not convert a PNG recording frame");
    return Buffer.concat(output, size);
  } finally {
    signal.removeEventListener("abort", abort);
    if (!completed) await terminate(process);
  }
}

function valid(frame: RecordingFrame, pngOnly: boolean): boolean {
  return frame.data.length > 0 && frame.data.length <= FRAME_LIMIT &&
    Number.isSafeInteger(frame.width) && frame.width > 0 &&
    Number.isSafeInteger(frame.height) && frame.height > 0 &&
    (frame.mime === "image/png" || (!pngOnly && frame.mime === "image/jpeg"));
}

function dimensions({ width, height }: RecordingFrame): [number, number] {
  const portrait = height > width;
  const ratio = Math.min(1, (portrait ? 1080 : 1920) / width, (portrait ? 1920 : 1080) / height);
  const even = (n: number) => Math.max(2, 2 * Math.floor(n * ratio / 2));
  return [even(width), even(height)];
}

export function startMirrorRecording(
  initial: RecordingFrame,
  { directory, env, pngOnly }: { directory: string; env: NodeJS.ProcessEnv; pngOnly: boolean },
): RecordingJob {
  const ready = defer<void>();
  const stopping = defer<void>();
  const conversionAbort = new AbortController();
  const cancellation = new AbortController();
  // A caller that observes only done must not get an unhandled rejection.
  void ready.promise.catch(() => {});
  let latest: RecordingFrame | undefined = initial;
  let stopped = false;
  let published = false;
  let failure: Error | undefined;

  function stop(error?: Error) {
    failure ??= error;
    if (stopped) return;
    stopped = true;
    latest = undefined;
    conversionAbort.abort();
    stopping.resolve(undefined);
  }

  const done = (async (): Promise<RecordingResult> => {
    let temporary: string | undefined;
    let encoder: FFmpeg | undefined;
    let encoderClosed = false;
    let expectedEof = false;
    let sampleTimer: ReturnType<typeof setInterval> | undefined;
    let limitTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!valid(initial, pngOnly)) throw new Error("The first mirror frame is not suitable for recording.");
      const [width, height] = dimensions(initial);
      // Even an immediate finish must keep startup alive long enough for one frame.
      const initialData = !pngOnly && initial.mime === "image/png"
        ? await jpegFromPng(initial, env, cancellation.signal)
        : initial.data;
      cancellation.signal.throwIfAborted();
      await mkdir(directory, { recursive: true, mode: 0o700 });
      cancellation.signal.throwIfAborted();
      temporary = await mkdtemp(join(directory, ".android-mirror-"));
      cancellation.signal.throwIfAborted();
      const partial = join(temporary, "video.mp4");
      await (await open(partial, "wx", 0o600)).close();
      cancellation.signal.throwIfAborted();

      const process = encoder = ffmpeg([
        "-y", "-xerror", "-abort_on", "empty_output", "-filter_threads", "1",
        "-f", pngOnly ? "png_pipe" : "image2pipe",
        ...(pngOnly ? [] : ["-c:v", "mjpeg"]),
        "-framerate", String(FPS), "-threads", "1", "-i", "pipe:0",
        "-vf", `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
        "-an", "-c:v", "libx264", "-preset", "veryfast", "-threads", "2", "-pix_fmt", "yuv420p",
        "-maxrate", "4M", "-bufsize", "8M", "-f", "mp4", partial,
      ], env);
      void process.closed.then(() => {
        encoderClosed = true;
        if (!expectedEof) stop(process.error("FFmpeg exited before the recording was finalized"));
      });
      await process.launched;
      cancellation.signal.throwIfAborted();
      await writeFrame(process.input, initialData, cancellation.signal).catch(() => {
        cancellation.signal.throwIfAborted();
        throw process.error("FFmpeg did not accept the first recording frame");
      });
      if (failure) throw failure;
      ready.resolve(undefined);

      let prepared = { seq: initial.seq, data: initialData };
      let converting: Promise<void> | undefined;
      let writing: Promise<void> | undefined;
      if (!stopped) {
        sampleTimer = setInterval(() => {
          const frame = latest;
          if (stopped || !frame) return;
          if (frame.seq > prepared.seq) {
            if (pngOnly || frame.mime === "image/jpeg") {
              prepared = { seq: frame.seq, data: frame.data };
            } else if (!converting) {
              converting = jpegFromPng(frame, env, conversionAbort.signal).then((data) => {
                if (!stopped && frame.seq > prepared.seq) prepared = { seq: frame.seq, data };
              }).catch((error: unknown) => {
                if (!stopped) stop(new Error(detail(error)));
              }).finally(() => {
                converting = undefined;
              });
            }
          }
          if (writing) return;
          writing = writeFrame(process.input, prepared.data, cancellation.signal).catch((error: unknown) => {
            stop(process.error(`FFmpeg stopped accepting recording frames (${detail(error)})`));
          }).finally(() => {
            writing = undefined;
          });
        }, 1000 / FPS);
        limitTimer = setTimeout(() => stop(), DURATION_LIMIT);
      }
      await stopping.promise;
      clearInterval(sampleTimer);
      clearTimeout(limitTimer);
      await Promise.all([writing, converting]);
      if (failure) throw failure;
      expectedEof = true;
      process.input.end();
      if (await bounded(process.closed, FINALIZE_TIMEOUT, "FFmpeg timed out finalizing the recording.", cancellation.signal) !== 0) {
        throw process.error("FFmpeg could not finalize the recording");
      }

      cancellation.signal.throwIfAborted();
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const path = join(directory, `android-mirror-${timestamp}-${randomUUID()}.mp4`);
      linkSync(partial, path);
      published = true;
      return { path };
    } catch (error) {
      const message = `Could not record the Android mirror: ${detail(cancellation.signal.aborted ? cancellation.signal.reason : error)}`;
      ready.reject(new Error(message));
      return { message };
    } finally {
      stop();
      clearInterval(sampleTimer);
      clearTimeout(limitTimer);
      if (encoder && !encoderClosed) await terminate(encoder);
      if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
  })();

  return {
    ready: ready.promise,
    offer(frame) {
      if (!stopped && latest && frame.seq > latest.seq && valid(frame, pngOnly)) latest = frame;
    },
    finish() {
      stop();
      return done;
    },
    cancel() {
      if (!published && !cancellation.signal.aborted) {
        const error = new Error("Recording was canceled.");
        cancellation.abort(error);
        stop(error);
      }
      return done;
    },
    done,
  };
}

// The caller owns the capture epoch and supplies only complete chronological
// access units, starting with the parameter sets and an IDR, with their
// monotonic first-VCL arrival times rather than the eventual handoff times.
export function startH264Recording(
  { directory, env }: { directory: string; env: NodeJS.ProcessEnv },
): H264RecordingJob {
  const ready = defer<void>();
  void ready.promise.catch(() => {});
  const abort = new AbortController();
  const { signal } = abort;
  const pending: { data: Buffer; ptsUs: number }[] = [];
  let pendingBytes = IVF_HEADER.length; // Includes framing and the in-flight write.
  let firstReceivedAtMs: number | undefined;
  let lastReceivedAtMs: number | undefined;
  let lastPtsUs = -1;
  let wake: (() => void) | undefined;
  let ending = false;
  let settled = false;
  let limitTimer: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    ending = true;
    clearTimeout(limitTimer);
    wake?.();
  }

  function fail(message: string) {
    if (settled || signal.aborted) return;
    abort.abort(new H264RecordingError(message));
    pending.length = 0;
    stop();
  }

  async function waitForUnit() {
    if (ending || pending.length) return;
    await new Promise<void>((resolve) => { wake = resolve; });
    wake = undefined;
  }

  const done = (async (): Promise<RecordingResult> => {
    let temporary: string | undefined;
    let encoder: FFmpeg | undefined;
    let closed = false;
    let expectedEof = false;
    let path: string | undefined;
    let message = "Could not save the original Android video.";
    try {
      await waitForUnit();
      signal.throwIfAborted();
      if (!pending.length) throw new H264RecordingError("No complete Android video frame was received.");

      await mkdir(directory, { recursive: true, mode: 0o700 });
      signal.throwIfAborted();
      temporary = await mkdtemp(join(directory, ".android-mirror-"));
      signal.throwIfAborted();
      const partial = join(temporary, "video.mp4");
      await (await open(partial, "wx", 0o600)).close();
      signal.throwIfAborted();

      const process = encoder = ffmpeg([
        "-y", "-xerror", "-abort_on", "empty_output",
        "-probesize", "32", "-analyzeduration", "1", "-fpsprobesize", "0",
        "-f", "ivf", "-i", "pipe:0", "-an", "-c:v", "copy", "-tag:v", "avc1", "-f", "mp4", partial,
      ], env);
      void process.closed.then(() => {
        closed = true;
        if (!expectedEof) fail("FFmpeg exited before the original Android video was finalized.");
      });
      process.input.once("error", () => fail("FFmpeg stopped accepting the original Android video."));
      await bounded(process.launched, IO_TIMEOUT, "FFmpeg did not start in time.", signal).catch(() => {
        signal.throwIfAborted();
        throw new H264RecordingError("Could not start FFmpeg for the original Android video. Make sure ffmpeg is installed.");
      });

      async function write(data: Buffer) {
        signal.throwIfAborted();
        await writeFrame(process.input, data, signal).catch(() => {
          signal.throwIfAborted();
          throw new H264RecordingError("FFmpeg stopped accepting the original Android video.");
        });
        signal.throwIfAborted();
      }

      await write(IVF_HEADER);
      for (;;) {
        signal.throwIfAborted();
        const unit = pending.shift();
        if (unit) {
          const header = Buffer.allocUnsafe(IVF_PACKET_HEADER_BYTES);
          header.writeUInt32LE(unit.data.length);
          header.writeBigUInt64LE(BigInt(unit.ptsUs), 4);
          await write(header);
          await write(unit.data);
          pendingBytes -= header.length + unit.data.length;
          ready.resolve(undefined);
        } else if (ending) {
          break;
        } else {
          await waitForUnit();
        }
      }

      expectedEof = true;
      process.input.end();
      const timeout = "FFmpeg timed out finalizing the original Android video.";
      const status = await bounded(process.closed, FINALIZE_TIMEOUT, timeout, signal).catch(() => {
        signal.throwIfAborted();
        throw new H264RecordingError(timeout);
      });
      signal.throwIfAborted();
      if (status !== 0) throw new H264RecordingError("FFmpeg could not finalize the original Android video.");

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const destination = join(directory, `android-mirror-${timestamp}-${randomUUID()}.mp4`);
      // This is the commit point: cancellation cannot race the check and link.
      linkSync(partial, destination);
      path = destination;
      settled = true;
    } catch (error) {
      // Do not surface FFmpeg stderr, OS paths, or environment details.
      if (error instanceof H264RecordingError) message = error.message;
      ready.reject(new Error(message));
    } finally {
      stop();
      pending.length = 0;
      if (encoder && !closed) await terminate(encoder).catch(() => {});
      if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
    settled = true;
    return path ? { path } : { message };
  })();

  return {
    ready: ready.promise,
    offerUnit(data, receivedAtMs) {
      if (ending) return;
      const packetBytes = IVF_PACKET_HEADER_BYTES + data.length;
      if (!data.length || pendingBytes + packetBytes > RAW_PENDING_BYTES || pending.length >= RAW_PENDING_UNITS) {
        fail("The original Android video exceeded the recording buffer limit.");
        return;
      }
      if (!Number.isFinite(receivedAtMs) || receivedAtMs < 0 ||
        (lastReceivedAtMs !== undefined && receivedAtMs < lastReceivedAtMs)) {
        fail("The original Android video has an invalid arrival timestamp.");
        return;
      }
      // Starts from the same ADB chunk can share a clock reading. A 1µs
      // increment preserves packet order without inventing a frame cadence.
      const elapsedUs = Math.round((receivedAtMs - (firstReceivedAtMs ?? receivedAtMs)) * 1000);
      const ptsUs = Math.max(elapsedUs, lastPtsUs + 1);
      if (!Number.isSafeInteger(ptsUs)) {
        fail("The original Android video has an invalid arrival timestamp.");
        return;
      }
      firstReceivedAtMs ??= receivedAtMs;
      lastReceivedAtMs = receivedAtMs;
      lastPtsUs = ptsUs;
      limitTimer ??= setTimeout(stop, DURATION_LIMIT);
      pending.push({ data, ptsUs });
      pendingBytes += packetBytes;
      wake?.();
    },
    finish() {
      stop();
      return done;
    },
    cancel() {
      fail("Original Android video recording was canceled.");
      return done;
    },
    done,
  };
}
