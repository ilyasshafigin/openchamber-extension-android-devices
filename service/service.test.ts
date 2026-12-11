import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { isStandaloneSimulator } from "./adb-inventory";

let dir: string;
let home: string;
let service: ChildProcess;
let base: string;
const auth = { authorization: "Bearer test-token" };
const bundlePath = process.env.ANDROID_DEVICES_TEST_BUNDLE_PATH;
const bundled = !!bundlePath || process.env.ANDROID_DEVICES_TEST_BUNDLE === "1";
const session = "sesFirst";
const other = "sesSecond";
const descriptorDir = () => join(home, ".openchamber-android-devices");
const descriptor = (id: string) => join(descriptorDir(), `${id}.json`);
const access = async (id = session) => {
  const response = await request(`/agent-access?sessionID=${id}`);
  expect(response.status).toBe(200);
  return await response.json() as { enabled: boolean; target: string | null; serial: string | null; message?: string };
};
const selectOwner = (sessionID = session, transportID: string | null = "7") =>
  request("/select", "POST", { serial: "one", transportID, sessionID });
const agentHeaders = (id = session) => ({
  authorization: `Bearer ${JSON.parse(readFileSync(descriptor(id), "utf8")).token}`, "x-android-session": id,
});
const commandLog = () => readFileSync(join(dir, "log"), "utf8");
const countCommands = (key: string) => commandLog().split("\n").filter((line) => line.includes(key)).length;
async function waitForCommand(key: string, previous: number, timeout = 1_000) {
  const deadline = performance.now() + timeout;
  while (countCommands(key) === previous && performance.now() < deadline) await Bun.sleep(10);
  expect(countCommands(key)).toBeGreaterThan(previous);
}
const jpeg = Buffer.from([255, 216, 255, 192, 0, 7, 8, 0, 200, 0, 100, 255, 217]);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
const clearPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQUFAAAADEAGEplfmwAAAAAElFTkSuQmCC", "base64");
const modifiers = { alt: false, ctrl: false, meta: false, shift: false };
const pointer = (action: "down" | "move" | "up", x: number, y: number) =>
  ({ type: "pointer" as const, action, x, y, button: action === "move" ? -1 : 0, buttons: action === "up" ? 0 : 1, modifiers });
const wheel = (x: number, y: number, deltaY: number) =>
  ({ type: "wheel", x, y, deltaX: 0, deltaY, modifiers });
const key = (action: string, value: string, mods = modifiers) =>
  ({ type: "key", action, key: value, code: "", modifiers: mods });
async function request(path: string, method = "GET", value?: unknown, headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method, headers: { ...auth, ...headers, "content-type": "application/json" },
    body: value === undefined ? undefined : JSON.stringify(value),
  });
}
const gestureMode = (serial: string, mode: "buffered" | "live", headers: Record<string, string>) =>
  request("/mirror/gesture-mode", "POST", { serial, mode }, headers);
const enableLiveGestures = async (serial: string, headers: Record<string, string>) =>
  expect((await gestureMode(serial, "live", headers)).status).toBe(200);
async function liveResponse(after = 0) {
  const response = await request(`/surface/frame?after=${after}&wait=2000`);
  if (response.headers.get("content-type") !== "image/png" || response.headers.get("x-surface-width") !== "1") return response;
  const data = Buffer.from(await response.clone().arrayBuffer());
  if (!data.equals(clearPng)) return response;
  await response.arrayBuffer();
  return request(`/surface/frame?after=${response.headers.get("x-surface-seq")}&wait=2000`);
}
async function frame(after = 0, mime = "image/jpeg", snapshot = png) {
  const response = await liveResponse(after);
  const data = Buffer.from(await response.arrayBuffer());
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(mime);
  expect(response.headers.get("x-surface-width")).toBe(String(mime === "image/jpeg" ? 100 : snapshot.readUInt32BE(16)));
  expect(response.headers.get("x-surface-height")).toBe(String(mime === "image/jpeg" ? 200 : snapshot.readUInt32BE(20)));
  const expected = Buffer.from(jpeg);
  expect(data).toEqual(mime === "image/jpeg" ? expected : snapshot);
  return Number(response.headers.get("x-surface-seq"));
}
async function expectClear(response: Response, after = 0) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("x-surface-width")).toBe("1");
  expect(response.headers.get("x-surface-height")).toBe("1");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(clearPng);
  const seq = Number(response.headers.get("x-surface-seq"));
  expect(seq).toBeGreaterThan(after);
  return seq;
}

test("standalone simulator classification requires device and nonempty simulator product markers", () => {
  for (const model of [[], ["model:Compose_Preview_New"], ["model:Pixel"]]) {
    expect(isStandaloneSimulator(["device:simulator", "product:simulator_future", "transport_id:17", ...model])).toBe(true);
  }
  for (const product of ["product:simulator_phone", "product:simulator_wear", "product:simulator_tv"]) {
    expect(isStandaloneSimulator(["device:simulator", product])).toBe(true);
    expect(isStandaloneSimulator([product])).toBe(false);
    expect(isStandaloneSimulator(["device:Simulator", product])).toBe(false);
  }
  for (const product of ["product:simulator_", "product:simulator", "product:Simulator_phone",
    "vendor_product:simulator_phone", "product:other_phone"]) {
    expect(isStandaloneSimulator(["device:simulator", product])).toBe(false);
  }
  expect(isStandaloneSimulator(["device:simulator"])).toBe(false);
  expect(isStandaloneSimulator(["device:simulator", "model:Compose_Preview_Simulator"])).toBe(false);
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "android-devices-test-"));
  home = join(dir, "home");
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(join(home, "Downloads"));
  writeFileSync(join(dir, "devices"), "one\ntwo\n");
  writeFileSync(join(dir, "adb"), `#!${process.execPath}
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const raceLog = process.env.TEST_LOG + "-avd-mirror-race";
const racing = fs.existsSync(raceLog);
const armed = raceLog + "-armed";
const log = (entry) => fs.appendFileSync(racing ? raceLog : process.env.TEST_LOG, JSON.stringify(entry) + "\\n");
const reuse = process.env.TEST_DEVICES + "-reuse";
const video = process.env.TEST_DEVICES + "-video";
log(args);
if (args[0] === "-t" && args[1] === "7" && fs.existsSync(reuse)) log(["replacement-device", ...args]);
if (args[0] === "devices") {
  const output = () => {
    console.log("List of devices attached");
    for (const serial of fs.readFileSync(process.env.TEST_DEVICES, "utf8").trim().split("\\n")) {
      if (!serial) continue;
      const replacement = fs.existsSync(process.env.TEST_REPLACEMENT);
      const id = serial === "one" ? (replacement ? "23" : "7") :
        serial.startsWith("emulator-") && replacement ? "23" : serial === "emulator-5556" ? "9" : "8";
      const fields = fs.existsSync(process.env.TEST_DEVICES + "-fields") ? fs.readFileSync(process.env.TEST_DEVICES + "-fields", "utf8").trim() : "model:Test_Phone";
      const reused = serial === "one" && fs.existsSync(reuse);
      console.log((reused ? "replacement-phone" : serial) + " device " + fields + (fs.existsSync(process.env.TEST_NO_TRANSPORT) ? "" : " transport_id:" + id));
      if (reused) log(["inventory-reuse", "replacement-phone", id]);
      if (racing && serial === "emulator-5554") log(["inventory", id]);
    }
    console.log("unauthorized unauthorized");
    if (racing && args[1] === "-l" && fs.existsSync(armed)) {
      fs.unlinkSync(armed);
      fs.writeFileSync(process.env.TEST_REPLACEMENT, "");
    }
  };
  if (fs.existsSync(process.env.TEST_HOLD_SCAN)) {
    if (fs.existsSync(video + "-hold-at-open")) log(["video-open-check-held"]);
    const timer = setInterval(() => {
      if (!fs.existsSync(process.env.TEST_HOLD_SCAN)) { clearInterval(timer); output(); }
    }, 10);
  } else if (fs.existsSync(process.env.TEST_SLOW_SCAN)) setTimeout(output, 1000);
  else output();
} else if (args[0] === "-t" && (args[1] === "7" || args[1] === "8") && fs.existsSync(process.env.TEST_REPLACEMENT)) process.exit(1);
else if (args[2] === "shell" && args[3] === "input" && args.length === 4) {
  if (fs.existsSync(process.env.TEST_PROBE_FAIL)) { console.error("adb: device offline"); process.exit(1); }
  console.error("Usage: input [<source>] <command> [<arg>...]\\n  tap <x> <y>\\n  swipe <x1> <y1> <x2> <y2>" +
    (fs.existsSync(process.env.TEST_LEGACY_INPUT) ? "" : "\\n  motionevent <DOWN|UP|MOVE> <x> <y>"));
  if (fs.existsSync(process.env.TEST_PROBE_NONZERO)) process.exit(1);
}
else if (args[2] === "shell" && args[3] === "input" && (args[4] === "text" || args[4] === "keyevent")) {
  if (fs.existsSync(process.env.TEST_INPUT_FAIL)) process.exit(1);
  const result = spawnSync("/bin/sh", ["-c", args.slice(3).join(" ")], { env: process.env });
  process.exit(result.status ?? 1);
}
else if (args.includes("dumpsys") && args.includes("displays")) {
  if (fs.existsSync(process.env.TEST_ROTATION)) console.log("Display: mDisplayId=0\\n  mRotation=0");
}
else if (args.includes("user-rotation")) {
  if (!args.includes("lock")) console.log(fs.existsSync(process.env.TEST_PHYSICAL_LOCK) ? "lock 0" : "free");
  else if (!fs.existsSync(video + "-rotate")) fs.writeFileSync(process.env.TEST_ROTATED_FRAME, "");
  else {
    // Do not finish the rotation write until the old pair has actually exited.
    const timer = setInterval(() => {
      for (const name of ["adb", "decoder"]) {
        try {
          process.kill(Number(fs.readFileSync(video + "-" + name + "-pid", "utf8")), 0);
          return;
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
      clearInterval(timer);
      log(["video-rotation-pair-gone"]);
      fs.writeFileSync(process.env.TEST_ROTATED_FRAME, "");
    }, 10);
  }
}
else if (args.includes("wm")) {
  if (fs.existsSync(process.env.TEST_DISPLAY_NOT_READY)) {
    fs.unlinkSync(process.env.TEST_DISPLAY_NOT_READY);
    console.log("display not ready");
  } else {
    console.log("Physical size: 1080x1920\\nOverride size: " +
      (fs.existsSync(process.env.TEST_DISPLAY_CHANGED) ? "840x1280" : "720x1280"));
    if (racing && args.join(" ") === "-t 8 shell wm size") fs.writeFileSync(armed, "");
    if (racing && fs.existsSync(raceLog + "-after-size")) fs.writeFileSync(process.env.TEST_REPLACEMENT, "");
  }
}
else if (args[0] === "-t" && args.slice(2).join(" ") === "shell getprop ro.boot.qemu.avd_name") {
  console.log("Pixel_8");
  if (racing && fs.existsSync(raceLog + "-after-name")) fs.writeFileSync(process.env.TEST_REPLACEMENT, "");
}
else if (args.includes("getprop")) {
  console.log(args[1] === "two" || args[1] === "8" ? "34" : "35");
  if (args[1] === "7" && fs.existsSync(reuse + "-after-wheel-probe")) fs.writeFileSync(reuse, "");
}
else if (args.includes("screenrecord")) {
   if (fs.existsSync(video)) {
     const first = !fs.existsSync(video + "-adb-pid");
     if (first) fs.writeFileSync(video + "-adb-pid", String(process.pid));
     else {
       for (const name of ["adb", "decoder"]) {
         const pid = video + "-" + name + "-pid";
         if (!fs.existsSync(pid)) continue;
         try {
           process.kill(Number(fs.readFileSync(pid, "utf8")), 0);
           log(["video-child-overlap", name]);
         } catch {}
       }
       if (fs.existsSync(video + "-reuse-at-open")) fs.writeFileSync(reuse, "");
       if (fs.existsSync(video + "-hold-at-open")) fs.writeFileSync(process.env.TEST_HOLD_SCAN, "");
     }
     log(["video-open", first ? "first" : "next", args[1]]);
     process.stdout.write("known-h264-marker");
     const t = setInterval(() => {
       if (first && fs.existsSync(video + "-eof")) {
         clearInterval(t);
         process.stdout.end();
       }
     }, 10);
   } else if (!fs.existsSync(process.env.TEST_RAW_CONFIG)) {
     process.stdout.write("known-h264-marker"); setInterval(() => {}, 1000);
   } else {
     process.stdout.write(fs.readFileSync(process.env.TEST_RAW_CONFIG));
     let offset = 0;
     const tick = setInterval(() => {
       if (fs.existsSync(process.env.TEST_RAW_FEED)) {
         const bytes = fs.readFileSync(process.env.TEST_RAW_FEED);
         if (bytes.length > offset) { process.stdout.write(bytes.subarray(offset)); offset = bytes.length; }
       }
       if (fs.existsSync(process.env.TEST_RAW_EOF)) { clearInterval(tick); process.stdout.end(); }
     }, 10);
   }
}
else if (args.includes("screencap")) {
  if (!fs.existsSync(process.env.TEST_SNAPSHOTS)) process.exit(1);
  if (fs.existsSync(video + "-rotate") && fs.existsSync(process.env.TEST_ROTATED_FRAME)) {
    // Allow the rotation observation, not a fallback PNG that could mask a bug
    // in the resumed video attempt's own post-open inventory check.
    if (fs.existsSync(video + "-rotation-png")) process.exit(1);
    fs.writeFileSync(video + "-rotation-png", "");
    log(["video-rotation-png"]);
  }
  const output = () => {
     if (fs.existsSync(process.env.TEST_BAD_SCREENSHOT)) { process.stdout.write("invalid PNG"); return; }
       let image = fs.existsSync(video + "-changed") ? Buffer.from("${clearPng.toString("base64")}", "base64") :
         Buffer.from("${png.toString("base64")}", "base64");
      if (args[0] === "-t" && args[1] === "7" && fs.existsSync(reuse)) {
        log(["replacement-png"]);
        image.writeUInt32BE(42, 16);
        const payload = Buffer.from("source\\0replacement-png");
        const chunk = Buffer.alloc(payload.length + 12);
        chunk.writeUInt32BE(payload.length, 0);
        chunk.write("tEXt", 4);
        payload.copy(chunk, 8);
        image = Buffer.concat([image.subarray(0, -12), chunk, image.subarray(-12)]);
      }
     if (fs.existsSync(process.env.TEST_MATCHING_SNAPSHOT)) {
       image.writeUInt32BE(100, 16);
       image.writeUInt32BE(200, 20);
     }
      if (fs.existsSync(process.env.TEST_ROTATED)) image.writeUInt32BE(2, 16);
      if (fs.existsSync(process.env.TEST_ROTATION)) {
        image.writeUInt32BE(fs.existsSync(process.env.TEST_ROTATED_FRAME) ? 200 : 100, 16);
        image.writeUInt32BE(fs.existsSync(process.env.TEST_ROTATED_FRAME) ? 100 : 200, 20);
      }
     if (fs.existsSync(process.env.TEST_SNAPSHOT_METADATA)) {
       const chunk = Buffer.alloc(112);
       chunk.writeUInt32BE(100, 0);
       chunk.write("tEXt", 4);
       image = Buffer.concat([image.subarray(0, -12), chunk, image.subarray(-12)]);
     }
     process.stdout.write(image);
     if (fs.existsSync(process.env.TEST_ROTATED_FRAME) && fs.existsSync(process.env.TEST_REPLACE_AFTER_ROTATION)) {
       fs.writeFileSync(process.env.TEST_REPLACEMENT, "");
     }
   };
   if (fs.existsSync(process.env.TEST_HOLD_SNAPSHOT)) {
     if (fs.existsSync(process.env.TEST_DEVICES + "-observe-recording")) log(["snapshot-held"]);
     const timer = setInterval(() => {
      if (!fs.existsSync(process.env.TEST_HOLD_SNAPSHOT)) { clearInterval(timer); output(); }
    }, 10);
  } else if (fs.existsSync(process.env.TEST_SLOW_SNAPSHOT)) setTimeout(output, 700);
  else output();
}
`, { mode: 0o755 });
  writeFileSync(join(dir, "emulator"), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "-list-avds") console.log("Pixel_8");
