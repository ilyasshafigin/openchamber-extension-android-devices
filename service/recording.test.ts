import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { AnnexBJoiner } from "./h264";
import { startH264Recording, startMirrorRecording, type RecordingFrame, type RecordingResult } from "./recording";

const haveFFmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

async function isolated(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "android-mirror-test-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function frame(seq: number, color: string, mime: RecordingFrame["mime"], width = 32, height = 64): RecordingFrame {
  const result = spawnSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", `color=${color}:s=${width}x${height}`,
    "-frames:v", "1", "-threads", "1", "-c:v", mime === "image/png" ? "png" : "mjpeg",
    "-f", "image2pipe", "pipe:1",
  ]);
  expect(result.status).toBe(0);
  return { seq, data: result.stdout, mime, width, height };
}

function saved(result: RecordingResult): string {
  if ("message" in result) throw new Error(result.message);
  return result.path;
}

function decoded(path: string, width: number, height: number) {
  const result = spawnSync("ffmpeg", [
    "-i", path, "-pix_fmt", "rgb24", "-c:v", "rawvideo", "-threads", "1", "-f", "rawvideo", "pipe:1",
  ]);
  expect(result.status).toBe(0);
  const info = result.stderr.toString();
  expect(info).toMatch(new RegExp(`Video: h264[^\\n]+${width}x${height}[^\\n]+5 fps`));
  expect(info).not.toContain("Audio:");
  const size = width * height * 3;
  expect(result.stdout.length % size).toBe(0);
  const rgb: number[][] = [];
  for (let i = 0; i < result.stdout.length; i += size) {
    const center = i + 3 * (Math.floor(height / 2) * width + Math.floor(width / 2));
    rgb.push([...result.stdout.subarray(center, center + 3)]);
  }
  return rgb;
}

test.skipIf(!haveFFmpeg)("an immediate finish saves one private, playable owned PNG frame", () => isolated(async (directory) => {
  const initial = frame(1, "red", "image/png");
  const job = startMirrorRecording(initial, { directory, env: process.env, pngOnly: true });
  const finishing = job.finish();
  expect(job.finish()).toBe(finishing);
  expect(job.done).toBe(finishing);
  job.offer({ ...initial, seq: 2 });
  await job.ready;
  const path = saved(await finishing);
  expect(path).toMatch(/\/android-mirror-.+\.mp4$/);
  expect(await readdir(directory)).toHaveLength(1);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect((await readFile(path)).subarray(4, 8).toString()).toBe("ftyp");
  const rgb = decoded(path, 32, 64);
  expect(rgb).toHaveLength(1);
  expect(rgb[0]![0]).toBeGreaterThan(200);
}));

test.skipIf(!haveFFmpeg)("samples the latest offered frame, converts PNG fallback and repeats it at 5 fps", () => isolated(async (directory) => {
  const initial = frame(1, "blue", "image/jpeg");
  const red = frame(2, "red", "image/jpeg");
  const fallback = frame(3, "lime", "image/png", 64, 32);
  const job = startMirrorRecording(initial, { directory, env: process.env, pngOnly: false });
  try {
    await job.ready;
    for (let seq = 2; seq < 1000; seq++) job.offer({ ...red, seq });
    job.offer({ ...fallback, seq: 1000 });
    job.offer({ ...red, seq: 999 });
    await Bun.sleep(950);
  } finally {
    await job.finish();
  }
  const rgb = decoded(saved(await job.done), 32, 64);
  expect(rgb[0]![2]).toBeGreaterThan(200);
  expect(rgb.every(([r]) => r! < 50)).toBe(true);
  expect(rgb.filter(([, g]) => g! > 200).length).toBeGreaterThanOrEqual(2);
}));

test.skipIf(!haveFFmpeg)("an ordinary recording can start on PNG fallback and finish immediately", () => isolated(async (directory) => {
  const job = startMirrorRecording(frame(1, "blue", "image/png"), {
    directory,
    env: process.env,
    pngOnly: false,
  });
  const finishing = job.finish();
  await job.ready;
  const rgb = decoded(saved(await finishing), 32, 64);
  expect(rgb).toHaveLength(1);
  expect(rgb[0]![2]).toBeGreaterThan(200);
}));

test("reports a missing FFmpeg through both ready and done and cleans temporary output", () => isolated(async (directory) => {
  const job = startMirrorRecording({
    seq: 1, data: Buffer.from("frame"), mime: "image/png", width: 32, height: 64,
  }, { directory, env: { PATH: directory }, pngOnly: true });
  await expect(job.ready).rejects.toThrow("Make sure ffmpeg is installed");
  expect(await job.finish()).toEqual({ message: expect.stringContaining("Make sure ffmpeg is installed") });
  expect(await readdir(directory)).toEqual([]);
}));