else if (args[0] === "-avd") {
  const fs = require("node:fs");
  fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(["emulator-launch", ...args]) + "\\n");
  const report = args.indexOf("-report-console");
  if (report !== -1 && fs.existsSync(process.env.TEST_DEVICES + "-avd-report")) {
    const value = fs.readFileSync(process.env.TEST_DEVICES + "-avd-report", "utf8");
    const match = /^unix:(.*),max=[0-9]+$/.exec(args[report + 1]);
    if (!match) process.exit(2);
    if (value !== "absent") {
      const send = (text) => {
        const socket = require("node:net").createConnection({ path: match[1] });
        socket.on("error", () => process.exit(2));
        socket.once("connect", () => socket.end(text));
      };
      if (value === "delayed") {
        const timer = setInterval(() => {
          if (!fs.existsSync(process.env.TEST_DEVICES + "-avd-release-report")) return;
          clearInterval(timer);
          send("5554");
        }, 10);
      } else send(value);
    }
  }
  process.on("SIGTERM", () => process.exit(0));
  setInterval(() => {}, 1000);
}
`, { mode: 0o755 });
  writeFileSync(join(dir, "input"), `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(process.env.TEST_INPUT_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
`, { mode: 0o755 });
  writeFileSync(join(dir, "android"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(args) + "\\n");
const output = () => console.log(fs.existsSync(process.env.TEST_INVALID_LAYOUT) ? "not JSON" :
  args.includes("--flat") && fs.existsSync(process.env.TEST_FLAT_LAYOUT)
    ? fs.readFileSync(process.env.TEST_FLAT_LAYOUT, "utf8") : JSON.stringify({ activities: [] }));
if (fs.existsSync(process.env.TEST_SLOW_LAYOUT)) setTimeout(output, 700);
else output();
`, { mode: 0o755 });
  writeFileSync(join(dir, "ffmpeg"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(["ffmpeg", ...args]) + "\\n");
const observeRecording = fs.existsSync(process.env.TEST_DEVICES + "-observe-recording");
if (args.at(-3) === "-f" && args.at(-2) === "mp4") {
   let bytes = 0;
   const raw = args.includes("copy");
   const units = [];
   const observedFrames = [];
  const failure = setInterval(() => {
    if (!fs.existsSync(process.env.TEST_RECORDING_ABORT)) return;
    process.stderr.write("private encoder diagnostic: " + args.at(-1));
    process.exit(1);
  }, 20);
  failure.unref();
    process.stdin.on("data", (chunk) => {
      bytes += chunk.length;
      if (raw) units.push(chunk);
       else if (observeRecording) observedFrames.push(chunk);
    });
   process.stdin.on("end", () => {
     if (!bytes) process.exit(1);
      if (!raw) {
         if (observeRecording) {
          fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(["recording-observed", Buffer.concat(observedFrames).includes("replacement-png")]) + "\\n");
        }
        fs.writeFileSync(args.at(-1), "fake-mp4");
        return;
      }
     const ivf = Buffer.concat(units);
     if (args[args.indexOf("-f") + 1] !== "ivf" || !args.includes("avc1") ||
         ivf.length < 32 || ivf.toString("ascii", 0, 4) !== "DKIF" || ivf.readUInt16LE(4) !== 0 ||
         ivf.readUInt16LE(6) !== 32 || ivf.toString("ascii", 8, 12) !== "H264" ||
         ivf.readUInt32LE(16) !== 1000000 || ivf.readUInt32LE(20) !== 1) process.exit(1);
     const timestamps = [];
     const payloads = [];
     for (let offset = 32; offset < ivf.length;) {
       if (ivf.length - offset < 12) process.exit(1);
       const size = ivf.readUInt32LE(offset);
       const timestamp = Number(ivf.readBigUInt64LE(offset + 4));
       offset += 12;
       if (!size || ivf.length - offset < size || !Number.isSafeInteger(timestamp)) process.exit(1);
       timestamps.push(timestamp);
       payloads.push(ivf.subarray(offset, offset + size));
       offset += size;
     }
     fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(["ivf-pts-us", ...timestamps]) + "\\n");
     fs.writeFileSync(args.at(-1), Buffer.concat(payloads));
  });
  return;
}
if (args.includes("png_pipe")) {
  if (observeRecording && args.includes("-xerror")) {
    const frames = [];
    process.stdin.on("data", (chunk) => frames.push(chunk));
    process.stdin.on("end", () => {
      const frame = Buffer.from("${jpeg.toString("base64")}", "base64");
      process.stdout.write(Buffer.concat([frame.subarray(0, -2),
        Buffer.concat(frames).includes("replacement-png") ? Buffer.from("replacement-png") : Buffer.alloc(0),
        frame.subarray(-2)]));
    });
    return;
  }
  process.exit(1);
}
if (fs.existsSync(process.env.TEST_FAIL)) process.exit(1);
const video = process.env.TEST_DEVICES + "-video";
const recovering = fs.existsSync(video);
const first = recovering && !fs.existsSync(video + "-decoder-pid");
if (first) {
  fs.writeFileSync(video + "-decoder-pid", String(process.pid));
  process.stdin.on("end", () => {
    fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(["video-eof-draining"]) + "\\n");
    const drain = setInterval(() => {
      if (fs.existsSync(video + "-finish-drain")) process.exit(0);
    }, 10);
  });
}
let received = "";
process.stdin.on("data", (chunk) => {
  received += chunk.toString();
  if (!received.includes("known-h264-marker") && !fs.existsSync(process.env.TEST_RAW_CONFIG)) return;
  process.stdin.removeAllListeners("data");
  if (recovering) fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(["video-decoder-input", first ? "first" : "next"]) + "\\n");
  const emit = () => {
    const frame = Buffer.from([255,216,255,192,0,7,8,0,200,0,100,255,217]);
    process.stdout.write(frame.subarray(0, 5));
    setTimeout(() => process.stdout.write(frame.subarray(5)), 20);
  };
   if (!fs.existsSync(process.env.TEST_HANG)) emit();
   else {
     fs.writeFileSync(process.env.TEST_HANG + "-ready", "");
    const timer = setInterval(() => {
      if (fs.existsSync(process.env.TEST_JPEG_NOW)) { clearInterval(timer); emit(); }
    }, 20);
  }
});
if (fs.existsSync(process.env.TEST_RAW_CONFIG)) {
  setInterval(() => {
    if (!fs.existsSync(process.env.TEST_RAW_BURST)) return;
    fs.unlinkSync(process.env.TEST_RAW_BURST);
    process.stdout.write(Buffer.concat(Array(140).fill(Buffer.from([255,216,255,192,0,7,8,0,200,0,100,255,217]))));
  }, 10);
}
setInterval(() => { if (fs.existsSync(process.env.TEST_VIDEO_EXIT)) process.exit(0); }, 20);
`, { mode: 0o755 });
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const port = address.port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  base = `http://127.0.0.1:${port}`;
  if (bundled) {
    const node = Bun.which("node");
    if (!node) throw new Error("node not found");
    symlinkSync(node, join(dir, "node"));
  }
  service = spawn(bundled ? "node" : process.execPath, [bundlePath ?? join(import.meta.dir, bundled ? "main.js" : "main.ts")], {
    env: { ...process.env, PATH: dir, HOME: home, TEST_LOG: join(dir, "log"),
      ADB_SERVER_SOCKET: undefined, ANDROID_ADB_SERVER_ADDRESS: undefined, ANDROID_ADB_SERVER_PORT: undefined,
      ADB_SERVER_PORT: undefined, ADB_SERVER_HOST: undefined,
      TEST_DEVICES: join(dir, "devices"), TEST_FAIL: join(dir, "fail"), TEST_HANG: join(dir, "hang"),
       TEST_SLOW_SCAN: join(dir, "slow-scan"), TEST_HOLD_SCAN: join(dir, "hold-scan"),
       TEST_SNAPSHOTS: join(dir, "snapshots"), TEST_SLOW_SNAPSHOT: join(dir, "slow-snapshot"),
       TEST_BAD_SCREENSHOT: join(dir, "bad-screenshot"),
       TEST_ROTATION: join(dir, "rotation"), TEST_ROTATED_FRAME: join(dir, "rotated-frame"),
       TEST_REPLACE_AFTER_ROTATION: join(dir, "replace-after-rotation"),
       TEST_PHYSICAL_LOCK: join(dir, "physical-lock"),
       TEST_MATCHING_SNAPSHOT: join(dir, "matching-snapshot"),
       TEST_SNAPSHOT_METADATA: join(dir, "snapshot-metadata"),
      TEST_HOLD_SNAPSHOT: join(dir, "hold-snapshot"),
      TEST_JPEG_NOW: join(dir, "jpeg-now"), TEST_VIDEO_EXIT: join(dir, "video-exit"),
      TEST_SLOW_LAYOUT: join(dir, "slow-layout"), TEST_INVALID_LAYOUT: join(dir, "invalid-layout"),
      TEST_DISPLAY_CHANGED: join(dir, "display-changed"), TEST_ROTATED: join(dir, "rotated"),
      TEST_DISPLAY_NOT_READY: join(dir, "display-not-ready"),
      TEST_FLAT_LAYOUT: join(dir, "flat-layout"),
      TEST_REPLACEMENT: join(dir, "replacement"), TEST_NO_TRANSPORT: join(dir, "no-transport"),
      TEST_INPUT_LOG: join(dir, "input-log"), TEST_INPUT_FAIL: join(dir, "input-fail"),
      TEST_LEGACY_INPUT: join(dir, "legacy-input"), TEST_PROBE_FAIL: join(dir, "probe-fail"),
       TEST_PROBE_NONZERO: join(dir, "probe-nonzero"),
        TEST_RECORDING_ABORT: join(dir, "recording-abort"),
        TEST_RAW_CONFIG: join(dir, "raw-config"), TEST_RAW_FEED: join(dir, "raw-feed"),
        TEST_RAW_BURST: join(dir, "raw-burst"), TEST_RAW_EOF: join(dir, "raw-eof"),
      OPENCHAMBER_SERVICE_PORT: String(port), OPENCHAMBER_SERVICE_TOKEN: "test-token" },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await request("/health")).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("service did not start");
});