test("an encoder failure completes automatically and never publishes the partial MP4", () => isolated(async (directory) => {
  const executable = join(directory, "ffmpeg");
  await writeFile(executable, "#!/bin/sh\nfor path do :; done\nprintf partial > \"$path\"\nprintf 'synthetic encoder error\\n' >&2\nexit 1\n", { mode: 0o700 });
  const job = startMirrorRecording({
    seq: 1, data: Buffer.from("frame"), mime: "image/jpeg", width: 32, height: 64,
  }, { directory, env: { PATH: directory }, pngOnly: false });
  expect(await job.done).toEqual({ message: expect.stringContaining("synthetic encoder error") });
  expect(await job.finish()).toEqual(await job.done);
  expect(await readdir(directory)).toEqual(["ffmpeg"]);
}));

test("cancel before the first frame is accepted removes the staged frame recording", () => isolated(async (directory) => {
  const executable = join(directory, "ffmpeg");
  await writeFile(executable, "#!/bin/sh\nfor path do :; done\nprintf partial > \"$path\"\nexec /bin/sleep 30\n", { mode: 0o700 });
  const job = startMirrorRecording({
    seq: 1, data: Buffer.alloc(8 * 1024 * 1024), mime: "image/jpeg", width: 32, height: 64,
  }, { directory, env: { PATH: directory }, pngOnly: false });
  try {
    let staged = false;
    for (let i = 0; i < 100 && !staged; i++) {
      const staging = (await readdir(directory)).find((file) => file.startsWith(".android-mirror-"));
      if (staging) staged = (await stat(join(directory, staging, "video.mp4")).catch(() => undefined))?.size === 7;
      if (!staged) await Bun.sleep(10);
    }
    expect(staged).toBe(true);
  } finally {
    expect(job.cancel()).toBe(job.done);
    expect(await job.finish()).toEqual({ message: expect.stringContaining("Recording was canceled") });
  }
  await expect(job.ready).rejects.toThrow("Recording was canceled");
  expect(await readdir(directory)).toEqual(["ffmpeg"]);
}));

function syntheticUnits(): Buffer[] {
  const encoded = spawnSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=64x64:rate=30",
    "-frames:v", "8", "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast",
    "-x264-params", "aud=1:slices=2:keyint=30:scenecut=0:bframes=0", "-f", "h264", "pipe:1",
  ]);
  expect(encoded.status).toBe(0);
  const offsets: number[] = [];
  for (let i = 0; i < encoded.stdout.length - 4; i++) {
    if (encoded.stdout[i] !== 0 || encoded.stdout[i + 1] !== 0) continue;
    const prefix = encoded.stdout[i + 2] === 1 ? 3 :
      encoded.stdout[i + 2] === 0 && encoded.stdout[i + 3] === 1 ? 4 : 0;
    if (!prefix) continue;
    if ((encoded.stdout[i + prefix]! & 31) === 9) offsets.push(i);
    i += prefix - 1;
  }
  expect(offsets).toHaveLength(8);
  expect(offsets[0]).toBe(0);
  return offsets.map((start, index) => encoded.stdout.subarray(start, offsets[index + 1]));
}

function frameHashes(input: string[], data?: Buffer) {
  const result = spawnSync("ffmpeg", [
    "-v", "error", "-xerror", ...input, "-map", "0:v:0", "-fps_mode", "passthrough",
    "-c:v", "rawvideo", "-threads", "1", "-f", "framehash", "pipe:1",
  ], { input: data });
  expect(result.stderr.toString()).toBe("");
  expect(result.status).toBe(0);
  return result.stdout.toString().split("\n").filter((line) => /^\d/.test(line)).map((line) => line.split(",").at(-1)!.trim());
}

test.skipIf(!haveFFmpeg)("the Annex B joiner and MP4 writer preserve a static gap after the correct complete frame", () => isolated(async (directory) => {
  const units = syntheticUnits();
  const accepted = units.slice(0, 6);
  const arrivedAt = [94, 167, 1171, 1245, 1245, 1267, 1288];
  const job = startH264Recording({ directory, env: process.env });
  const capture = new AnnexBJoiner();
  let offered = 0;
  const detach = capture.arm({
    unit(data, receivedAtMs) {
      offered++;
      job.offerUnit(data, receivedAtMs);
    },
    end() {},
  });
  // Feed without waiting for FFmpeg. The seventh picture proves the sixth is
  // complete, but must not put its later arrival time on the sixth picture.
  try {
    for (const [index, time] of arrivedAt.entries()) capture.push(units[index]!, time);
    expect(offered).toBe(accepted.length);
    await job.ready;
  } finally {
    detach();
    capture.end();
    const finishing = job.finish();
    expect(job.finish()).toBe(finishing);
    await finishing;
  }
  const path = saved(await job.done);
  expect(await readdir(directory)).toHaveLength(1);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  const expected = frameHashes(["-f", "h264", "-i", "pipe:0"], Buffer.concat(accepted));
  expect(expected).toHaveLength(accepted.length);
  expect(frameHashes(["-i", path])).toEqual(expected);

  const packets = spawnSync("ffmpeg", [
    "-v", "error", "-i", path, "-map", "0:v:0", "-c:v", "copy", "-f", "framehash", "pipe:1",
  ]);
  expect(packets.status).toBe(0);
  const lines = packets.stdout.toString().split("\n");
  const timeBase = lines.find((line) => line.startsWith("#tb 0: "))!.match(/(\d+)\/(\d+)/)!;
  const tick = Number(timeBase[1]) / Number(timeBase[2]);
  const packetsUs = lines.filter((line) => /^\d/.test(line))
    .map((line) => line.split(",").slice(1, 3).map((time) => Math.round(Number(time) * tick * 1_000_000)));
  const expectedUs = [0, 73_000, 1_077_000, 1_151_000, 1_151_001, 1_173_000];
  expect(packetsUs).toEqual(expectedUs.map((time) => [time, time])); // DTS, PTS
}));