afterAll(async () => {
  if (service && service.exitCode === null && service.signalCode === null) {
    const closed = new Promise<void>((resolve) => service.once("close", () => resolve()));
    service.kill();
    await closed;
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("service with fake executables", () => {
  test("an idle surface starts with a blank frame that does not accept input", async () => {
    const seq = await expectClear(await request("/surface/frame?after=0"));
    expect((await request(`/surface/frame?after=${seq}&wait=10`)).status).toBe(204);
    expect((await request("/surface/input", "POST", { events: [pointer("down", 0, 0)] },
      { "x-surface-frame-seq": String(seq), "x-surface-viewer": "viewer" })).status).toBe(409);
  });

  async function resetNewTestState() {
    await request("/surface/control", "POST", { controller: "none" });
    await request("/stop", "POST");
    // The serialized state request also waits for any pending touch cancellation.
    await request("/state");
    writeFileSync(join(dir, "log"), "");
    const inputLog = join(dir, "input-log");
    if (existsSync(inputLog)) unlinkSync(inputLog);
  }

  test("rotation pins AVD commands and invalidates old input frames", async () => {
    const files = ["rotation", "rotated-frame", "snapshots"].map((name) => join(dir, name));
    try {
      writeFileSync(join(dir, "devices"), "one\nemulator-5554\n");
      writeFileSync(files[0], "");
      writeFileSync(files[2], "");
      expect((await request("/select", "POST", { serial: "emulator-5554", transportID: "8" })).status).toBe(200);
      const oldFrame = Number((await liveResponse()).headers.get("x-surface-seq"));
      for (let i = 0; i < 100; i++) {
        if ((await (await request("/state")).json() as any).rotation) break;
        await Bun.sleep(10);
      }
      const headers = { "x-surface-frame-seq": String(oldFrame), "x-surface-viewer": "viewer" };
      await enableLiveGestures("emulator-5554", headers);
      expect((await request("/surface/input", "POST", { events: [pointer("down", 25, 50)] }, headers)).status).toBe(200);
      const before = commandLog().length;
      expect((await request("/navigation", "POST", { serial: "emulator-5554", action: "rotate-right" })).status).toBe(200);
      const commands = commandLog().slice(before);
      expect(commands).toContain('["-t","8","shell","dumpsys","window","displays"]');
      expect(commands).toContain('["-t","8","shell","cmd","window","user-rotation","lock","1"]');
      expect(commands).toContain('["-t","8","exec-out","screencap","-p"]');
      expect(commands).toContain('["-t","8","shell","input","motionevent","CANCEL"');
      expect((await request("/surface/input", "POST", { events: [pointer("down", 1, 1)] },
        { "x-surface-frame-seq": String(oldFrame), "x-surface-viewer": "viewer" })).status).toBe(409);
      expect((await (await request("/state")).json() as any).selectedSerial).toBe("emulator-5554");
    } finally {
      await request("/stop", "POST");
      for (const file of files) if (existsSync(file)) unlinkSync(file);
      writeFileSync(join(dir, "devices"), "one\ntwo\n");
      await resetNewTestState();
    }
  });
  test("rotation disconnects a paused mirror when final transport verification fails", async () => {
    const files = ["rotation", "rotated-frame", "snapshots", "replacement", "replace-after-rotation"]
      .map((name) => join(dir, name));
    try {
      writeFileSync(join(dir, "devices"), "one\nemulator-5554\n");
      writeFileSync(files[0], "");
      writeFileSync(files[2], "");
      writeFileSync(files[4], "");
      expect((await request("/select", "POST", { serial: "emulator-5554", transportID: "8" })).status).toBe(200);
      await liveResponse();
      for (let i = 0; i < 100; i++) {
        if ((await (await request("/state")).json() as any).rotation) break;
        await Bun.sleep(10);
      }
      const response = await request("/navigation", "POST", { serial: "emulator-5554", action: "rotate-right" });
      expect(response.status).toBe(502);
      const state = await response.json() as any;
      expect(state.status).toBe("error");
      expect(state.selectedSerial).toBeNull();
      expect(state.rotation).toBe(false);
    } finally {
      await request("/stop", "POST");
      for (const file of files) if (existsSync(file)) unlinkSync(file);
      writeFileSync(join(dir, "devices"), "one\ntwo\n");
      await resetNewTestState();
    }
  });
  test("physical auto-rotate is not disabled for rotation", async () => {
    try {
      writeFileSync(join(dir, "rotation"), "");
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      await frame();
      await Bun.sleep(200);
      expect((await (await request("/state")).json() as any).rotation).not.toBe(true);
      expect((await request("/navigation", "POST", { serial: "one", action: "rotate-right" })).status).toBe(409);
    } finally {
      await request("/stop", "POST");
      if (existsSync(join(dir, "rotation"))) unlinkSync(join(dir, "rotation"));
      await resetNewTestState();
    }
  });
  test("screen power and full mirror screenshots use the verified live transport", async () => {
    const snapshots = join(dir, "snapshots");
    const bad = join(dir, "bad-screenshot");
    const replacement = join(dir, "replacement");
    try {
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      await frame(0, "image/jpeg");
      expect((await (await request("/state")).json() as any).screenPower).toBe(true);
      expect((await request("/navigation", "POST", { action: "screen-power", serial: "two" })).status).toBe(409);
      expect((await request("/navigation", "POST", { action: "screen-power", serial: "one", extra: true })).status).toBe(400);
      await request("/surface/control", "POST", { controller: "user", viewer: "other" });
      expect((await request("/navigation", "POST", { action: "screen-power", serial: "one" })).status).toBe(409);
      await request("/surface/control", "POST", { controller: "none" });
      expect((await request("/navigation", "POST", { action: "screen-power", serial: "one" })).status).toBe(200);
      expect(commandLog()).toContain('["-t","7","shell","input","keyevent","KEYCODE_POWER"]');
      expect((await request("/mirror/screenshot", "POST", { serial: "one", path: "/tmp/a" })).status).toBe(400);
      expect((await request("/mirror/screenshot", "POST", { serial: "two" })).status).toBe(409);
      writeFileSync(snapshots, "");
      const response = await request("/mirror/screenshot", "POST", { serial: "one" });
      expect(response.status).toBe(200);
      const { path } = await response.json() as { path: string };
      expect(path.startsWith(join(home, "Downloads", "android-screenshot-"))).toBe(true);
      expect(readFileSync(path)).toEqual(png);
      expect(commandLog()).toContain('["-t","7","exec-out","screencap","-p"]');
      const second = await (await request("/mirror/screenshot", "POST", { serial: "one" })).json() as { path: string };
      expect(second.path).not.toBe(path);
      writeFileSync(bad, "");
      expect((await request("/mirror/screenshot", "POST", { serial: "one" })).status).toBe(502);
      unlinkSync(bad);
      writeFileSync(replacement, "");
      expect((await request("/navigation", "POST", { action: "screen-power", serial: "one" })).status).toBe(409);
      expect((await request("/mirror/screenshot", "POST", { serial: "one" })).status).toBe(409);
    } finally {
      for (const path of [snapshots, bad, replacement]) if (existsSync(path)) unlinkSync(path);
      await request("/surface/control", "POST", { controller: "none" });
      await request("/stop", "POST");
      await resetNewTestState();
    }
  });
  test("mirrored standalone and legacy simulator markers disable screen power", async () => {
    const fields = join(dir, "devices-fields");
    const noTransport = join(dir, "no-transport");
    try {
      for (const marker of [
        "device:simulator product:simulator_phone model:Compose_Preview_Phone",
        "device:simulator", "model:Compose_Preview_Simulator",
        "model:Test_Phone",
      ]) {
        writeFileSync(fields, marker);
        if (marker === "model:Test_Phone") writeFileSync(noTransport, "");
        expect((await request("/select", "POST", { serial: "one", transportID: marker === "model:Test_Phone" ? null : "7" })).status).toBe(200);
        await frame();
        expect((await (await request("/state")).json() as any).screenPower).toBe(false);
        const before = countCommands("KEYCODE_POWER");
        expect((await request("/navigation", "POST", { action: "screen-power", serial: "one" })).status).toBe(409);
        expect(countCommands("KEYCODE_POWER")).toBe(before);
        await request("/stop", "POST");
        expect((await (await request("/state")).json() as any).screenPower).toBe(false);
      }
    } finally {
      for (const path of [fields, noTransport]) if (existsSync(path)) unlinkSync(path);
      await request("/stop", "POST");
      await resetNewTestState();
    }
  });
  async function waitForAvdIdle() {
    for (let i = 0; i < 100; i++) {
      const list = await (await request("/avds")).json() as { devices: { name: string; status: string }[] };
      if (list.devices.find((device) => device.name === "Pixel_8")?.status === "idle") return;
      await Bun.sleep(10);
    }
    throw new Error("The fixture AVD did not finish stopping.");
  }

  const testExternal = process.platform === "darwin" || process.platform === "linux" ? test : test.skip;
  async function fakeAvdConsole(reply: (socket: Socket, line: string) => void = () => {}) {
    const commands: string[] = [];
    const sockets = new Set<Socket>();
    let connections = 0;
    let port = 5584;
    const server = createServer((socket) => {
      connections++;
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      socket.write("Android Console: Authentication required\r\n" +
        "Android Console: type 'auth <auth_token>' to authenticate\r\n" +
        "Android Console: you can find your <auth_token> in \r\n" +
        "'/path/from/peer/must/not/be/read'\r\nOK\r\n");
      let pending = "";
      socket.on("data", (data) => {
        pending += data.toString();
        let end: number;
        while ((end = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          commands.push(line);
          reply(socket, line);
        }
      });
    });
    for (; port >= 5554; port -= 2) {
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, "127.0.0.1", () => {
            server.removeListener("error", reject);
            resolve();
          });
        });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      }
    }
    if (!server.listening) throw new Error("No free port for the fake Android Emulator console.");
    const serial = `emulator-${port}`;
    const secret = join(home, ".emulator_console_auth_token");
    const replacement = join(dir, "replacement");
    writeFileSync(secret, "fixture-token\n");
    writeFileSync(join(dir, "devices"), `${serial}\none\n`);
    const prepare = (fields = {}) => request("/avds/prepare-stop", "POST",
      { name: "Pixel_8", serial, transportID: "8", ...fields });
    const stop = (confirmationID: string) => request("/avds/stop-external", "POST", { confirmationID });
    const confirm = async () => {
      const result = await prepare();
      expect(result.status).toBe(200);
      const handle = await result.json() as { confirmationID: string; expiresInMs: number };
      expect(handle.expiresInMs).toBeGreaterThan(0);
      expect(handle.expiresInMs).toBeLessThanOrEqual(15_000);
      return handle.confirmationID;
    };
    return {
      commands, prepare, confirm, stop, serial, secret, replacement, connections: () => connections,
      async close() {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await request("/stop", "POST");
        writeFileSync(join(dir, "devices"), "one\ntwo\n");
        for (const file of [secret, replacement]) if (existsSync(file)) unlinkSync(file);
      },
    };
  }

  function replyToAvdVerification(socket: Socket, line: string) {
    if (line === "avd name") socket.write("Pixel_8\r\nOK\r\n");
    if (line === "auth fixture-token") {
      socket.write("Android Console: type 'help' for a list of commands\r\nOK\r\n");
    }
  }

  testExternal("external AVD stop is authenticated, pinned and one-use", async () => {
    const peer = await fakeAvdConsole((socket, line) => {
      replyToAvdVerification(socket, line);
      if (line === "kill") socket.end("OK: killing emulator, bye bye\r\nOK\r\n");
    });
    try {
      await waitForAvdIdle();
      expect((await fetch(base + "/avds/prepare-stop", { method: "POST" })).status).toBe(401);
      expect((await fetch(base + "/avds/stop-external", { method: "POST" })).status).toBe(401);
      expect(await (await request("/avds")).json()).toMatchObject({ devices: [
        { serial: peer.serial, name: "Pixel_8", status: "idle", runID: null, externalStopTransportID: "8" },
      ] });
      expect((await peer.prepare({ serial: "emulator-5555" })).status).toBe(400);
      expect((await peer.prepare({ transportID: "08" })).status).toBe(400);
      expect((await peer.prepare({ transportID: "7" })).status).toBe(409);
      expect((await request("/avds/stop", "POST", { runID: peer.serial })).status).toBe(409);
      expect(peer.connections()).toBe(0);
      expect((await request("/select", "POST", { serial: peer.serial, transportID: "8" })).status).toBe(200);
      const checks = countCommands("ro.boot.qemu.avd_name");
      const confirmationID = await peer.confirm();
      expect((await peer.prepare()).status).toBe(409);
      expect(peer.commands).toEqual(["avd name", "auth fixture-token"]);
      const stopped = await peer.stop(confirmationID);
      expect(stopped.status).toBe(200);
      expect(await stopped.json()).toEqual({ ok: true });
      expect((await peer.stop(confirmationID)).status).toBe(409);
      expect((await (await request("/state")).json() as any).selectedSerial).toBeNull();
      expect(peer.connections()).toBe(1);
      expect(peer.commands).toEqual(["avd name", "auth fixture-token", "kill"]);
      expect(countCommands("ro.boot.qemu.avd_name") - checks).toBe(2);
      expect(commandLog()).toContain('["-t","8","shell","getprop","ro.boot.qemu.avd_name"]');
      expect(commandLog()).not.toContain('"emu","kill"');
      expect(commandLog()).not.toContain("fixture-token");
    } finally { await peer.close(); }
  });

  testExternal("external AVD stop rejects transport replacement and preserves a newer mirror after dispatch", async () => {
    let acknowledge: Socket | undefined;
    const peer = await fakeAvdConsole((socket, line) => {
      replyToAvdVerification(socket, line);
      if (line === "kill") acknowledge = socket;
    });
    try {
      // The shared fixture assigns transport 23 to replacements of "one"
      // as well; only the selected AVD is present in this race.
      writeFileSync(join(dir, "devices"), `${peer.serial}\n`);
      const stale = await peer.confirm();
      writeFileSync(peer.replacement, "");
      expect((await peer.stop(stale)).status).toBe(409);
      expect(peer.commands).not.toContain("kill");
      unlinkSync(peer.replacement);
      const confirmationID = await peer.confirm();
      const stopping = peer.stop(confirmationID);
      for (let i = 0; i < 100 && !acknowledge; i++) await Bun.sleep(10);
      expect(acknowledge).toBeDefined();
      writeFileSync(peer.replacement, "");
      expect((await request("/select", "POST", { serial: peer.serial, transportID: "23" })).status).toBe(200);
      acknowledge?.write("OK: killing emulator, bye bye\r\n");
      expect((await stopping).status).toBe(200);
      // A generic OK in a later write is not needed to finish the response.
      acknowledge?.end("OK\r\n");
      expect((await (await request("/state")).json() as any).selectedSerial).toBe(peer.serial);
      expect(peer.connections()).toBe(2);
      expect(peer.commands.filter((line) => line === "kill")).toHaveLength(1);
    } finally { await peer.close(); }
  });

  testExternal("external AVD stop refuses stray acknowledgements, mismatched consoles and ambiguous kill replies", async () => {
    let mode: "wrong-name" | "stray" | "kill-closed" | "disconnect" = "wrong-name";
    let retained: Socket | undefined;
    const peer = await fakeAvdConsole((socket, line) => {
      retained = socket;
      if (line === "avd name" && mode === "wrong-name") return void socket.write("Other_AVD\r\nOK\r\n");
      if (line === "avd name" && mode === "stray") return void socket.write("Pixel_8\r\nOK\r\nOK\r\n");
      replyToAvdVerification(socket, line);
      if (line === "kill") socket.end("OK\r\n");
    });
    try {
      writeFileSync(peer.secret, "fixture-token\nkill\n");
      expect((await peer.prepare()).status).toBe(409);
      expect(peer.connections()).toBe(0);
      writeFileSync(peer.secret, "fixture-token\n");
      expect((await peer.prepare()).status).toBe(409);
      expect(peer.commands).toEqual(["avd name"]);
      mode = "stray";
      expect((await peer.prepare()).status).toBe(409);
      expect(peer.commands).toEqual(["avd name", "avd name"]);
      mode = "disconnect";
      const disconnected = await peer.confirm();
      retained?.destroy();
      expect((await peer.stop(disconnected)).status).toBe(409);
      expect(peer.commands).not.toContain("kill");
      mode = "kill-closed";
      const confirmationID = await peer.confirm();
      const stopped = await peer.stop(confirmationID);
      expect(stopped.status).toBe(409);
      expect(await stopped.json()).toEqual({ message: "The emulator stop outcome is unknown. Check its status before trying again." });
      expect((await peer.stop(confirmationID)).status).toBe(409);
      expect(peer.commands.filter((line) => line === "kill")).toHaveLength(1);
    } finally { await peer.close(); }
  });

  test("AVD automatic mirroring checks ownership and occupancy without granting agent access", async () => {
    let runID = "";
    try {
      expect((await fetch(base + "/avds/mirror", { method: "POST" })).status).toBe(401);
      appendFileSync(join(dir, "log"), "");
      const before = countCommands('"emulator-launch"');
      const started = await request("/avds/start", "POST", { name: "Pixel_8" });
      expect(started.status).toBe(200);
      ({ runID } = await started.json() as { runID: string });
      expect(runID).toBeTruthy();
      await waitForCommand('"emulator-launch"', before);
      expect(commandLog().split("\n").filter((line) => line.startsWith('["emulator-launch"')).at(-1))
        .toBe('["emulator-launch","-avd","Pixel_8","-no-window"]');
      const mirror = (id: string, extra = {}) => request("/avds/mirror", "POST", { runID: id, ...extra });
      expect((await mirror(runID, { sessionID: session })).status).toBe(400);
      expect((await mirror(runID, { quality: 2 })).status).toBe(400);
      expect((await mirror("wrong")).status).toBe(409);
      expect((await mirror(runID)).status).toBe(409);
      writeFileSync(join(dir, "devices"), "one\nemulator-5554\n");
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      expect((await mirror(runID)).status).toBe(409);
      expect((await (await request("/state")).json() as any).selectedSerial).toBe("one");
      await request("/stop", "POST");
      const response = await mirror(runID);
      expect(response.status).toBe(200);
      const mirrored = await response.json();
      expect(mirrored).toMatchObject({ selectedSerial: "emulator-5554" });
      expect(mirrored).not.toHaveProperty("quality");
      await frame(0, "image/jpeg");
      expect((await access()).enabled).toBe(false);
      expect(existsSync(descriptor(session))).toBe(false);
      expect((await request("/avds/stop", "POST", { runID })).status).toBe(200);
      await request("/stop", "POST");
      expect((await mirror(runID)).status).toBe(409);
    } finally {
      await request("/stop", "POST");
      if (runID) await request("/avds/stop", "POST", { runID });
      writeFileSync(join(dir, "devices"), "one\ntwo\n");
    }
  });
  test.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
    "AVD power grants only its reported fresh first frame once", async () => {
      const report = join(dir, "devices-avd-report");
      const releaseReport = join(dir, "devices-avd-release-report");
      const devices = join(dir, "devices");
      const hang = join(dir, "hang");
      const jpegNow = join(dir, "jpeg-now");
      const replacement = join(dir, "replacement");
      const start = (value: object) => request("/avds/start", "POST", { name: "Pixel_8", ...value });
      const launchCount = () => countCommands('"emulator-launch"');
      const launches = () => commandLog().trim().split("\n").filter((line) => line.startsWith('["emulator-launch"'));
      const mirror = (runID: string) => request("/avds/mirror", "POST", { runID });
      let runID: string | undefined;
      try {
        await resetNewTestState();
        for (const value of [{ sessionID: [] }, { sessionID: "../session" }, { sessionID: session, avd: "two" }]) {
          expect((await start(value)).status).toBe(400);
        }
        expect((await fetch(base + "/avds/start", { method: "POST" })).status).toBe(401);
        for (const scenario of [
          { port: "5554", serial: "emulator-5554", grant: true },
          { port: "delayed", serial: "emulator-5554", grant: true },
          { port: "delayed", serial: "emulator-5554", reportAfterMirror: true },
          { port: "5554", serial: "emulator-5556" },
          { port: "5554", serial: "emulator-5554", preexisting: true },
          { port: "5554\n", serial: "emulator-5554" },
          { port: "absent", serial: "emulator-5554" },
          { port: "5554", serial: "emulator-5554", replaceEarly: true },
          { port: "5554", serial: "emulator-5554", stopEarly: true },
        ]) {
          await waitForAvdIdle();
          writeFileSync(devices, scenario.preexisting ? `one\n${scenario.serial}\n` : "one\n");
          writeFileSync(report, scenario.port);
          writeFileSync(hang, "");
          const before = launchCount();
          const started = await start({ sessionID: session });
          expect(started.status).toBe(200);
          ({ runID } = await started.json() as { runID: string });
          const id = runID;
          await waitForCommand('"emulator-launch"', before);
          const args = JSON.parse(launches().at(-1)!) as string[];
          expect(args.slice(1, 5)).toEqual(["-avd", "Pixel_8", "-no-window", "-report-console"]);
          const target = args[5].match(/^unix:(.*),max=[0-9]+$/);
          expect(target).not.toBeNull();
          const socket = target![1];
          const pendingReport = scenario.port === "absent" || scenario.port === "delayed";
          if (!pendingReport) {
            for (let i = 0; i < 50 && existsSync(socket); i++) await Bun.sleep(10);
            expect(existsSync(socket)).toBe(false);
          } else {
            expect(statSync(join(socket, "..")).mode & 0o777).toBe(0o700);
          }
          expect(await access()).toMatchObject({ enabled: false });
          writeFileSync(devices, `one\n${scenario.serial}\n`);
          const displays = countCommands('"wm"');
          const mirroring = mirror(id);
          if (scenario.port === "delayed" && !scenario.reportAfterMirror) {
            await waitForCommand('"wm"', displays);
            expect(existsSync(socket)).toBe(true);
            await Bun.sleep(60);
            writeFileSync(releaseReport, "");
          }
          expect((await mirroring).status).toBe(200);
          expect(await access()).toMatchObject({ enabled: false });
          if (scenario.port === "absent" || scenario.reportAfterMirror) expect(existsSync(socket)).toBe(true);
          if (scenario.reportAfterMirror) {
            // Manual mirroring already consumed the chat binding but must not
            // break the child's later report handshake.
            writeFileSync(releaseReport, "");
            for (let i = 0; i < 50 && existsSync(socket); i++) await Bun.sleep(10);
            expect(existsSync(socket)).toBe(false);
          }
          if (scenario.stopEarly) {
            expect((await request("/avds/stop", "POST", { runID: id })).status).toBe(200);
            runID = undefined;
          }
          if (scenario.replaceEarly) {
            writeFileSync(replacement, "");
            expect(await (await request("/state")).json()).toMatchObject({ selectedSerial: null });
            rmSync(replacement);
          } else {
            writeFileSync(jpegNow, "");
            await frame();
          }
          expect(await access()).toMatchObject({ enabled: !!scenario.grant });
          expect(await access("sesOther")).toMatchObject({ enabled: false });
          if (scenario.port !== "absent") expect(existsSync(socket)).toBe(false);
          expect((await request("/stop", "POST")).status).toBe(200);
          expect(await access()).toMatchObject({ enabled: false });
          if (scenario.grant) {
            expect((await mirror(id)).status).toBe(200);
            await frame();
            expect(await access()).toMatchObject({ enabled: false });
            expect((await request("/stop", "POST")).status).toBe(200);
          }
          if (runID) expect((await request("/avds/stop", "POST", { runID })).status).toBe(200);
          expect(existsSync(socket)).toBe(false);
          runID = undefined;
          if (scenario.stopEarly) expect((await mirror(id)).status).toBe(409);
          rmSync(jpegNow, { force: true });
          rmSync(hang, { force: true });
          rmSync(releaseReport, { force: true });
        }
      } finally {
        await request("/stop", "POST");
        if (runID) await request("/avds/stop", "POST", { runID });
        for (const file of [report, releaseReport, hang, jpegNow, replacement]) rmSync(file, { force: true });
        writeFileSync(devices, "one\ntwo\n");
        await waitForAvdIdle();
      }
    }, 20_000);
  test("AVD automatic mirroring retries a screen size that is not ready", async () => {
    let runID = "";
    try {
      await waitForAvdIdle();
      const started = await request("/avds/start", "POST", { name: "Pixel_8" });
      expect(started.status).toBe(200);
      ({ runID } = await started.json() as { runID: string });
      writeFileSync(join(dir, "devices"), "one\nemulator-5554\n");
      writeFileSync(join(dir, "display-not-ready"), "");
      const before = countCommands('"wm"');
      const response = await request("/avds/mirror", "POST", { runID });
      expect(response.status).toBe(200);
      expect(countCommands('"wm"') - before).toBe(3);
      expect(commandLog()).toContain('["-t","8","shell","wm","size"]');
      expect((await access()).enabled).toBe(false);
    } finally {
      await request("/stop", "POST");
      if (runID) await request("/avds/stop", "POST", { runID });
      if (existsSync(join(dir, "display-not-ready"))) unlinkSync(join(dir, "display-not-ready"));
      writeFileSync(join(dir, "devices"), "one\ntwo\n");
    }
  });
  test("manual AVD selection rejects a transport changed since the list was displayed", async () => {
    const raceLog = join(dir, "log-avd-mirror-race");
    const replacement = join(dir, "replacement");
    const serial = "emulator-5554";
    try {
      await request("/stop", "POST");
      await waitForAvdIdle();
      writeFileSync(join(dir, "devices"), `${serial}\n`);
      writeFileSync(raceLog, "");
      expect(await (await request("/avds")).json()).toMatchObject({
        devices: [{ name: "Pixel_8", serial, transportID: "8" }],
      });
      expect(await (await request("/state")).json()).toMatchObject({
        devices: [{ serial, transportID: "8" }],
      });
      expect(readFileSync(raceLog, "utf8")).toContain('["-t","8","shell","getprop","ro.boot.qemu.avd_name"]');
      writeFileSync(raceLog, "");
      writeFileSync(replacement, "");
      const response = await request("/select", "POST", { serial, transportID: "8", sessionID: session });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ status: "idle", selectedSerial: null, message: expect.stringContaining("Refresh") });
      expect((await access()).enabled).toBe(false);
      expect(existsSync(descriptor(session))).toBe(false);
      expect(readFileSync(raceLog, "utf8")).toBe('["devices","-l"]\n["inventory","23"]\n');
    } finally {
      for (const path of [raceLog, replacement]) rmSync(path, { force: true });
      writeFileSync(join(dir, "devices"), "one\ntwo\n");
    }
  });
  test("AVD automatic mirroring rejects a replacement before the first display readiness probe", async () => {
    const raceLog = join(dir, "log-avd-mirror-race");
    const afterName = `${raceLog}-after-name`;
    const replacement = join(dir, "replacement");
    let runID = "";
    try {
      await request("/stop", "POST");
      await waitForAvdIdle();
      const started = await request("/avds/start", "POST", { name: "Pixel_8" });
      expect(started.status).toBe(200);
      ({ runID } = await started.json() as { runID: string });
      writeFileSync(join(dir, "devices"), "emulator-5554\n");
      writeFileSync(raceLog, "");
      writeFileSync(afterName, "");
      expect((await request("/avds/mirror", "POST", { runID })).status).toBe(409);
      const commands = readFileSync(raceLog, "utf8").trim().split("\n").map((line) => JSON.parse(line));
      expect(commands).toEqual([
        ["devices", "-l"], ["inventory", "8"],
        ["-t", "8", "shell", "getprop", "ro.boot.qemu.avd_name"],
        ["devices", "-l"], ["inventory", "23"],
      ]);
      expect((await access()).enabled).toBe(false);
      expect(existsSync(descriptor(session))).toBe(false);
    } finally {
      if (runID) await request("/avds/stop", "POST", { runID });
      for (const path of [raceLog, afterName, replacement]) rmSync(path, { force: true });
      writeFileSync(join(dir, "devices"), "one\ntwo\n");
    }
  });
  test("manual selection rechecks the transport after display size and before capture", async () => {
    const raceLog = join(dir, "log-avd-mirror-race");
    const afterSize = `${raceLog}-after-size`;
    const replacement = join(dir, "replacement");
    try {
      await request("/stop", "POST");
      writeFileSync(join(dir, "devices"), "one\ntwo\n");
      writeFileSync(raceLog, "");
      writeFileSync(afterSize, "");
      const response = await selectOwner();
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ status: "error", selectedSerial: null, message: expect.stringContaining("Refresh") });
      expect((await access()).enabled).toBe(false);
      expect(existsSync(descriptor(session))).toBe(false);
      expect(readFileSync(raceLog, "utf8").trim().split("\n").map((line) => JSON.parse(line))).toEqual([
        ["devices", "-l"], ["-t", "7", "shell", "wm", "size"], ["devices", "-l"],
      ]);
    } finally {
      for (const path of [raceLog, afterSize, replacement]) rmSync(path, { force: true });
      await request("/stop", "POST");
    }
  });
  test("select requires an explicit valid transport ID or a truly ID-less row", async () => {
    const fields = join(dir, "devices-fields");
    const noTransport = join(dir, "no-transport");
    try {
      await request("/stop", "POST");
      writeFileSync(join(dir, "devices"), "one\ntwo\n");
      const before = commandLog();
      for (const transportID of [undefined, 7, false, {}, "", "0", "07", "7\n", "12345678901234567890"]) {
        expect((await request("/select", "POST", { serial: "one", transportID })).status).toBe(400);
      }
      expect(commandLog()).toBe(before);
      expect((await selectOwner(session, null)).status).toBe(409);
      writeFileSync(fields, "transport_id:7");
      // The fixture appends each row's ID; here the fields also claim 7 on another row.
      expect((await selectOwner()).status).toBe(409);
      writeFileSync(noTransport, "");
      writeFileSync(fields, "transport_id:broken");
      const beforeWm = countCommands('"wm"');
      expect((await selectOwner(session, null)).status).toBe(409);
      expect(countCommands('"wm"')).toBe(beforeWm);
      rmSync(fields);
      expect(await (await request("/state")).json()).toMatchObject({ devices: [{ serial: "one", transportID: null }, { serial: "two", transportID: null }] });
      expect((await selectOwner(session, null)).status).toBe(200);
      await frame();
      expect((await access()).enabled).toBe(false);
      expect(existsSync(descriptor(session))).toBe(false);
    } finally {
      await request("/stop", "POST");
      for (const path of [fields, noTransport]) rmSync(path, { force: true });
    }
  });
  test("AVD automatic mirroring rejects a transport replaced after the final inventory check", async () => {
    const raceLog = join(dir, "log-avd-mirror-race");
    const replacement = join(dir, "replacement");
    let runID = "";
    try {
      const stopped = await request("/stop", "POST");
      await stopped.json();
      writeFileSync(raceLog, "");
      await waitForAvdIdle();
      const started = await request("/avds/start", "POST", { name: "Pixel_8" });
      expect(started.status).toBe(200);
      ({ runID } = await started.json() as { runID: string });
      // The shared fixture also assigns replacement transport 23 to "one".
      writeFileSync(join(dir, "devices"), "emulator-5554\n");

      const response = await request("/avds/mirror", "POST", { runID });
      const commands = () => readFileSync(raceLog, "utf8").trim().split("\n")
        .map((line) => JSON.parse(line) as string[]);
      const probed = commands().findIndex((args) => args.join(" ") === "-t 8 shell wm size");
      expect(probed).toBeGreaterThanOrEqual(0);
      expect(commands().slice(probed, probed + 5)).toEqual([
        ["-t", "8", "shell", "wm", "size"],
        ["devices", "-l"], ["inventory", "8"],
        ["devices", "-l"], ["inventory", "23"],
      ]);
      expect(response.status).toBe(409);
      expect(await (await request("/state")).json()).toMatchObject({ selectedSerial: null, status: "idle" });
      const seq = await expectClear(await request("/surface/frame?after=0"));
      expect((await request("/surface/input", "POST", { events: [pointer("down", 0, 0)] },
        { "x-surface-frame-seq": String(seq), "x-surface-viewer": "viewer" })).status).toBe(409);
      expect((await access()).enabled).toBe(false);
      expect(existsSync(descriptor(session))).toBe(false);
      expect(commands().slice(probed + 5).filter(([flag]) => flag === "-t" || flag === "-s")).toEqual([]);
    } finally {
      await request("/stop", "POST");
      if (runID) await request("/avds/stop", "POST", { runID });
      for (const path of [raceLog, `${raceLog}-armed`, replacement]) rmSync(path, { force: true });
      writeFileSync(join(dir, "devices"), "one\ntwo\n");
    }
  });
  test("manual mirroring cancels AVD screen size retries", async () => {
    let runID = "";
    try {
      await waitForAvdIdle();
      const started = await request("/avds/start", "POST", { name: "Pixel_8" });
      expect(started.status).toBe(200);
      ({ runID } = await started.json() as { runID: string });
      writeFileSync(join(dir, "devices"), "one\nemulator-5554\n");
      writeFileSync(join(dir, "display-not-ready"), "");
      const before = countCommands('"wm"');
      const automatic = request("/avds/mirror", "POST", { runID });
      await waitForCommand('"wm"', before);
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      expect((await automatic).status).toBe(409);
      expect(countCommands('"wm"') - before).toBe(2);
      expect((await (await request("/state")).json() as any).selectedSerial).toBe("one");
    } finally {
      await request("/stop", "POST");
      if (runID) await request("/avds/stop", "POST", { runID });
      if (existsSync(join(dir, "display-not-ready"))) unlinkSync(join(dir, "display-not-ready"));
      writeFileSync(join(dir, "devices"), "one\ntwo\n");
    }
  });
  test("manual keyboard and paste preserve shell arguments and require the active viewer and frame", async () => {
    expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
    const seq = await frame();
    const headers = { "x-surface-frame-seq": String(seq), "x-surface-viewer": "typing" };
    const send = (events: unknown[], h = headers) => request("/surface/input", "POST", { events }, h);
    const inputs = () => existsSync(join(dir, "input-log"))
      ? readFileSync(join(dir, "input-log"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
    const before = countCommands('"input"');
    expect((await send([{ type: "text", text: "denied" }])).status).toBe(409);
    expect((await request("/surface/control", "POST", { controller: "user", viewer: "typing" })).status).toBe(200);
    expect((await send([{ type: "text", text: "denied" }], { ...headers, "x-surface-viewer": "other" })).status).toBe(409);
    expect((await send([{ type: "text", text: "denied" }], { ...headers, "x-surface-frame-seq": "0" })).status).toBe(409);
    expect(countCommands('"input"')).toBe(before);
    const paste = "e\u0301 😀 ' \" $HOME `id` ; $(id) \\\nsecond line";
    expect((await send([key("down", "Я", { ...modifiers, shift: true })])).status).toBe(200);
    expect(inputs()).toEqual([["text", "Я"]]);
    expect((await send([key("up", "Я"), key("down", "e\u0301"), key("down", "👩‍💻"),
      key("down", "Dead"), key("down", "x", { ...modifiers, ctrl: true }),
      key("down", "Backspace"), key("down", "Enter"), { type: "text", text: paste }])).status).toBe(200);
    expect(inputs()).toEqual([["text", "Я"], ["text", "e\u0301"], ["text", "👩‍💻"],
      ["keyevent", "KEYCODE_DEL"], ["keyevent", "KEYCODE_ENTER"], ["text", paste]]);
    expect(commandLog()).toContain('["-t","7","shell","input","text"');
    const sent = countCommands('"input"');
    for (const text of ["bad%s", "bad\0text", "\ud800", "x".repeat(16_001)]) {
      const response = await send([{ type: "text", text }]);
      expect(response.status).toBe(422);
      expect(JSON.stringify(await response.json())).not.toContain(text);
    }
    expect(countCommands('"input"')).toBe(sent);
    writeFileSync(join(dir, "input-fail"), "");
    const failure = await send([{ type: "text", text: "private" }]);
    expect(failure.status).toBe(500);
    expect(await failure.json()).toEqual({ error: "input failed" });
    unlinkSync(join(dir, "input-fail"));
    const state = await (await request("/state")).json() as any;
    expect(state.status).toBe("live");
    expect(state.message).toBeNull();
    expect((await send([key("down", "😀")])).status).toBe(200);
    expect(inputs().at(-1)).toEqual(["text", "😀"]);
    await request("/stop", "POST");
    writeFileSync(join(dir, "no-transport"), "");
    expect((await request("/select", "POST", { serial: "one", transportID: null })).status).toBe(200);
    const next = await frame(seq);
    expect((await request("/surface/control", "POST", { controller: "user", viewer: "typing" })).status).toBe(200);
    const previous = countCommands('"input"');
    expect((await send([{ type: "text", text: "denied" }], { ...headers, "x-surface-frame-seq": String(next) })).status).toBe(409);
    expect(countCommands('"input"')).toBe(previous);
    unlinkSync(join(dir, "no-transport"));
    await request("/surface/control", "POST", { controller: "none" });
    await request("/stop", "POST");
  });
  test("freeze keeps the published frame, cancels touch and invalidates old input tokens", async () => {
    await resetNewTestState();
    const snapshots = join(dir, "snapshots");
    try {
      expect((await selectOwner()).status).toBe(200);
      const seq = await frame();
      const headers = { "x-surface-frame-seq": String(seq), "x-surface-viewer": "freeze-viewer" };
      const freeze = (value: object, h: Record<string, string> = headers) => request("/mirror/freeze", "POST", value, h);
      const input = (events: unknown[], h = headers) => request("/surface/input", "POST", { events }, h);
      const pause = { serial: "one", frozen: true };
      expect((await fetch(base + "/mirror/freeze", { method: "POST" })).status).toBe(401);
      expect((await freeze(pause, {})).status).toBe(400);
      expect((await freeze(pause, { ...headers, "x-surface-frame-seq": `${seq}.0` })).status).toBe(400);
      expect((await freeze({ ...pause, extra: true })).status).toBe(400);
      expect((await freeze({ ...pause, serial: "two" })).status).toBe(409);
      expect((await freeze(pause, { ...headers, "x-surface-frame-seq": String(seq + 1000) })).status).toBe(409);
      await request("/surface/control", "POST", { controller: "user", viewer: "freeze-viewer" });
      expect((await freeze(pause, { ...headers, "x-surface-viewer": "foreign" })).status).toBe(409);
      await enableLiveGestures("one", headers);
      expect((await input([pointer("down", 50, 100)])).status).toBe(200);
      const frozen = await freeze(pause);
      expect(frozen.status).toBe(200);
      expect(await frozen.json()).toMatchObject({ frozen: true, gestureMode: "live" });
      expect((await gestureMode("one", "buffered", headers)).status).toBe(409);
      expect((await input([pointer("up", 50, 100)])).status).toBe(409);
      expect(commandLog()).toContain('["-t","7","shell","input","motionevent","CANCEL","360","640"]');
      expect(commandLog()).toContain('["-t","7","exec-out","screenrecord","--output-format=h264","-"]');
      expect((await request("/navigation", "POST", { serial: "one", action: "home" }, headers)).status).toBe(409);
      expect((await request("/mirror/screenshot", "POST", { serial: "one" })).status).toBe(409);
      expect((await request(`/surface/frame?after=${seq}&wait=10`)).status).toBe(204);
      expect(await frame()).toBe(seq);

      await request("/surface/control", "POST", { controller: "none" });
      const pinnedSnapshot = '["-t","7","exec-out","screencap","-p"]';
      const before = countCommands(pinnedSnapshot);
      writeFileSync(snapshots, "");
      for (let i = 0; i < 200 && countCommands(pinnedSnapshot) === before; i++) await Bun.sleep(10);
      expect(countCommands(pinnedSnapshot)).toBeGreaterThan(before);
      const observed = await request("/agent/screenshot", "GET", undefined, agentHeaders());
      expect(observed.status).toBe(200);
      await observed.arrayBuffer();
      const { target } = await access();
      expect((await request("/agent/back", "POST", { target }, agentHeaders())).status).toBe(409);
      expect(await frame()).toBe(seq);

      const resumed = await freeze({ ...pause, frozen: false });
      expect(resumed.status).toBe(200);
      expect(await resumed.json()).toMatchObject({ frozen: false, gestureMode: "live" });
      expect((await input([pointer("down", 50, 100)])).status).toBe(409);
      const fresh = await frame(seq, "image/png");
      expect(fresh).toBeGreaterThan(seq);
      expect((await freeze(pause, { ...headers, "x-surface-frame-seq": String(fresh) })).status).toBe(200);
      const stopped = await request("/stop", "POST");
      expect(await stopped.json()).toMatchObject({ frozen: false, status: "idle", gestureMode: "buffered" });
    } finally {
      if (existsSync(snapshots)) unlinkSync(snapshots);
      await resetNewTestState();
    }
  });
  test("dock D-pad and controlled keyboard arrows use the verified pinned transport", async () => {
    await resetNewTestState();
    const replacement = join(dir, "replacement");
    try {
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      const seq = await frame();
      const headers = { "x-surface-frame-seq": String(seq), "x-surface-viewer": "dpad-viewer" };
      const navigate = (action: string, h: Record<string, string> = headers) =>
        request("/navigation", "POST", { serial: "one", action }, h);
      expect((await navigate("dpad-up", {})).status).toBe(400);
      expect((await navigate("dpad-up", { ...headers, "x-surface-frame-seq": String(seq + 1000) })).status).toBe(409);
      const arrows = () => request("/surface/input", "POST", { events: [key("down", "ArrowLeft"), key("up", "ArrowRight")] }, headers);
      expect((await arrows()).status).toBe(409);
      await request("/surface/control", "POST", { controller: "user", viewer: "dpad-viewer" });
      expect((await navigate("dpad-up", { ...headers, "x-surface-viewer": "foreign" })).status).toBe(409);
      expect((await arrows()).status).toBe(200);
      expect(commandLog()).toContain('["-t","7","shell","input","keyevent","KEYCODE_DPAD_LEFT"]');
      expect(commandLog()).not.toContain("KEYCODE_DPAD_RIGHT");
      for (const direction of ["up", "down", "left", "right", "center"]) {
        expect((await navigate(`dpad-${direction}`)).status).toBe(200);
        expect(commandLog()).toContain(`["-t","7","shell","input","keyevent","KEYCODE_DPAD_${direction.toUpperCase()}"]`);
      }
      writeFileSync(replacement, "");
      const prior = countCommands("KEYCODE_DPAD_CENTER");
      expect((await navigate("dpad-center")).status).toBe(409);
      expect(countCommands("KEYCODE_DPAD_CENTER")).toBe(prior);
    } finally {
      if (existsSync(replacement)) unlinkSync(replacement);
      await resetNewTestState();
    }
  });
  test("mirror recording saves into Downloads, blocks Freeze and finalizes on transport loss", async () => {
    await resetNewTestState();
    const replacement = join(dir, "replacement");
    const noTransport = join(dir, "no-transport");
    const downloads = join(home, "Downloads");
    const outputs = () => readdirSync(downloads).filter((name) => name.endsWith(".mp4"));
    const initial = new Set(outputs());
    const selectOne = (transportID: string | null = "7") => request("/select", "POST", { serial: "one", transportID });
    const record = (value: object, headers: Record<string, string>) => request("/mirror/recording", "POST", value, headers);
    const context = (seq: number) => ({ "x-surface-frame-seq": String(seq), "x-surface-viewer": "recorder" });
    const start = { serial: "one", action: "start" };
    const stop = { serial: "one", action: "stop" };
    try {
      expect((await selectOne()).status).toBe(200);
      const seq = await frame();
      const headers = context(seq);
      expect((await record(start, {})).status).toBe(400);
      expect((await record({ ...start, path: "/other.mp4" }, headers)).status).toBe(400);
      expect((await record({ ...start, action: "pause" }, headers)).status).toBe(400);
      expect((await record({ ...start, serial: "two" }, headers)).status).toBe(409);
      await request("/surface/control", "POST", { controller: "user", viewer: "recorder" });
      expect((await record(start, { ...headers, "x-surface-viewer": "foreign" })).status).toBe(409);
      const started = await record(start, headers);
      expect(started.status).toBe(200);
      expect(await started.json()).toEqual({ ok: true });
      expect(await (await request("/state")).json()).toMatchObject({ recording: true, recordingMode: "frames" });
      expect((await record(start, headers)).status).toBe(409);
      expect((await request("/mirror/freeze", "POST", { serial: "one", frozen: true }, headers)).status).toBe(409);
      expect((await record(stop, context(seq + 1000))).status).toBe(409);
      const stopped = await record(stop, headers);
      expect(stopped.status).toBe(200);
      const { path } = await stopped.json() as { path: string };
      expect(path).toStartWith(downloads + "/");
      expect(readFileSync(path, "utf8")).toBe("fake-mp4");
      expect(await (await request("/state")).json()).toMatchObject({ recording: false, frozen: false });
      expect((await request("/mirror/freeze", "POST", { serial: "one", frozen: true }, headers)).status).toBe(200);

      expect((await selectOne()).status).toBe(200);
      const next = await frame(seq);
      expect((await record(start, context(next))).status).toBe(200);
      const previous = outputs().length;
      writeFileSync(replacement, "");
      expect(await (await request("/state")).json()).toMatchObject({ recording: false, frozen: false });
      for (let i = 0; i < 100 && outputs().length === previous; i++) await Bun.sleep(10);
      expect(outputs().length).toBe(previous + 1);
      expect((await record(stop, context(next))).status).toBe(409);
      unlinkSync(replacement);

      writeFileSync(noTransport, "");
      expect((await selectOne(null)).status).toBe(200);
      const legacy = await frame(next);
      expect(commandLog()).toContain('["-s","one","exec-out","screenrecord","--output-format=h264","-"]');
      expect((await record(start, context(legacy))).status).toBe(409);
    } finally {
      for (const marker of [replacement, noTransport]) if (existsSync(marker)) unlinkSync(marker);
      await resetNewTestState();
      for (const name of outputs()) if (!initial.has(name)) unlinkSync(join(downloads, name));
    }
  });
  test("unexpected recording failure reports a safe message without stopping the mirror", async () => {
    await resetNewTestState();
    const abort = join(dir, "recording-abort");
    try {
      expect((await selectOwner()).status).toBe(200);
      const seq = await frame();
      const headers = { "x-surface-frame-seq": String(seq), "x-surface-viewer": "recorder" };
      expect((await request("/mirror/recording", "POST", { serial: "one", action: "start" }, headers)).status).toBe(200);
      const grant = await access();
      writeFileSync(abort, "");
      const message = "Could not save the recording. Check FFmpeg with libx264 and access to Downloads.";
      let state: unknown;
      for (let i = 0; i < 100; i++) {
        state = await (await request("/state")).json();
        if ((state as { message?: string }).message === message) break;
        await Bun.sleep(10);
      }
      expect(state).toMatchObject({ status: "live", recording: false, message });
      expect(await access()).toEqual(grant);
    } finally {
      rmSync(abort, { force: true });
      await resetNewTestState();
    }
  });

  // Minimal progressive Annex B framing with matching SPS/PPS and successive
  // complete picture headers. The service fixture muxer writes its stdin
  // verbatim so these tests can compare the exact selected source prefix.
  const rawConfig = Buffer.from("000000016742c01eda11e40000000168ce3880", "hex");
  const [rawIdr, rawP1, rawP2, rawP3, rawP4] = [
    "0000000165b85ee0", "0000000141e2f7", "0000000141e4f7", "0000000141e6f7", "0000000141e8f7",
  ].map((hex) => Buffer.from(hex, "hex"));
  type RawState = { recording?: boolean; recordingMode?: string; recordingStartID?: string; message?: string; rotation?: boolean };
  async function waitForRecordState(predicate: (state: RawState) => boolean) {
    for (let i = 0; i < 100; i++) {
      const state = await (await request("/state")).json() as RawState;
      if (predicate(state)) return state;
      await Bun.sleep(10);
    }
    throw new Error("Fixture recording state did not arrive.");
  }
  async function rawMirror() {
    await resetNewTestState();
    const downloads = join(home, "Downloads");
    const rawFiles = ["raw-config", "raw-feed", "raw-burst", "raw-eof"].map((name) => join(dir, name));
    const [config, feed, burst, eof] = rawFiles;
    writeFileSync(config, Buffer.concat([rawConfig, rawIdr, rawP1, rawP2]));
    const outputNames = () => readdirSync(downloads).filter((name) => name.endsWith(".mp4"));
    const initialNames = new Set(outputNames());
    const newOutputs = () => outputNames().filter((name) => !initialNames.has(name));
    expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
    const seq = await frame();
    const context = (n = seq, viewer = "raw-viewer") =>
      ({ "x-surface-frame-seq": String(n), "x-surface-viewer": viewer });
    const recording = (action: string, n = seq, extra = {}, viewer?: string) =>
      request("/mirror/recording", "POST", { serial: "one", action, ...extra }, context(n, viewer));
    const owner = (viewer = "raw-viewer") => request("/surface/control", "POST", { controller: "user", viewer });
    const freeze = (n: number, frozen = true) => request("/mirror/freeze", "POST", { serial: "one", frozen }, context(n));
    await owner();
    return {
      seq, recording, owner, freeze, newOutputs,
      push: (...units: Buffer[]) => appendFileSync(feed, Buffer.concat(units)),
      burst: () => writeFileSync(burst, ""),
      eof: () => writeFileSync(eof, ""),
      async close() {
        await resetNewTestState();
        for (const file of [...rawFiles, ...newOutputs().map((name) => join(downloads, name))]) rmSync(file, { force: true });
      },
    };
  }

  test("original mirror recording joins after frame eviction, blocks Freeze and saves on ADB EOF", async () => {
    const raw = await rawMirror();
    try {
      const starting = raw.recording("start");
      const waiting = await waitForRecordState((state) => state.recordingMode === "waiting");
      expect(waiting.recording).not.toBe(true);
      expect(waiting.recordingStartID).toBeTruthy();
      expect(raw.newOutputs()).toEqual([]);
      raw.burst();
      const fresh = await frame(raw.seq);
      expect(fresh).toBeGreaterThan(raw.seq + 128);
      expect((await raw.freeze(raw.seq)).status).toBe(409);
      expect((await raw.freeze(fresh)).status).toBe(409);
      raw.push(rawIdr, rawP1);
      expect((await starting).status).toBe(200);
      const active = await waitForRecordState((state) => state.recordingMode === "stream");
      expect(active.recording).toBe(true);
      expect(active.recordingStartID).toBeUndefined();
      expect((await request(`/surface/frame?after=${fresh}&wait=10`)).status).toBe(204);
      await Bun.sleep(200);
      raw.push(rawP2, rawP3, rawP4);
      expect(countCommands('"screenrecord"')).toBe(1);
      raw.eof();
      const saved = await waitForRecordState((state) => !!state.message?.startsWith("Recording saved: "));
      expect(saved.recording).toBe(false);
      expect(saved.recordingMode).toBeUndefined();
      expect(readFileSync(saved.message!.slice("Recording saved: ".length))).toEqual(
        Buffer.concat([rawConfig, rawIdr, rawP1, rawP2, rawP3]));
      const ptsLine = commandLog().split("\n").find((line) => line.startsWith('["ivf-pts-us"'));
      const timestamps = JSON.parse(ptsLine!) as [string, number, number, number, number];
      expect(timestamps).toHaveLength(5);
      expect(timestamps[1]).toBe(0);
      expect(timestamps[2]).toBeLessThan(100_000);
      expect(timestamps[3] - timestamps[2]).toBeGreaterThan(150_000);
      expect(raw.newOutputs()).toHaveLength(1);
      expect(countCommands('"copy"')).toBe(1);
      expect(countCommands('"libx264"')).toBe(0);
    } finally { await raw.close(); }
  });

  test("original mirror recording joins live H264 behind a PNG preview after Resume", async () => {
    const raw = await rawMirror();
    const snapshots = join(dir, "snapshots");
    try {
      writeFileSync(snapshots, "");
      // The fake live video publishes one JPEG; the quiet preview eventually
      // shows a PNG while the same pinned ADB stream remains open.
      expect((await raw.freeze(raw.seq)).status).toBe(200);
      const blocked = await raw.recording("start");
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toEqual({ message: "Resume the mirror before recording." });
      expect((await raw.freeze(raw.seq, false)).status).toBe(200);
      expect((await raw.recording("start")).status).toBe(409);
      const preview = await frame(raw.seq, "image/png");
      const starting = raw.recording("start", preview);
      await waitForRecordState((state) => state.recordingMode === "waiting");
      raw.push(rawIdr, rawP1);
      expect((await starting).status).toBe(200);
      await waitForRecordState((state) => state.recordingMode === "stream");
      const stopped = await raw.recording("stop", preview);
      expect(stopped.status).toBe(200);
      const { path } = await stopped.json() as { path: string };
      expect(readFileSync(path)).toEqual(Buffer.concat([rawConfig, rawIdr]));
      expect(countCommands('"screenrecord"')).toBe(1);
      expect(countCommands('"libx264"')).toBe(0);
    } finally {
      rmSync(snapshots, { force: true });
      await raw.close();
    }
  });

  test("waiting original mirror recording blocks Freeze, can be canceled and rejects viewer drift", async () => {
    const raw = await rawMirror();
    try {
      const starting = raw.recording("start");
      const first = await waitForRecordState((state) => state.recordingMode === "waiting");
      expect((await raw.freeze(raw.seq)).status).toBe(409);
      expect((await raw.recording("cancel", raw.seq, { startID: first.recordingStartID }, "foreign")).status).toBe(409);
      expect((await raw.recording("cancel", raw.seq, { startID: first.recordingStartID })).status).toBe(200);
      expect((await starting).status).toBe(409);
      expect((await raw.recording("cancel", raw.seq, { startID: first.recordingStartID })).status).toBe(409);

      const another = raw.recording("start");
      const second = await waitForRecordState((state) => state.recordingMode === "waiting");
      expect(second.recordingStartID).not.toBe(first.recordingStartID);
      await raw.owner("replacement-viewer");
      raw.push(rawIdr, rawP1);
      expect((await another).status).toBe(409);
      expect((await (await request("/state")).json() as RawState).recordingMode).toBeUndefined();
      expect(raw.newOutputs()).toEqual([]);
      expect(countCommands('"screenrecord"')).toBe(1);
      expect(countCommands('"copy"')).toBe(0);
      expect(countCommands('"libx264"')).toBe(0);
    } finally { await raw.close(); }
  });

  test("canceling original mirror recording before transport recheck removes staged output", async () => {
    const raw = await rawMirror();
    const hold = join(dir, "hold-scan");
    const stages = () => readdirSync(join(home, "Downloads")).filter((name) => name.startsWith(".android-mirror-"));
    try {
      const starting = raw.recording("start");
      const waiting = await waitForRecordState((state) => state.recordingMode === "waiting");
      writeFileSync(hold, "");
      const prior = countCommands('"devices","-l"');
      raw.push(rawIdr, rawP1);
      await waitForCommand('"devices","-l"', prior);
      expect(stages()).toHaveLength(1);
      await waitForCommand('"copy"', 0);
      expect((await raw.recording("cancel", raw.seq, { startID: waiting.recordingStartID })).status).toBe(200);
      unlinkSync(hold);
      expect((await starting).status).toBe(409);
      for (let i = 0; i < 100 && stages().length; i++) await Bun.sleep(10);
      expect(stages()).toEqual([]);
      expect(raw.newOutputs()).toEqual([]);
      expect(countCommands('"copy"')).toBe(1);
      expect(countCommands('"libx264"')).toBe(0);
    } finally {
      rmSync(hold, { force: true });
      await raw.close();
    }
  });

  test("original mirror recording saves just the old capture epoch on rotation", async () => {
    const markers = ["rotation", "physical-lock", "snapshots", "rotated-frame"].map((name) => join(dir, name));
    for (const path of markers.slice(0, 2)) writeFileSync(path, "");
    const raw = await rawMirror();
    try {
      writeFileSync(markers[2], "");
      await waitForRecordState((state) => !!state.rotation);
      const starting = raw.recording("start");
      await waitForRecordState((state) => state.recordingMode === "waiting");
      raw.push(rawIdr, rawP1);
      expect((await starting).status).toBe(200);
      expect((await request("/navigation", "POST", { serial: "one", action: "rotate-right" },
        { "x-surface-frame-seq": String(raw.seq), "x-surface-viewer": "raw-viewer" })).status).toBe(200);
      const saved = await waitForRecordState((state) => !!state.message?.startsWith("Recording saved: "));
      expect(saved.recording).toBe(false);
      expect(readFileSync(saved.message!.slice("Recording saved: ".length))).toEqual(Buffer.concat([rawConfig, rawIdr]));
      for (let i = 0; i < 100 && countCommands('"screenrecord"') < 2; i++) await Bun.sleep(10);
      expect(countCommands('"screenrecord"')).toBe(2); // Mirror restart only.
      expect(countCommands('"copy"')).toBe(1); // Recording never rolls over.
      expect(raw.newOutputs()).toHaveLength(1);
    } finally {
      for (const path of markers) rmSync(path, { force: true });
      await raw.close();
    }
  });

  test("original mirror recording discards output when active source parsing becomes unsupported", async () => {
    const raw = await rawMirror();
    try {
      const starting = raw.recording("start");
      await waitForRecordState((state) => state.recordingMode === "waiting");
      raw.push(rawIdr, rawP1);
      expect((await starting).status).toBe(200);
      raw.push(Buffer.from("000000017f80", "hex")); // Unsupported NAL type.
      const failed = await waitForRecordState((state) => state.message === "Could not save the original Android video.");
      expect(failed.recording).toBe(false);
      expect(failed.recordingMode).toBeUndefined();
      expect(raw.newOutputs()).toEqual([]);
      expect(countCommands('"screenrecord"')).toBe(1);
      expect(countCommands('"libx264"')).toBe(0);
    } finally { await raw.close(); }
  });

  test("waiting original mirror recording falls back to current frames after the keyframe deadline", async () => {
    const raw = await rawMirror();
    const snapshots = join(dir, "snapshots");
    const convertPng = join(dir, "devices-observe-recording");
    try {
      const starting = raw.recording("start");
      await waitForRecordState((state) => state.recordingMode === "waiting");
      raw.burst();
      const fresh = await frame(raw.seq);
      expect(fresh).toBeGreaterThan(raw.seq + 128);
      // Keep the preview usable while the original stream waits for a keyframe.
      writeFileSync(snapshots, "");
      writeFileSync(convertPng, "");
      expect((await starting).status).toBe(200);
      expect((await (await request("/state")).json() as RawState).recordingMode).toBe("frames");
      const stopped = await raw.recording("stop", await frame(fresh, "image/png"));
      expect(stopped.status).toBe(200);
      expect(readFileSync((await stopped.json() as { path: string }).path, "utf8")).toBe("fake-mp4");
      expect(countCommands('"screenrecord"')).toBe(1);
      expect(countCommands('"copy"')).toBe(0);
      expect(countCommands('"libx264"')).toBe(1);
    } finally {
      rmSync(snapshots, { force: true });
      rmSync(convertPng, { force: true });
      await raw.close();
    }
  }, 18_000);

  test("gesture mode validates the dock context and drops or cancels input only when changed", async () => {
    await resetNewTestState();
    try {
      expect((await selectOwner()).status).toBe(200);
      const seq = await frame();
      const grant = await access();
      const viewer = "gesture-viewer";
      const headers = { "x-surface-frame-seq": String(seq), "x-surface-viewer": viewer };
      const set = (value: unknown, h: Record<string, string> = headers) => request("/mirror/gesture-mode", "POST", value, h);
      const input = async (...events: unknown[]) => expect((await request("/surface/input", "POST", { events }, headers)).status).toBe(200);
      const live = { serial: "one", mode: "live" };
      const buffered = { ...live, mode: "buffered" };
      expect((await fetch(base + "/mirror/gesture-mode", { method: "POST" })).status).toBe(401);
      expect(await (await request("/state")).json()).toMatchObject({ gestureMode: "buffered" });
      for (const invalid of [{ ...live, extra: true }, { serial: "one" }, { ...live, mode: "auto" }]) {
        expect((await set(invalid)).status).toBe(400);
      }
      expect((await set(live, {})).status).toBe(400);
      expect((await set({ ...live, serial: "two" })).status).toBe(409);
      expect((await set(live, { ...headers, "x-surface-frame-seq": String(seq + 1000) })).status).toBe(409);

      const commands = () => commandLog().split("\n").filter((line) => line.startsWith('["-t","7","shell","input"')).map((line) => JSON.parse(line));
      const down = pointer("down", 25, 50);
      const move = pointer("move", 40, 80);
      const up = pointer("up", 50, 100);
      await input(down, move);
      const foreign = { ...headers, "x-surface-viewer": "foreign" };
      expect((await set(live, foreign)).status).toBe(409);
      expect((await set(buffered, foreign)).status).toBe(200);
      expect(commands()).toEqual([]);
      await input(up);
      const [swipe] = commands();
      expect(commands()).toHaveLength(1);
      expect(swipe.slice(0, -1)).toEqual(["-t", "7", "shell", "input", "swipe", "180", "320", "360", "640"]);

      await request("/surface/control", "POST", { controller: "user", viewer });
      expect((await set(live, foreign)).status).toBe(409);
      await input(down);
      const enabled = await set(live);
      expect(enabled.status).toBe(200);
      expect(await enabled.json()).toMatchObject({ gestureMode: "live", selectedSerial: "one", status: "live" });
      await input(up);
      expect(commands()).toEqual([swipe]);
      await input(down);
      expect((await set(live)).status).toBe(200);
      await input(move);
      expect((await set(buffered)).status).toBe(200);
      await input(up); // The dispatcher must finish CANCEL before accepting another pointer batch.
      const motion = (...args: string[]) => ["-t", "7", "shell", "input", "motionevent", ...args];
      expect(commands()).toEqual([swipe, ["-t", "7", "shell", "input"], motion("DOWN", "180", "320"),
        motion("MOVE", "288", "512"), motion("CANCEL", "288", "512")]);
      await request("/surface/control", "POST", { controller: "none" });
      expect(await access()).toEqual(grant);
    } finally { await resetNewTestState(); }
  });
  test("legacy pointer fallback probes once per mirror and buffers gestures", async () => {
    writeFileSync(join(dir, "devices"), "one\ntwo\n");
    writeFileSync(join(dir, "legacy-input"), "");
    writeFileSync(join(dir, "probe-nonzero"), "");
    writeFileSync(join(dir, "no-transport"), "");
    try {
      expect((await request("/select", "POST", { serial: "one", transportID: null })).status).toBe(200);
      const first = await frame();
      const headers = { "x-surface-frame-seq": String(first), "x-surface-viewer": "legacy" };
      await enableLiveGestures("one", headers);
      const send = (events: unknown[]) => request("/surface/input", "POST", { events }, headers);
      const probe = '["-s","one","shell","input"]';
      const before = countCommands(probe);
      const motionBefore = countCommands('"motionevent"');
      const swipeBefore = countCommands('["-s","one","shell","input","swipe"');
      expect((await send([pointer("down", 10, 10), pointer("move", 20, 20)])).status).toBe(200);
      expect(countCommands(probe)).toBe(before + 1);
      expect(countCommands('["-s","one","shell","input","swipe"')).toBe(swipeBefore);
      expect((await send([pointer("up", 30, 30)])).status).toBe(200);
      expect(commandLog()).toMatch(/\["-s","one","shell","input","swipe","72","64","216","192","\d+"\]/);
      expect((await send([pointer("down", 50, 100), pointer("up", 50, 100)])).status).toBe(200);
      expect(commandLog()).toContain('["-s","one","shell","input","tap","360","640"]');
      const inputs = countCommands('["-s","one","shell","input",');
      expect((await send([pointer("down", 10, 10), { ...pointer("move", 10, 10), buttons: 0 }])).status).toBe(200);
      expect(countCommands('["-s","one","shell","input",')).toBe(inputs);
      expect(countCommands(probe)).toBe(before + 1);
      expect(countCommands('"motionevent"')).toBe(motionBefore);
      expect((await request("/select", "POST", { serial: "two", transportID: null })).status).toBe(200);
      const second = await frame(first);
      const secondHeaders = { ...headers, "x-surface-frame-seq": String(second) };
      await enableLiveGestures("two", secondHeaders);
      const secondProbe = '["-s","two","shell","input"]';
      const secondBefore = countCommands(secondProbe);
      expect((await request("/surface/input", "POST", { events: [pointer("down", 1, 1), pointer("up", 1, 1)] }, secondHeaders)).status).toBe(200);
      expect(countCommands(secondProbe)).toBe(secondBefore + 1);
    } finally {
      await request("/stop", "POST");
      unlinkSync(join(dir, "legacy-input"));
      unlinkSync(join(dir, "probe-nonzero"));
      unlinkSync(join(dir, "no-transport"));
    }
  });
  test("pointer probe rejects transport errors without caching them", async () => {
    writeFileSync(join(dir, "devices"), "one\ntwo\n");
    writeFileSync(join(dir, "probe-fail"), "");
    writeFileSync(join(dir, "legacy-input"), "");
    try {
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      const seq = await frame();
      const headers = { "x-surface-frame-seq": String(seq), "x-surface-viewer": "viewer" };
      await enableLiveGestures("one", headers);
      const send = () => request("/surface/input", "POST", { events: [pointer("down", 10, 10)] }, headers);
      const probe = '["-t","7","shell","input"]';
      const before = countCommands(probe);
      expect((await send()).status).toBe(500);
      unlinkSync(join(dir, "probe-fail"));
      expect((await send()).status).toBe(200);
      expect(countCommands(probe)).toBe(before + 2);
    } finally {
      await request("/stop", "POST");
      if (existsSync(join(dir, "probe-fail"))) unlinkSync(join(dir, "probe-fail"));
      unlinkSync(join(dir, "legacy-input"));
    }
  });
  test("auth, authorized targets, frames, gestures, switch and unplug", async () => {
    const logStart = readFileSync(join(dir, "log")).length;
    expect((await fetch(base + "/health")).status).toBe(401);
    const state = await (await request("/state")).json() as any;
    expect(state.devices.map((d: any) => d.serial)).toEqual(["one", "two"]);
    expect((await request("/select", "POST", { serial: "unauthorized", transportID: null })).status).toBe(400);
    expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
    const first = await frame();
    expect((await request(`/surface/frame?after=${first}&wait=10`)).status).toBe(204);
    expect((await request("/surface/input", "POST", { events: "invalid" })).status).toBe(400);
    const headers = { "x-surface-frame-seq": String(first), "x-surface-viewer": "viewer" };
    await enableLiveGestures("one", headers);
    const log = () => readFileSync(join(dir, "log")).subarray(logStart).toString("utf8");
    await request("/surface/input", "POST", { events: [{ ...pointer("move", 10, 10), buttons: 0 }] }, headers);
    expect(log()).not.toContain('"motionevent"');
    expect((await request("/surface/input", "POST", { events: [pointer("down", 50, 100)] }, headers)).status).toBe(200);
    expect(log()).toContain('["-t","7","shell","input","motionevent","DOWN","360","640"]');
    expect((await request("/surface/input", "POST", { events: [wheel(50, 100, 100)] }, headers)).status).toBe(200);
    expect(log()).not.toContain('"getprop"');
    expect(log()).not.toContain('"scroll"');
    expect((await request("/surface/input", "POST", { events: [pointer("move", 60, 120)] }, headers)).status).toBe(200);
    expect(log()).toContain('["-t","7","shell","input","motionevent","MOVE","432","768"]');
    expect(log()).not.toContain('"UP"');
    expect((await request("/surface/input", "POST", { events: [pointer("up", 60, 120)] }, headers)).status).toBe(200);
    expect(log()).toContain('["-t","7","shell","input","motionevent","UP","432","768"]');
    expect((await request("/surface/input", "POST", { events: [wheel(30, 40, 50), wheel(50, 100, 150)] }, headers)).status).toBe(200);
    expect(log()).toContain('["-t","7","shell","input","mouse","scroll","360","640","--axis","VSCROLL,-2"]');
    await request("/surface/input", "POST", { events: [wheel(25, 50, -1000)] }, headers);
    expect(log()).toContain('["-t","7","shell","input","mouse","scroll","180","320","--axis","VSCROLL,3"]');
    expect(log().split('"getprop"').length - 1).toBe(1);
    for (const [action, key] of [["back", "KEYCODE_BACK"], ["home", "KEYCODE_HOME"], ["recents", "KEYCODE_APP_SWITCH"],
      ["volume-down", "KEYCODE_VOLUME_DOWN"], ["volume-up", "KEYCODE_VOLUME_UP"]]) {
      expect((await request("/navigation", "POST", { action, serial: "one" }, headers)).status).toBe(200);
      expect(log()).toContain(`["-t","7","shell","input","keyevent","${key}"]`);
    }
    expect((await request("/navigation", "POST", { action: "power", serial: "one" }, headers)).status).toBe(400);
    expect((await request("/navigation", "POST", { action: "home", serial: "two" }, headers)).status).toBe(409);
    await request("/surface/control", "POST", { controller: "user", viewer: "other" });
    expect((await request("/navigation", "POST", { action: "home", serial: "one" }, headers)).status).toBe(409);
    expect((await request("/navigation", "POST", { action: "volume-up", serial: "one" }, headers)).status).toBe(409);
    expect((await request("/surface/input", "POST", { events: [wheel(50, 100, 100)] }, headers)).status).toBe(409);
    expect((await (await request("/state")).json() as any).message).toBeNull();
    await request("/surface/control", "POST", { controller: "none" });
    await request("/surface/input", "POST", { events: [pointer("down", 10, 10)] }, headers);
    const switched = await request("/select", "POST", { serial: "two", transportID: "8" });
    expect(switched.status).toBe(200);
    expect(await switched.json()).toMatchObject({ gestureMode: "buffered" });
    const second = await frame(first);
    for (let i = 0; i < 100 && !log().includes('"CANCEL"'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log()).toContain('["-t","7","shell","input","motionevent","CANCEL","72","64"]');
    expect(second).toBeGreaterThan(first);
    expect((await request("/surface/input", "POST", { events: [pointer("down", 1, 1), pointer("up", 1, 1)] }, headers)).status).toBe(409);
    expect((await request("/surface/input", "POST", { events: [wheel(50, 100, 100)] }, headers)).status).toBe(409);
    const secondHeaders = { ...headers, "x-surface-frame-seq": String(second) };
    await enableLiveGestures("two", secondHeaders);
    await request("/surface/input", "POST", { events: [wheel(50, 100, 100)] }, secondHeaders);
    await request("/surface/input", "POST", { events: [wheel(50, 100, -100)] }, secondHeaders);
    expect(log()).toContain('["-t","8","shell","getprop","ro.build.version.sdk"]');
    expect(log().split('"getprop"').length - 1).toBe(2);
    expect(log()).not.toContain('["-t","8","shell","input","mouse","scroll"');
    await request("/surface/input", "POST", { events: [pointer("down", 10, 10)] }, secondHeaders);
    await request("/surface/control", "POST", { controller: "none" });
    await request("/surface/input", "POST", { events: [pointer("up", 50, 100)] }, secondHeaders);
    for (let i = 0; i < 100 && !log().includes('["-t","8","shell","input","motionevent","CANCEL"'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log()).toContain('["-t","8","shell","input","motionevent","CANCEL","72","64"]');
    expect(log()).not.toContain('["-t","8","shell","input","motionevent","UP"');
    await request("/surface/input", "POST", { events: [pointer("down", 10, 10), pointer("up", 50, 100)] }, secondHeaders);
    expect(log()).toContain('["-t","8","shell","input","motionevent","UP","360","640"]');
    await request("/surface/input", "POST", { events: [pointer("down", 20, 20)] }, secondHeaders);
    await request("/surface/input", "POST", { events: [{ ...pointer("up", 20, 20), button: -1 }] }, secondHeaders);
    for (let i = 0; i < 100 && !log().includes('"CANCEL","144","128"'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log()).toContain('["-t","8","shell","input","motionevent","CANCEL","144","128"]');
    await request("/surface/input", "POST", { events: [pointer("down", 30, 30)] }, secondHeaders);
    await request("/surface/input", "POST", { events: [{ ...pointer("move", 30, 30), buttons: 0 }] }, secondHeaders);
    for (let i = 0; i < 100 && !log().includes('"CANCEL","216","192"'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log()).toContain('["-t","8","shell","input","motionevent","CANCEL","216","192"]');
    writeFileSync(join(dir, "devices"), "one\n");
    const disconnected = await (await request("/state")).json() as any;
    expect(disconnected.status).toBe("error");
    expect(disconnected.selectedSerial).toBeNull();
    expect((await request("/surface/input", "POST", { events: [pointer("down", 1, 1)] }, secondHeaders)).status).toBe(409);
    expect(await (await request("/stop", "POST")).json()).toMatchObject({ status: "idle", source: null });
  });
  test("stop wakes waiting surface poll with blank frame but cannot authorize input", async () => {
    writeFileSync(join(dir, "devices"), "one\ntwo\n");
    expect((await selectOwner()).status).toBe(200);
    const visible = await frame();
    const waiting = request(`/surface/frame?after=${visible}&wait=2000`);
    await Bun.sleep(30);
    expect((await request("/stop", "POST")).status).toBe(200);
    const blank = await expectClear(await waiting, visible);
    const commands = countCommands('"input"');
    for (const seq of [visible, blank]) {
      expect((await request("/surface/input", "POST", { events: [pointer("down", 0, 0)] },
        { "x-surface-frame-seq": String(seq) })).status).toBe(409);
    }
    expect(countCommands('"input"')).toBe(commands);
    expect((await access()).enabled).toBe(false);
    expect((await request("/stop", "POST")).status).toBe(200);
    expect((await request(`/surface/frame?after=${blank}`)).status).toBe(204);
    expect((await selectOwner()).status).toBe(200);
    expect(await frame(blank)).toBeGreaterThan(blank);
    await request("/stop", "POST");
  });
  test("select ignores obsolete quality and decodes native JPEG without scaling", async () => {
    try {
      const response = await request("/select", "POST", { serial: "one", transportID: "7", quality: "ignored" });
      expect(response.status).toBe(200);
      expect(await response.json()).not.toHaveProperty("quality");
      await frame();
      const state = await (await request("/state")).json();
      expect(state).toMatchObject({ status: "live", source: "video" });
      expect(state).not.toHaveProperty("quality");
      const encoder = commandLog().split("\n").filter((line) => line.startsWith('["ffmpeg",')).at(-1)!;
      expect(JSON.parse(encoder)).toEqual(["ffmpeg", "-loglevel", "error", "-f", "h264", "-i", "pipe:0",
        "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"]);
    } finally { await request("/stop", "POST"); }
  });
  test("stopped encoder keeps screenshot fallback and lost fallback reports error", async () => {
    const [fail, snapshots, hang] = ["fail", "snapshots", "hang"].map((name) => join(dir, name));
    try {
      writeFileSync(fail, "");
      writeFileSync(snapshots, "");
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      const first = await frame(0, "image/png");
      const second = await frame(first, "image/png");
      expect(second).toBeGreaterThan(first);
      writeFileSync(hang, "");
      unlinkSync(fail); // The new decoder starts but remains silent.
      unlinkSync(snapshots);
      let state: any;
      const deadline = performance.now() + 14_000;
      while (performance.now() < deadline) {
        state = await (await request("/state")).json();
        if (state.status === "error") break;
        await Bun.sleep(100);
      }
      expect(state.status).toBe("error");
      expect(state.source).toBeNull();
      expect(state.message).toContain("Screen capture failed");
      await expectClear(await request("/surface/frame?after=0"), second);
    } finally {
      for (const path of [fail, snapshots, hang, `${hang}-ready`]) rmSync(path, { force: true });
      await resetNewTestState();
    }
  }, 16_000);
  test("snapshot fallback publishes native dimensions without PNG conversion", async () => {
    const paths = ["fail", "snapshots", "matching-snapshot"].map((name) => join(dir, name));
    for (const path of paths) writeFileSync(path, "");
    const snapshot = Buffer.from(png);
    snapshot.writeUInt32BE(100, 16);
    snapshot.writeUInt32BE(200, 20);
    try {
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      await frame(0, "image/png", snapshot);
      const encoders = countCommands('"png_pipe"');
      await frame(0, "image/png", snapshot);
      await Bun.sleep(1200);
      expect(countCommands('"png_pipe"')).toBe(encoders);
      expect(await (await request("/state")).json()).toMatchObject({ status: "live", source: "snapshots" });
    } finally {
      await request("/stop", "POST");
      for (const path of paths) rmSync(path, { force: true });
    }
  });
  test("held snapshot cannot replace newer video or publish after stop", async () => {
    const paths = ["hang", "snapshots", "matching-snapshot", "hold-snapshot", "jpeg-now"]
      .map((name) => join(dir, name));
    for (const path of paths.slice(0, 4)) writeFileSync(path, "");
    try {
      let count = countCommands('"screencap"');
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      await waitForCommand('"screencap"', count);
      writeFileSync(join(dir, "jpeg-now"), "");
      const video = await frame(0, "image/jpeg");
      unlinkSync(join(dir, "hold-snapshot"));
      await Bun.sleep(150);
      expect((await request(`/surface/frame?after=${video}&wait=10`)).status).toBe(204);
      unlinkSync(join(dir, "jpeg-now"));
      writeFileSync(join(dir, "hold-snapshot"), "");
      count = countCommands('"screencap"');
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      await waitForCommand('"screencap"', count);
      await request("/stop", "POST");
      unlinkSync(join(dir, "hold-snapshot"));
      await Bun.sleep(150);
      const cleared = await expectClear(await request(`/surface/frame?after=${video}`), video);
      expect((await request(`/surface/frame?after=${cleared}`)).status).toBe(204);
    } finally {
      await request("/stop", "POST");
      for (const path of paths) rmSync(path, { force: true });
    }
  });
  test("first held PNG rechecks transport identity without granting access", async () => {
    await resetNewTestState();
    const [hang, snapshots, matching, hold, reuse] =
      ["hang", "snapshots", "matching-snapshot", "hold-snapshot", "devices-reuse"].map((name) => join(dir, name));
    try {
      for (const path of [hang, snapshots, matching, hold]) writeFileSync(path, "");
      const blank = await expectClear(await request("/surface/frame"));
      const count = countCommands('"screencap"');
      expect((await request("/select", "POST", { serial: "one", transportID: "7", sessionID: session })).status).toBe(200);
      await waitForCommand('"screencap"', count);
      writeFileSync(reuse, "");
      unlinkSync(hold);
      await waitForCommand('"inventory-reuse"', 0);
      expect((await request(`/surface/frame?after=${blank}&wait=100`)).status).toBe(204);
      expect((await access()).enabled).toBe(false);
      expect(existsSync(descriptor(session))).toBe(false);
    } finally {
      await request("/stop", "POST");
      for (const path of [hang, snapshots, matching, hold, reuse]) rmSync(path, { force: true });
    }
  });
  test("a fallback capture returning a replacement PNG clears the live frame and revokes access", async () => {
    await resetNewTestState();
    const [snapshots, hold, reuse, fail, observe] =
      ["snapshots", "hold-snapshot", "devices-reuse", "fail", "devices-observe-recording"].map((name) => join(dir, name));
    const downloads = join(home, "Downloads");
    const initial = new Set(readdirSync(downloads));
    try {
      for (const path of [snapshots, fail, observe]) writeFileSync(path, "");
      expect((await selectOwner()).status).toBe(200);
      const live = await frame(0, "image/png");
      await waitForCommand('"user-rotation"', 0);
      expect((await access()).enabled).toBe(true);
      const recording = await request("/mirror/recording", "POST", { serial: "one", action: "start" },
        { "x-surface-viewer": "recorder", "x-surface-frame-seq": String(live) });
      expect(recording.status).toBe(200);
      const held = countCommands('"snapshot-held"');
      writeFileSync(hold, "");
      await waitForCommand('"snapshot-held"', held);
      const latest = await request("/surface/frame");
      const last = Number(latest.headers.get("x-surface-seq"));
      await latest.arrayBuffer();
      writeFileSync(reuse, "");
      unlinkSync(hold);
      await waitForCommand('"replacement-png"', 0);
      const cleared = await expectClear(await request(`/surface/frame?after=${last}&wait=2000`), last);
      expect((await request(`/surface/frame?after=${cleared}&wait=50`)).status).toBe(204);
      expect((await access()).enabled).toBe(false);
      expect(existsSync(descriptor(session))).toBe(false);
      await waitForCommand('"recording-observed"', 0);
      expect(commandLog()).toContain('["recording-observed",false]');
      const saved = () => readdirSync(downloads).some((file) => file.endsWith(".mp4") && !initial.has(file));
      for (let i = 0; i < 100 && !saved(); i++) await Bun.sleep(10);
      expect(saved()).toBe(true);
    } finally {
      await request("/stop", "POST");
      for (const path of [snapshots, hold, reuse, fail, observe]) rmSync(path, { force: true });
      for (const file of readdirSync(downloads)) if (!initial.has(file)) rmSync(join(downloads, file), { force: true });
    }
  });
  test("snapshots hand off to JPEG without overwriting it, then resume after video exits", async () => {
    rmSync(join(dir, "fail"), { force: true });
    writeFileSync(join(dir, "hang"), "");
    writeFileSync(join(dir, "snapshots"), "");
    writeFileSync(join(dir, "matching-snapshot"), "");
    const snapshot = Buffer.from(png);
    snapshot.writeUInt32BE(100, 16);
    snapshot.writeUInt32BE(200, 20);
    expect((await request("/select", "POST", { serial: "one", transportID: "7", sessionID: session })).status).toBe(200);
    const first = await frame(0, "image/png", snapshot);
    expect(await (await request("/state")).json()).toMatchObject({ source: "snapshots", gestureMode: "buffered" });
    await enableLiveGestures("one", { "x-surface-frame-seq": String(first), "x-surface-viewer": "handoff-viewer" });
    const { target } = await access();
    expect((await access()).enabled).toBe(true);
    const headers = agentHeaders();
    const agent = await request("/agent/screenshot", "GET", undefined, headers);
    expect(agent.status).toBe(200);
    expect(agent.headers.get("x-android-width")).toBe("100");
    expect(agent.headers.get("x-android-height")).toBe("200");
    expect(Buffer.from(await agent.arrayBuffer())).toEqual(snapshot);
    const second = await frame(first, "image/png", snapshot);
    expect(second).toBeGreaterThan(first);
    writeFileSync(join(dir, "slow-snapshot"), "");
    const count = () => readFileSync(join(dir, "log"), "utf8").split("\n").filter((line) => line.includes('"screencap"')).length;
    const previous = count();
    for (let i = 0; i < 100 && count() === previous; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(count()).toBeGreaterThan(previous);
    writeFileSync(join(dir, "jpeg-now"), "");
    const video = await frame(second, "image/jpeg");
    expect(await (await request("/state")).json()).toMatchObject({ source: "video", gestureMode: "live" });
    expect(await access()).toEqual({ enabled: true, target, serial: "one" });
    expect(agentHeaders()).toEqual(headers);
    const input = (seq: number, x: number, y: number) => request("/surface/input", "POST",
      { events: [pointer("down", x, y), pointer("up", x, y)] }, { "x-surface-frame-seq": String(seq) });
    const centerUp = '["-t","7","shell","input","motionevent","UP","360","640"]';
    const beforeCenter = countCommands(centerUp);
    expect((await input(first, 50, 100)).status).toBe(200);
    expect((await input(video, 50, 100)).status).toBe(200);
    expect(commandLog()).toContain('["-t","7","shell","input","motionevent","UP","360","640"]');
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect((await request(`/surface/frame?after=${video}&wait=10`)).status).toBe(204);
    writeFileSync(join(dir, "video-exit"), "");
    unlinkSync(join(dir, "slow-snapshot"));
    const resumed = await frame(video, "image/png", snapshot);
    expect(resumed).toBeGreaterThan(video);
    expect(await (await request("/state")).json()).toMatchObject({ status: "live", source: "snapshots", gestureMode: "live" });
    expect(await access()).toEqual({ enabled: true, target, serial: "one" });
    expect(agentHeaders()).toEqual(headers);
    expect((await request("/agent/back", "POST", { target }, headers)).status).toBe(200);
    expect((await input(resumed, 50, 100)).status).toBe(200);
    expect(countCommands(centerUp)).toBe(beforeCenter + 3);
    await request("/stop", "POST");
    for (const name of ["hang", "snapshots", "matching-snapshot", "jpeg-now", "video-exit"]) unlinkSync(join(dir, name));
  });

  function videoFixture() {
    const prefix = join(dir, "devices-video");
    const markers = ["", "-adb-pid", "-decoder-pid", "-rotation-png"].map((name) => prefix + name);
    const set = (name: string, recovery = true) => {
      const path = recovery ? `${prefix}${name ? `-${name}` : ""}` : join(dir, name);
      writeFileSync(path, "");
      markers.push(path);
    };
    return {
      set,
      async reset() {
        await request("/stop", "POST");
        for (const path of [...markers, join(dir, "hold-scan"), join(dir, "devices-reuse"), join(dir, "hang-ready")]) {
          rmSync(path, { force: true });
        }
        await resetNewTestState();
      },
    };
  }

  async function videoFrameAfter(after: number) {
    const deadline = performance.now() + 3_000;
    while (performance.now() < deadline) {
      const response = await liveResponse(after);
      if (response.headers.get("content-type") === "image/jpeg") {
        expect(Buffer.from(await response.arrayBuffer())).toEqual(jpeg);
        return Number(response.headers.get("x-surface-seq"));
      }
      const seq = Number(response.headers.get("x-surface-seq"));
      if (seq > after) after = seq;
      await response.arrayBuffer();
    }
    throw new Error("No recovered JPEG");
  }

  test("video recovery drains EOF, shows PNG and returns to JPEG without a second grant or overlapping children", async () => {
    await resetNewTestState();
    const { set, reset } = videoFixture();
    try {
      set("");
      expect((await selectOwner()).status).toBe(200);
      const first = await frame();
      const grant = await access();
      const headers = agentHeaders();
      set("snapshots", false);
      set("hang", false);
      set("eof");
      await waitForCommand('"video-eof-draining"', 0);
      expect(countCommands('["video-open","next"')).toBe(0);
      set("finish-drain");
      const fallback = await frame(first, "image/png");
      expect(await access()).toEqual(grant);
      await waitForCommand('["video-decoder-input","next"]', 0);
      set("jpeg-now", false);
      expect(await videoFrameAfter(fallback)).toBeGreaterThan(fallback);
      expect(await access()).toEqual(grant);
      expect(agentHeaders()).toEqual(headers);
      const observed = await request("/agent/screenshot", "GET", undefined, headers);
      expect(observed.status).toBe(200);
      await observed.arrayBuffer();
      expect((await request("/agent/back", "POST", { target: grant.target }, headers)).status).toBe(200);
      expect(countCommands('["video-open","next","7"]')).toBe(1);
      expect(countCommands('"video-child-overlap"')).toBe(0);
    } finally { await reset(); }
  });

  test("video recovery reopens after FFmpeg is installed while PNG fallback stays usable", async () => {
    await resetNewTestState();
    const { set, reset } = videoFixture();
    const ffmpeg = join(dir, "ffmpeg"), saved = ffmpeg + "-saved";
    renameSync(ffmpeg, saved);
    try {
      set("snapshots", false);
      expect((await selectOwner()).status).toBe(200);
      const fallback = await frame(0, "image/png");
      const grant = await access();
      renameSync(saved, ffmpeg);
      expect(await videoFrameAfter(fallback)).toBeGreaterThan(fallback);
      expect(await access()).toEqual(grant);
    } finally {
      if (existsSync(saved)) renameSync(saved, ffmpeg);
      await reset();
    }
  });

  test("video recovery reopens a silent first decoder before the startup deadline without any snapshots", async () => {
    await resetNewTestState();
    const { set, reset } = videoFixture();
    try {
      set("");
      set("hang", false);
      const started = performance.now();
      expect((await selectOwner()).status).toBe(200);
      await waitForCommand('["video-decoder-input","first"]', 0);
      expect(existsSync(descriptor(session))).toBe(false);
      await waitForCommand('["video-decoder-input","next"]', 0, 11_000);
      expect(countCommands('["video-decoder-input","next"]')).toBe(1);
      set("jpeg-now", false);
      expect(await videoFrameAfter(0)).toBeGreaterThan(0);
      expect(performance.now() - started).toBeLessThan(12_000);
      expect(await access()).toMatchObject({ enabled: true, serial: "one" });
      expect(countCommands('"video-child-overlap"')).toBe(0);
    } finally { await reset(); }
  }, 15_000);

  test("video recovery clears a live JPEG and revokes access when neither source recovers", async () => {
    await resetNewTestState();
    const { set, reset } = videoFixture();
    try {
      set("");
      expect((await selectOwner()).status).toBe(200);
      const first = await frame();
      const grant = await access();
      expect(grant).toMatchObject({ enabled: true, serial: "one" });
      set("hang", false);
      set("eof");
      await waitForCommand('"video-eof-draining"', 0);
      set("finish-drain");
      await waitForCommand('["video-decoder-input","next"]', 0, 2_500);
      expect(await access()).toEqual(grant);
      expect(await frame()).toBe(first);
      const deadline = performance.now() + 13_500;
      let state;
      while (performance.now() < deadline) {
        state = await (await request("/state")).json() as { status: string; source: string | null; message: string };
        if (state.status === "error") break;
        await Bun.sleep(150);
      }
      expect(state).toMatchObject({ status: "error", source: null, message: "Screen capture failed. Check the device connection." });
      await expectClear(await request(`/surface/frame?after=${first}`), first);
      expect(await access()).toMatchObject({ enabled: false, target: null });
      expect(existsSync(descriptor(session))).toBe(false);
    } finally { await reset(); }
  }, 17_000);

  test("video recovery leaves quiet JPEG alone until the verified snapshot image changes", async () => {
    await resetNewTestState();
    const { set, reset } = videoFixture();
    try {
      set("");
      set("snapshots", false);
      expect((await selectOwner()).status).toBe(200);
      const first = await videoFrameAfter(0);
      const fallback = await frame(first, "image/png");
      set("snapshot-metadata", false); // Adds tEXt only.
      const annotated = await liveResponse(fallback);
      expect(annotated.headers.get("content-type")).toBe("image/png");
      await annotated.arrayBuffer();
      await Bun.sleep(8_000); // With fallback this crosses both the watchdog and the first retry delay.
      expect(countCommands('["video-open","next"')).toBe(0);
      set("changed");
      await Bun.sleep(200);
      const latest = await request("/surface/frame");
      const seq = Number(latest.headers.get("x-surface-seq"));
      await latest.arrayBuffer();
      expect(await videoFrameAfter(seq)).toBeGreaterThan(fallback);
      expect(countCommands('["video-open","next","7"]')).toBe(1);
    } finally { await reset(); }
  }, 15_000);

  for (const change of ["replace before opening", "replace during opening", "stop during verification"] as const) {
    test(`video recovery cannot expose frames after ${change}`, async () => {
      await resetNewTestState();
      const { set, reset } = videoFixture();
      try {
        set("");
        expect((await selectOwner()).status).toBe(200);
        const first = await frame();
        expect(existsSync(descriptor(session))).toBe(true);
        set("eof");
        await waitForCommand('"video-eof-draining"', 0);
        if (change === "replace before opening") set("devices-reuse", false);
        if (change === "replace during opening") set("reuse-at-open");
        if (change === "stop during verification") set("hold-at-open");
        set("finish-drain");
        if (change === "stop during verification") {
          await waitForCommand('"video-open-check-held"', 0, 2_500);
          await request("/stop", "POST");
          rmSync(join(dir, "hold-scan"), { force: true });
        }
        await expectClear(await request(`/surface/frame?after=${first}&wait=2000`), first);
        expect(countCommands('["video-open","next","7"]')).toBe(change === "replace before opening" ? 0 : 1);
        expect(countCommands('["video-decoder-input","next"]')).toBe(0);
        expect(existsSync(descriptor(session))).toBe(false);
      } finally { await reset(); }
    }, 5_000);
  }

  test("video recovery rechecks rotation resume before and after opening even when the old pair already closed", async () => {
    await resetNewTestState();
    const { set, reset } = videoFixture();
    try {
      set("");
      set("rotate");
      set("rotation", false);
      set("physical-lock", false);
      set("reuse-at-open");
      expect((await selectOwner()).status).toBe(200);
      const first = await frame();
      const deadline = performance.now() + 1_500;
      let rotationReady = false;
      while (performance.now() < deadline) {
        if ((await (await request("/state")).json() as { rotation?: boolean }).rotation) {
          rotationReady = true;
          break;
        }
        await Bun.sleep(10);
      }
      expect(rotationReady).toBe(true);
      expect(existsSync(descriptor(session))).toBe(true);
      set("snapshots", false);
      const rotated = await request("/navigation", "POST", { serial: "one", action: "rotate-right" });
      expect(rotated.status).toBe(200);
      await waitForCommand('"inventory-reuse"', 0);
      const clearedBy = performance.now() + 1_000;
      while (existsSync(descriptor(session)) && performance.now() < clearedBy) await Bun.sleep(10);
      expect(existsSync(descriptor(session))).toBe(false);
      await expectClear(await request(`/surface/frame?after=${first}&wait=1000`), first);
      const entries = commandLog().split("\n");
      const gone = entries.indexOf('["video-rotation-pair-gone"]');
      const png = entries.indexOf('["video-rotation-png"]');
      const resumed = entries.lastIndexOf('["-t","7","exec-out","screenrecord","--output-format=h264","-"]');
      expect(gone).toBeGreaterThan(-1);
      expect(png).toBeGreaterThan(gone);
      expect(resumed).toBeGreaterThan(png);
      expect(entries.slice(png, resumed).filter((line) => line === '["devices","-l"]')).toHaveLength(2);
      expect(countCommands('["video-decoder-input","next"]')).toBe(0);
      expect(countCommands('"video-child-overlap"')).toBe(0);
    } finally {
      rmSync(join(dir, "rotated-frame"), { force: true });
      await reset();
    }
  }, 5_000);
  test("startup without a first frame times out", async () => {
    writeFileSync(join(dir, "hang"), "");
    expect((await selectOwner()).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 11_500));
    writeFileSync(join(dir, "slow-scan"), "");
    const response = await request("/state");
    expect(response.status).toBe(200);
    const state = await response.json() as any;
    expect(state.status).toBe("error");
    expect(state.message).toContain("first frame");
    expect(await access()).toEqual({ enabled: false, target: null, serial: null });
    expect(existsSync(descriptor(session))).toBe(false);
    unlinkSync(join(dir, "slow-scan"));
    unlinkSync(join(dir, "hang"));
  }, 16000);
  test("only the chat that starts a mirror gains access on the first frame", async () => {
    expect(await access()).toEqual({ enabled: false, target: null, serial: null });
    const hang = join(dir, "hang");
    const jpegNow = join(dir, "jpeg-now");
    writeFileSync(hang, "");
    try {
      expect((await selectOwner()).status).toBe(200);
      expect(await access()).toEqual({ enabled: false, target: null, serial: null });
      expect(existsSync(descriptor(session))).toBe(false);
      expect((await request("/stop", "POST")).status).toBe(200);
      expect(existsSync(descriptor(session))).toBe(false);
      expect((await selectOwner()).status).toBe(200);
      writeFileSync(jpegNow, "");
      await frame();
    } finally {
      for (const path of [hang, jpegNow]) rmSync(path, { force: true });
    }
    const { target } = await access();
    expect(await access()).toEqual({ enabled: true, target, serial: "one" });
    expect(statSync(descriptorDir()).mode & 0o777).toBe(0o700);
    expect(statSync(descriptor(session)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(descriptor(session), "utf8")).port).toBe(Number(new URL(base).port));
    const headers = agentHeaders();
    expect(headers.authorization).toMatch(/^Bearer [0-9a-f]{64}$/);
    expect((await request("/agent/back", "POST", { target }, headers)).status).toBe(409);
    expect(await access(other)).toEqual({ enabled: false, target, serial: "one" });
    expect((await request("/agent-access", "POST", { sessionID: other, target, enabled: true })).status).toBe(404);
    expect((await request("/agent-access", "POST", { sessionID: session, target, enabled: false })).status).toBe(404);
    expect(existsSync(descriptor(other))).toBe(false);
    const wrongChat = { ...headers, "x-android-session": other };
    expect((await request("/agent/layout", "GET", undefined, wrongChat)).status).toBe(401);
    expect((await request("/agent/back", "POST", { target }, wrongChat)).status).toBe(401);
    for (const sessionID of ["", "other", "ses../", "sesValid\n", 1, false, [], {}]) {
      expect((await request("/select", "POST", { serial: "one", transportID: "7", sessionID })).status).toBe(400);
      expect(await access()).toEqual({ enabled: true, target, serial: "one" });
    }
    for (const [path, method] of [["/agent-access", "GET"], ["/state", "GET"], ["/surface/control", "POST"],
      ["/agent/layout", "POST"], ["/agent/back", "GET"], ["/agent/shell", "POST"]]) {
      expect((await request(path, method, undefined, headers)).status).toBe(401);
    }
    writeFileSync(join(dir, "slow-layout"), "");
    writeFileSync(join(dir, "snapshots"), "");
    const previous = countCommands('"layout"');
    const reading = request("/agent/layout", "GET", undefined, headers);
    await waitForCommand('"layout"', previous);
    expect((await selectOwner(other)).status).toBe(200);
    expect(existsSync(descriptor(session))).toBe(false);
    expect((await request("/agent/layout", "GET", undefined, headers)).status).toBe(401);
    expect((await reading).status).toBe(409);
    unlinkSync(join(dir, "slow-layout"));
    unlinkSync(join(dir, "snapshots"));
    expect((await liveResponse()).status).toBe(200);
    const restarted = await access(other);
    expect(restarted.target).not.toBe(target);
    expect(restarted.enabled).toBe(true);
    expect(await access()).toEqual({ ...restarted, enabled: false });
    const otherHeaders = agentHeaders(other);
    expect(otherHeaders.authorization).not.toBe(headers.authorization);
    for (const manual of [{ serial: "one", transportID: "7", sessionID: null }, { serial: "one", transportID: "7" }]) {
      expect((await request("/select", "POST", manual)).status).toBe(200);
      await frame();
      expect((await access()).enabled).toBe(false);
      expect((await access(other)).enabled).toBe(false);
      expect(existsSync(descriptor(other))).toBe(false);
    }
    expect((await request("/agent/layout", "GET", undefined, otherHeaders)).status).toBe(401);
    expect((await selectOwner()).status).toBe(200);
    await frame();
    expect((await access()).enabled).toBe(true);
    writeFileSync(join(dir, "devices"), "");
    expect((await (await request("/state")).json() as any).status).toBe("error");
    expect(existsSync(descriptor(session))).toBe(false);
    expect(await access()).toEqual({ enabled: false, target: null, serial: null });
    writeFileSync(join(dir, "devices"), "one\n");
  });
  test("descriptor publication failure leaves the mirror live and only its owner sees the error", async () => {
    mkdirSync(descriptorDir(), { mode: 0o700, recursive: true });
    const foreign = JSON.stringify({ port: 1, token: "a".repeat(64) });
    const error = { message: "Could not publish agent access for this chat." };
    try {
      for (const collision of [
        () => writeFileSync(descriptor(session), foreign, { mode: 0o600 }),
        () => symlinkSync(join(dir, "devices"), descriptor(session)),
      ]) {
        collision();
        const original = readFileSync(descriptor(session), "utf8");
        expect((await selectOwner()).status).toBe(200);
        await frame();
        const { target } = await access();
        expect(await access()).toEqual({ enabled: false, target, serial: "one", ...error });
        expect(await access(other)).toEqual({ enabled: false, target, serial: "one" });
        expect((await request("/agent/layout", "GET", undefined, {
          authorization: `Bearer ${"a".repeat(64)}`, "x-android-session": session,
        })).status).toBe(401);
        expect(readFileSync(descriptor(session), "utf8")).toBe(original);
        unlinkSync(descriptor(session));
      }
      expect((await access()).message).toBe(error.message);
      expect((await selectOwner()).status).toBe(200);
      await frame();
      expect(await access()).toMatchObject({ enabled: true });
      expect((await access()).message).toBeUndefined();
      writeFileSync(descriptor(session) + ".replacement", foreign, { mode: 0o600 });
      renameSync(descriptor(session) + ".replacement", descriptor(session));
      expect((await request("/stop", "POST")).status).toBe(200);
      expect(await access()).toEqual({ enabled: false, target: null, serial: null });
      expect(readFileSync(descriptor(session), "utf8")).toBe(foreign);
    } finally {
      await request("/stop", "POST");
      rmSync(descriptor(session), { force: true });
    }
  });
  test("same-serial reconnect revokes the old transport and layout rejects geometry changes during the CLI read", async () => {
    const snapshots = join(dir, "snapshots");
    const slowLayout = join(dir, "slow-layout");
    const replacement = join(dir, "replacement");
    const noTransport = join(dir, "no-transport");
    const changedGeometry = join(dir, "display-changed");
    writeFileSync(snapshots, "");
    writeFileSync(noTransport, "");
    try {
      expect((await selectOwner(session, null)).status).toBe(200);
      expect((await liveResponse()).status).toBe(200);
      expect(await access()).toEqual({ enabled: false, target: null, serial: null });
      expect(existsSync(descriptor(session))).toBe(false);
      unlinkSync(noTransport);
      expect((await selectOwner()).status).toBe(200);
      expect((await liveResponse()).status).toBe(200);
      const { target } = await access();
      const headers = agentHeaders();
      const read = () => request("/agent/layout", "GET", undefined, headers);
      expect((await request("/agent/screenshot", "GET", undefined, headers)).status).toBe(200);
      writeFileSync(slowLayout, "");
      const beforeLayout = countCommands('"layout"');
      const rotating = read();
      await waitForCommand('"layout"', beforeLayout);
      writeFileSync(changedGeometry, "");
      const staleGeometry = await rotating;
      expect(staleGeometry.status).toBe(409);
      expect(await staleGeometry.json()).toEqual({ message: "The display geometry changed. Read the screen again." });
      unlinkSync(changedGeometry);
      const beforeReconnect = countCommands('"layout"');
      const reading = read();
      await waitForCommand('"layout"', beforeReconnect);
      writeFileSync(replacement, "");
      const readsRejected = await reading;
      expect(readsRejected.status).toBe(409);
      expect(await readsRejected.json()).not.toHaveProperty("layout");
      expect(existsSync(descriptor(session))).toBe(false);
      const beforeBack = countCommands('"KEYCODE_BACK"');
      expect((await request("/agent/back", "POST", { target }, headers)).status).toBe(401);
      expect(countCommands('"KEYCODE_BACK"')).toBe(beforeBack);
      expect((await request("/agent/screenshot", "GET", undefined, headers)).status).toBe(401);
      expect(await access()).toEqual({ enabled: false, target: null, serial: null });
      expect((await selectOwner(session, "23")).status).toBe(200);
      expect((await liveResponse()).status).toBe(200);
      const restarted = await access();
      expect(restarted.target).not.toBe(target);
      expect(restarted.enabled).toBe(true);
      expect((await request("/agent/screenshot", "GET", undefined, agentHeaders())).status).toBe(200);
      expect(commandLog()).toContain('["-t","23","exec-out","screencap","-p"]');
    } finally {
      await request("/stop", "POST");
      for (const path of [snapshots, slowLayout, replacement, noTransport, changedGeometry]) rmSync(path, { force: true });
    }
  });
  test("a scan begun during startup invalidates the transport before or after the first frame", async () => {
    const hang = join(dir, "hang");
    const streamReady = hang + "-ready";
    const jpegNow = join(dir, "jpeg-now");
    const replacement = join(dir, "replacement");
    const hold = join(dir, "hold-scan");
    const disabled = { enabled: false, target: null, serial: null };
    try {
      writeFileSync(hang, "");
      for (const frameDuringScan of [false, true]) {
        rmSync(streamReady, { force: true });
        expect((await selectOwner()).status).toBe(200);
        // Replace the inventory only after the old pinned stream is open but still withholding its first frame.
        for (let i = 0; i < 100 && !existsSync(streamReady); i++) await Bun.sleep(10);
        expect(existsSync(streamReady)).toBe(true);
        writeFileSync(replacement, "");
        writeFileSync(hold, "");
        const before = countCommands('["devices","-l"]');
        const scan = request("/state");
        await waitForCommand('["devices","-l"]', before);
        let oldSeq = 0;
        if (frameDuringScan) {
          writeFileSync(jpegNow, "");
          oldSeq = await frame();
          expect((await access()).enabled).toBe(true);
          expect(existsSync(descriptor(session))).toBe(true);
        } else {
          const baseline = await request("/surface/frame");
          oldSeq = Number(baseline.headers.get("x-surface-seq") ?? 0);
          await baseline.arrayBuffer();
          expect(await access()).toEqual(disabled);
        }
        unlinkSync(hold);
        const scanned = await scan;
        expect(scanned.status).toBe(200);
        expect(await scanned.json()).toMatchObject({ status: "error", selectedSerial: null });
        if (!frameDuringScan) {
          writeFileSync(jpegNow, "");
        } else {
          oldSeq = await expectClear(await request(`/surface/frame?after=${oldSeq}`), oldSeq);
        }
        expect((await request(`/surface/frame?after=${oldSeq}&wait=50`)).status).toBe(204);
        expect(await access()).toEqual(disabled);
        expect(existsSync(descriptor(session))).toBe(false);
        expect((await selectOwner(session, "23")).status).toBe(200);
        await frame(oldSeq);
        expect(commandLog()).toContain('["-t","23","exec-out","screenrecord","--output-format=h264","-"]');
        expect((await access()).enabled).toBe(true);
        await request("/stop", "POST");
        unlinkSync(replacement);
        unlinkSync(jpegNow);
      }
    } finally {
      for (const path of [hang, streamReady, jpegNow, replacement, hold]) rmSync(path, { force: true });
      await request("/stop", "POST");
    }
  });
  for (const kind of ["navigation", "text", "key", "live touch", "buffered touch", "wheel after capability probe"] as const) {
    test(`pinned ${kind} rejects an ID reused by another serial before dispatch`, async () => {
      await resetNewTestState();
      const reuse = join(dir, "devices-reuse");
      const afterWheelProbe = `${reuse}-after-wheel-probe`;
      try {
        expect((await selectOwner()).status).toBe(200);
        const seq = await frame();
        await waitForCommand('"user-rotation"', 0); // Drain first-frame rotation discovery before changing inventory.
        const headers = { "x-surface-viewer": "pin-viewer", "x-surface-frame-seq": String(seq) };
        await request("/surface/control", "POST", { controller: "user", viewer: "pin-viewer" });
        if (kind === "live touch") await enableLiveGestures("one", headers);
        const input = (events: unknown[]) => request("/surface/input", "POST", { events }, headers);
        const touch = kind === "live touch" || kind === "buffered touch";
        if (touch) expect((await input([pointer("down", 50, 100)])).status).toBe(200);
        expect((await access()).enabled).toBe(true);
        const before = commandLog().length;
        writeFileSync(kind === "wheel after capability probe" ? afterWheelProbe : reuse, "");
        const response = kind === "navigation"
          ? await request("/navigation", "POST", { serial: "one", action: "home" }, { "x-surface-viewer": "pin-viewer" })
          : await input(kind === "text" ? [{ type: "text", text: "hello" }] :
            kind === "key" ? [key("down", "Enter")] : touch ?
              [pointer(kind === "live touch" ? "move" : "up", 25, 50)] : [wheel(25, 50, 100), wheel(25, 50, 200)]);
        expect(response.status).toBe(409);
        expect(await access()).toMatchObject({ enabled: false, target: null });
        expect(existsSync(descriptor(session))).toBe(false);
        await expectClear(await request(`/surface/frame?after=${seq}`), seq);
        const commands = commandLog().slice(before);
        expect(commands).toContain('["inventory-reuse","replacement-phone","7"]');
        expect(commands).not.toContain('"input"');
        if (kind === "wheel after capability probe") expect(commands).toContain('"ro.build.version.sdk"');
      } finally {
        for (const path of [reuse, afterWheelProbe]) rmSync(path, { force: true });
        await resetNewTestState();
      }
    });
  }
  test("detached touch cancellation checks its original pair without a state scan", async () => {
    const reuse = join(dir, "devices-reuse");
    for (const stale of [false, true]) {
      await resetNewTestState();
      try {
        expect((await selectOwner()).status).toBe(200);
        const seq = await frame();
        await waitForCommand('"user-rotation"', 0);
        const headers = { "x-surface-viewer": "cancel-viewer", "x-surface-frame-seq": String(seq) };
        await enableLiveGestures("one", headers);
        expect((await request("/surface/input", "POST", { events: [pointer("down", 50, 100)] }, headers)).status).toBe(200);
        const before = commandLog().length;
        if (stale) writeFileSync(reuse, "");
        expect((await request("/stop", "POST")).status).toBe(200);
        // Serialized control waits for the detached CANCEL without scanning device identity.
        await request("/surface/control", "POST", { controller: "none" });
        const commands = commandLog().slice(before);
        expect(commands).toContain('["devices","-l"]');
        if (stale) {
          expect(commands).toContain('["inventory-reuse","replacement-phone","7"]');
          expect(commands).not.toContain('"CANCEL"');
        } else expect(commands).toContain('["-t","7","shell","input","motionevent","CANCEL","360","640"]');
        expect((await access()).enabled).toBe(false);
      } finally {
        rmSync(reuse, { force: true });
        await resetNewTestState();
      }
    }
  });
  test("agent resolves only a unique exact visible clickable selector in native input bounds", async () => {
    const flatLayout = join(dir, "flat-layout");
    const snapshots = join(dir, "snapshots");
    const rotated = join(dir, "rotated");
    const layout = (value: unknown) => writeFileSync(flatLayout, JSON.stringify(value));
    const label = "Tap exactly $(id) — with whitespace ";
    const id = "com.test:id/continue";
    const textNode = { text: label, bounds: "[10,20][15,25]", interactions: ["CLICKABLE"] };
    const idNode = { "resource-id": id, bounds: "[1279,719][1280,720]", interactions: ["CLICKABLE"] };
    try {
      expect((await selectOwner()).status).toBe(200);
      await frame();
      writeFileSync(snapshots, "");
      writeFileSync(rotated, "");
      const { target } = await access();
      const headers = agentHeaders();
      const text = { target, by: "text", value: label };
      const tap = (value: unknown = text, h = headers) => request("/agent/tap-element", "POST", value, h);
      const before = countCommands('"--flat"');
      expect((await tap()).status).toBe(409);
      expect((await tap(text, { ...headers, ...auth })).status).toBe(401);
      expect((await tap(text, { ...headers, authorization: `Bearer ${"f".repeat(64)}` })).status).toBe(401);
      const observation = await request("/agent/screenshot", "GET", undefined, headers);
      expect(observation.status).toBe(200);
      expect(observation.headers.get("x-android-width")).toBe("2");
      for (const invalid of [{ ...text, by: "label" }, { ...text, value: " \t" }, { ...text, value: 42 }, { ...text, target: null }]) {
        expect((await tap(invalid)).status).toBe(400);
      }
      expect((await tap({ ...text, target: "old-target" })).status).toBe(409);
      expect(countCommands('"--flat"')).toBe(before);
      layout([{ ...textNode, children: [] }, { ...textNode, hidden: true }, { ...textNode, "off-screen": true }, idNode]);
      const touched = countCommands('"tap"');
      for (const payload of [text, { target, by: "resource-id", value: id }]) {
        const reply = await tap(payload);
        expect(reply.status).toBe(200);
        expect(await reply.json()).toEqual({ ok: true });
      }
      expect(commandLog()).toContain('["layout","--device=one","--flat","--full"]');
      expect(commandLog()).toContain('["-t","7","shell","input","tap","12","22"]');
      expect(commandLog()).toContain('["-t","7","shell","input","tap","1279","719"]');
      expect(commandLog()).not.toContain(label);
      expect(commandLog()).not.toContain(id);
      const missing = "No visible element matches the selector.";
      for (const invalid of [{ ...text, value: label.trim() }, { ...text, value: label.toUpperCase() },
        { target, by: "resource-id", value: "id/continue" }]) {
        const reply = await tap(invalid);
        expect(reply.status).toBe(422);
        expect(await reply.json()).toEqual({ message: missing });
      }
      for (const [nodes, message] of [
        [[textNode, { ...textNode, interactions: [] }], "More than one visible element matches the selector."],
        [[{ ...textNode, hidden: true }], missing],
        [[{ ...textNode, interactions: ["LONG_CLICKABLE"] }], "The matching element cannot be tapped."],
        ...["[1,1][1,2]", "[-1,0][2,2]", "[0,0][1.5,2]", "[0,0][1281,720]", "[0,0][1280,721]"]
          .map((bounds) => [[{ ...textNode, bounds }], "The matching element cannot be tapped."]),
      ]) {
        layout(nodes);
        const reply = await tap();
        expect(reply.status).toBe(422);
        expect(await reply.json()).toEqual({ message });
      }
      for (const invalid of [{ nodes: [textNode] }, [textNode, null], [{ ...textNode, hidden: "false" }],
        [{ ...textNode, interactions: "CLICKABLE" }], [{ ...textNode, children: [textNode] }],
        [{ ...textNode, children: null }]]) {
        layout(invalid);
        const reply = await tap();
        expect(reply.status).toBe(502);
        expect(await reply.json()).toEqual({ message: "Android CLI did not return a valid flat layout." });
      }
      writeFileSync(flatLayout, `not JSON ${label}`);
      const malformed = await tap();
      expect(malformed.status).toBe(502);
      expect(await malformed.json()).toEqual({ message: "Android CLI did not return a valid JSON layout." });
      expect(countCommands('"tap"')).toBe(touched + 2);
    } finally {
      await request("/stop", "POST");
      for (const path of [flatLayout, snapshots, rotated]) rmSync(path, { force: true });
    }
  });
  test("agent element taps do not survive manual control, rotation or transport revocation", async () => {
    const flatLayout = join(dir, "flat-layout");
    const snapshots = join(dir, "snapshots");
    const slow = join(dir, "slow-layout");
    const rotated = join(dir, "rotated");
    const replacement = join(dir, "replacement");
    writeFileSync(flatLayout, JSON.stringify([{ text: "First", bounds: "[0,0][1,1]", interactions: ["CLICKABLE"] }]));
    const control = (controller: string) => request("/surface/control", "POST", { controller, viewer: "manual" });
    try {
      expect((await selectOwner()).status).toBe(200);
      await frame();
      writeFileSync(snapshots, "");
      writeFileSync(slow, "");
      const { target } = await access();
      const headers = agentHeaders();
      const observe = () => request("/agent/screenshot", "GET", undefined, headers);
      expect((await observe()).status).toBe(200);
      const tap = () => request("/agent/tap-element", "POST", { target, by: "text", value: "First" }, headers);
      const runToLayout = async () => {
        const before = countCommands('"--flat"');
        const running = tap();
        await waitForCommand('"--flat"', before);
        return { running };
      };
      const touched = countCommands('"tap"');
      expect((await control("user")).status).toBe(200);
      const layoutCount = countCommands('"--flat"');
      expect((await tap()).status).toBe(409);
      expect(countCommands('"--flat"')).toBe(layoutCount);
      expect((await control("none")).status).toBe(200);
      const manual = await runToLayout();
      const takeover = control("user");
      expect((await manual.running).status).toBe(409);
      expect((await takeover).status).toBe(200);
      expect((await control("none")).status).toBe(200);
      const rotation = await runToLayout();
      writeFileSync(rotated, "");
      const stale = await rotation.running;
      expect(stale.status).toBe(409);
      expect(await stale.json()).toEqual({ message: "The display geometry changed. Read the screen again." });
      unlinkSync(rotated);
      const reconnect = await runToLayout();
      writeFileSync(replacement, "");
      expect((await reconnect.running).status).toBe(409);
      expect((await tap()).status).toBe(401);
      expect(existsSync(descriptor(session))).toBe(false);
      expect(countCommands('"tap"')).toBe(touched);
    } finally {
      await request("/stop", "POST");
      for (const path of [flatLayout, snapshots, slow, rotated, replacement]) rmSync(path, { force: true });
    }
  }, 12000);
  test("agent uses only fixed commands, checks fresh geometry and skips input on takeover or abort", async () => {
    expect((await selectOwner()).status).toBe(200);
    await frame();
    const { target } = await access();
    const headers = agentHeaders();
    const read = () => request("/agent/layout", "GET", undefined, headers);
    const screenshot = () => request("/agent/screenshot", "GET", undefined, headers);
    const input = (action: string, value: unknown) => request(`/agent/${action}`, "POST", value, headers);
    const control = (controller: string) => request("/surface/control", "POST", { controller, viewer: "manual" });
    writeFileSync(join(dir, "snapshots"), "");
    writeFileSync(join(dir, "invalid-layout"), "");
    expect((await read()).status).toBe(502);
    unlinkSync(join(dir, "invalid-layout"));
    expect((await control("user")).status).toBe(200);
    const layout = await read();
    expect(layout.status).toBe(200);
    expect(await layout.json()).toEqual({ target, width: 1, height: 1, layout: { activities: [] } });
    expect(commandLog()).toContain('["layout","--device=one"]');
    const beforeCapture = countCommands('"screencap"');
    const pngResult = await screenshot();
    expect(pngResult.status).toBe(200);
    expect(pngResult.headers.get("content-type")).toBe("image/png");
    expect(pngResult.headers.get("x-android-target")).toBe(target);
    expect(pngResult.headers.get("x-android-width")).toBe("1");
    expect(pngResult.headers.get("x-android-height")).toBe("1");
    expect(Buffer.from(await pngResult.arrayBuffer())).toEqual(png);
    expect(countCommands('"screencap"')).toBeGreaterThan(beforeCapture);
    expect(commandLog()).toContain('["-t","7","exec-out","screencap","-p"]');
    const tap = { target, width: 1, height: 1, x: 1, y: 0 };
    expect((await input("tap", tap)).status).toBe(409);
    expect((await input("back", { target })).status).toBe(409);
    expect((await control("none")).status).toBe(200);
    const swipe = { target, width: 1, height: 1, x1: 0, y1: 0, x2: 1, y2: 1, durationMs: 500 };
    for (const invalid of [{ ...tap, x: -0.1 }, { ...tap, y: 1.1 }, { ...tap, x: "1;id" }]) {
      expect((await input("tap", invalid)).status).toBe(400);
    }
    for (const durationMs of [49, 501, 70.5]) expect((await input("swipe", { ...swipe, durationMs })).status).toBe(400);
    expect((await input("tap", { ...tap, width: 2 })).status).toBe(409);
    expect((await input("back", { target: "stale" })).status).toBe(409);
    writeFileSync(join(dir, "display-changed"), "");
    expect((await input("tap", tap)).status).toBe(409);
    unlinkSync(join(dir, "display-changed"));
    const originalBack = countCommands('"KEYCODE_BACK"');
    expect((await input("tap", tap)).status).toBe(200);
    expect((await input("swipe", swipe)).status).toBe(200);
    expect((await input("back", { target })).status).toBe(200);
    expect(countCommands('"KEYCODE_BACK"')).toBe(originalBack + 1);
    expect(commandLog()).toContain('["-t","7","shell","input","tap","719","0"]');
    expect(commandLog()).toContain('["-t","7","shell","input","swipe","0","0","719","1279","500"]');
    expect(commandLog()).toContain('["-t","7","shell","input","keyevent","KEYCODE_BACK"]');
    const initialTaps = countCommands('"tap"');
    const waitForGuard = async () => {
      const previous = countCommands('"wm"');
      const running = input("tap", tap);
      await waitForCommand('"wm"', previous);
      return { running };
    };
    writeFileSync(join(dir, "slow-snapshot"), "");
    const first = await waitForGuard();
    const queued = input("back", { target });
    await Bun.sleep(30);
    const takeover = control("user");
    expect((await first.running).status).toBe(409);
    expect((await queued).status).toBe(409);
    expect((await takeover).status).toBe(200);
    expect((await control("none")).status).toBe(200);
    // Bun's HTTP compatibility server does not reliably report peer closure after a complete
    // request body. Exercise this branch against the Node server used in production.
    if (bundled) {
      const hold = join(dir, "hold-snapshot");
      writeFileSync(hold, "");
      const second = await waitForGuard();
      const socket = createConnection({ host: "127.0.0.1", port: Number(new URL(base).port) });
      const closed = new Promise<void>((resolve, reject) => {
        socket.once("close", () => resolve());
        socket.once("error", reject);
      });
      socket.resume();
      try {
        const post = (path: string, authorization: string, payload: object, extra = "") => {
          const bytes = JSON.stringify(payload);
          return `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: ${authorization}\r\n${extra}` +
            `Content-Length: ${Buffer.byteLength(bytes)}\r\n\r\n${bytes}`;
        };
        const authHeaders = `Authorization: ${headers.authorization}\r\nX-Android-Session: ${session}\r\n`;
        const scans = countCommands('["devices","-l"]');
        socket.write(post("/agent/back", headers.authorization, { target }, `X-Android-Session: ${session}\r\n`) +
          `GET /agent/screenshot HTTP/1.1\r\nHost: 127.0.0.1\r\n${authHeaders}\r\n`);
        // Сканирование из параллельного GET подтверждает, что сервер получил и предшествующий Back.
        await waitForCommand('["devices","-l"]', scans);
        socket.end();
        await closed;
      } finally {
        socket.destroy();
        unlinkSync(hold);
      }
      expect((await second.running).status).toBe(200);
    }
    unlinkSync(join(dir, "slow-snapshot"));
    unlinkSync(join(dir, "snapshots"));
    expect(countCommands('"tap"')).toBe(initialTaps + Number(bundled));
    expect(countCommands('"KEYCODE_BACK"')).toBe(originalBack + 1);
    expect((await request("/stop", "POST")).status).toBe(200);
    expect(existsSync(descriptor(session))).toBe(false);
    expect((await input("back", { target })).status).toBe(401);
  }, 12000);
  test("missing FFmpeg reports an actionable error", async () => {
    const ffmpeg = join(dir, "ffmpeg");
    const savedFfmpeg = join(dir, "ffmpeg-saved");
    renameSync(ffmpeg, savedFfmpeg);
    try {
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      let state: any;
      for (let i = 0; i < 700; i++) {
        state = await (await request("/state")).json();
        if (state.status === "error") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(state.status).toBe("error");
      expect(state.message).toContain("FFmpeg not found");
      expect(state.message).toContain("PATH");
    } finally {
      renameSync(savedFfmpeg, ffmpeg);
    }
  }, 16000);
});