test.skipIf(!haveFFmpeg)("an immediate finish after the first original unit saves one decodable frame", () => isolated(async (directory) => {
  const [first] = syntheticUnits();
  const job = startH264Recording({ directory, env: process.env });
  job.offerUnit(first!, 94);
  const finishing = job.finish();
  await job.ready;
  const path = saved(await finishing);
  expect(frameHashes(["-i", path])).toEqual(frameHashes(["-f", "h264", "-i", "pipe:0"], first));
}));

test("original video does not start staging before the first unit and cancel during startup never publishes", () => isolated(async (directory) => {
  const destination = join(directory, "output");
  const idle = startH264Recording({ directory: destination, env: { PATH: directory } });
  expect(await idle.cancel()).toEqual({ message: expect.stringContaining("canceled") });
  await expect(idle.ready).rejects.toThrow("canceled");
  expect(await readdir(directory)).toEqual([]);

  const starting = startH264Recording({ directory: destination, env: { PATH: directory } });
  starting.offerUnit(Buffer.from("first original video unit"), 94);
  const done = starting.finish();
  await Promise.resolve();
  expect(starting.cancel()).toBe(done);
  expect(await done).toEqual({ message: expect.stringContaining("canceled") });
  if ((await readdir(directory)).includes("output")) expect(await readdir(destination)).toEqual([]);
}));

test("original video rejects non-finite, regressing or unrepresentable arrival timestamps", () => isolated(async (directory) => {
  for (const invalid of [Number.NaN, Infinity, 93, Number.MAX_SAFE_INTEGER]) {
    const job = startH264Recording({ directory, env: { PATH: directory } });
    const unit = Buffer.from("original video unit");
    job.offerUnit(unit, 94);
    job.offerUnit(unit, invalid);
    expect(await job.done).toEqual({ message: expect.stringContaining("invalid arrival timestamp") });
    await expect(job.ready).rejects.toThrow("invalid arrival timestamp");
  }
  expect(await readdir(directory)).toEqual([]);
}));

test("original video fails loudly and cleans staging on a blocked muxer or early FFmpeg failure", () => isolated(async (directory) => {
  const executable = join(directory, "ffmpeg");
  await writeFile(executable, "#!/bin/sh\nexec /bin/sleep 30\n", { mode: 0o700 });
  const blocked = startH264Recording({ directory, env: { PATH: directory } });
  blocked.offerUnit(Buffer.from("first original video unit"), 94);
  await blocked.ready;
  // No await: feed a burst while FFmpeg cannot drain its stdin.
  const unit = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < 17; i++) blocked.offerUnit(unit, 100 + i);
  expect(await blocked.done).toEqual({ message: expect.stringContaining("buffer limit") });
  expect(await readdir(directory)).toEqual(["ffmpeg"]);

  await writeFile(executable, "#!/bin/sh\nfor path do :; done\nprintf partial > \"$path\"\nprintf 'do-not-disclose\\n' >&2\nexit 1\n", { mode: 0o700 });
  const exited = startH264Recording({ directory, env: { PATH: directory } });
  exited.offerUnit(Buffer.from("first original video unit"), 94);
  const failed = await exited.done;
  expect(failed).toEqual({ message: expect.stringContaining("FFmpeg") });
  expect(JSON.stringify(failed)).not.toContain("do-not-disclose");
  expect(await readdir(directory)).toEqual(["ffmpeg"]);
}));

test("cancel interrupts original video finalization without publishing a staged file", () => isolated(async (directory) => {
  const executable = join(directory, "ffmpeg");
  await writeFile(executable, "#!/bin/sh\nfor path do :; done\n/bin/cat > \"$path\"\n: > \"$path.eof\"\nexec /bin/sleep 30\n", { mode: 0o700 });
  const job = startH264Recording({ directory, env: { PATH: directory } });
  job.offerUnit(Buffer.from("first original video unit"), 94);
  await job.ready;
  const finishing = job.finish();
  try {
    const staging = (await readdir(directory)).find((file) => file.startsWith(".android-mirror-"))!;
    let reachedEof = false;
    for (let i = 0; i < 100 && !reachedEof; i++) {
      reachedEof = (await readdir(join(directory, staging))).includes("video.mp4.eof");
      if (!reachedEof) await Bun.sleep(10);
    }
    expect(reachedEof).toBe(true);
  } finally {
    expect(job.cancel()).toBe(finishing);
    expect(await finishing).toEqual({ message: expect.stringContaining("canceled") });
  }
  expect(await readdir(directory)).toEqual(["ffmpeg"]);
}));
