import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";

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
const selectOwner = (sessionID = session) => request("/select", "POST", { serial: "one", sessionID });
const agentHeaders = (id = session) => ({
  authorization: `Bearer ${JSON.parse(readFileSync(descriptor(id), "utf8")).token}`, "x-android-session": id,
});
const commandLog = () => readFileSync(join(dir, "log"), "utf8");
const countCommands = (key: string) => commandLog().split("\n").filter((line) => line.includes(key)).length;
async function waitForCommand(key: string, previous: number) {
  for (let i = 0; i < 100 && countCommands(key) === previous; i++) await Bun.sleep(10);
  expect(countCommands(key)).toBeGreaterThan(previous);
}
const jpeg = Buffer.from([255, 216, 255, 192, 0, 7, 8, 0, 200, 0, 100, 255, 217]);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aXkAAAAASUVORK5CYII=", "base64");
const clearPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQUFAAAADEAGEplfmwAAAAAElFTkSuQmCC", "base64");
const modifiers = { alt: false, ctrl: false, meta: false, shift: false };
const pointer = (action: string, x: number, y: number) =>
  ({ type: "pointer", action, x, y, button: action === "move" ? -1 : 0, buttons: action === "up" ? 0 : 1, modifiers });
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
async function liveResponse(after = 0) {
  const response = await request(`/surface/frame?after=${after}&wait=2000`);
  if (response.headers.get("content-type") !== "image/png" || response.headers.get("x-surface-width") !== "1") return response;
  const data = Buffer.from(await response.clone().arrayBuffer());
  if (!data.equals(clearPng)) return response;
  await response.arrayBuffer();
  return request(`/surface/frame?after=${response.headers.get("x-surface-seq")}&wait=2000`);
}
async function frame(after = 0, mime = "image/jpeg", quality = 1, snapshot = png) {
  const response = await liveResponse(after);
  const data = Buffer.from(await response.arrayBuffer());
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(mime);
  const width = Math.floor(100 / quality / 2) * 2;
  const height = Math.floor(200 / quality / 2) * 2;
  const scaled = (dimension: number) => quality === 1 ? dimension : Math.max(2, Math.floor(dimension / quality / 2) * 2);
  expect(response.headers.get("x-surface-width")).toBe(String(mime === "image/jpeg" ? width : scaled(snapshot.readUInt32BE(16))));
  expect(response.headers.get("x-surface-height")).toBe(String(mime === "image/jpeg" ? height : scaled(snapshot.readUInt32BE(20))));
  const expected = Buffer.from(jpeg);
  expected.writeUInt16BE(height, 7);
  expected.writeUInt16BE(width, 9);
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

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "android-devices-test-"));
  home = join(dir, "home");
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(dir, "devices"), "one\ntwo\n");
  writeFileSync(join(dir, "adb"), `#!${process.execPath}
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "devices") {
  const output = () => {
    console.log("List of devices attached");
    for (const serial of fs.readFileSync(process.env.TEST_DEVICES, "utf8").trim().split("\\n")) {
      if (!serial) continue;
      const replacement = fs.existsSync(process.env.TEST_REPLACEMENT);
      const id = serial === "one" ? (replacement ? "23" : "7") : "8";
      console.log(serial + " device model:Test_Phone" + (fs.existsSync(process.env.TEST_NO_TRANSPORT) ? "" : " transport_id:" + id));
    }
    console.log("unauthorized unauthorized");
  };
  if (fs.existsSync(process.env.TEST_HOLD_SCAN)) {
    const timer = setInterval(() => {
      if (!fs.existsSync(process.env.TEST_HOLD_SCAN)) { clearInterval(timer); output(); }
    }, 10);
  } else if (fs.existsSync(process.env.TEST_SLOW_SCAN)) setTimeout(output, 1000);
  else output();
} else if (args[0] === "-t" && args[1] === "7" && fs.existsSync(process.env.TEST_REPLACEMENT)) process.exit(1);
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
else if (args[0] === "-s" && args.slice(2).join(" ") === "emu avd name") console.log("Pixel_8\\nOK");
else if (args.includes("wm")) {
  if (fs.existsSync(process.env.TEST_DISPLAY_NOT_READY)) {
    fs.unlinkSync(process.env.TEST_DISPLAY_NOT_READY);
    console.log("display not ready");
  } else console.log("Physical size: 1080x1920\\nOverride size: " +
    (fs.existsSync(process.env.TEST_DISPLAY_CHANGED) ? "840x1280" : "720x1280"));
}
else if (args.includes("getprop")) console.log(args[1] === "two" ? "34" : "35");
else if (args.includes("screenrecord")) { process.stdout.write("known-h264-marker"); setInterval(() => {}, 1000); }
else if (args.includes("screencap")) {
  if (!fs.existsSync(process.env.TEST_SNAPSHOTS)) process.exit(1);
  const output = () => {
     let image = Buffer.from("${png.toString("base64")}", "base64");
     if (fs.existsSync(process.env.TEST_MATCHING_SNAPSHOT)) {
       image.writeUInt32BE(100, 16);
       image.writeUInt32BE(200, 20);
     }
     if (fs.existsSync(process.env.TEST_ROTATED)) image.writeUInt32BE(2, 16);
     if (fs.existsSync(process.env.TEST_RESIZE_SUCCESS)) {
       const chunk = Buffer.alloc(112);
       chunk.writeUInt32BE(100, 0);
       chunk.write("tEXt", 4);
       image = Buffer.concat([image.subarray(0, -12), chunk, image.subarray(-12)]);
     }
    process.stdout.write(image);
  };
  if (fs.existsSync(process.env.TEST_HOLD_SNAPSHOT)) {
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
else if (args[0] === "-avd") { process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 1000); }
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
if (args.includes("png_pipe")) {
  if (!fs.existsSync(process.env.TEST_RESIZE_SUCCESS)) process.exit(1);
  const chunks = [];
  process.stdin.on("data", (chunk) => chunks.push(chunk));
  process.stdin.on("end", () => {
   const emitPng = () => {
    const output = Buffer.from("${png.toString("base64")}", "base64");
    const [width, height] = args[args.indexOf("-vf") + 1].slice(6).split(":").map(Number);
    output.writeUInt32BE(width, 16);
    output.writeUInt32BE(height, 20);
    if (fs.existsSync(process.env.TEST_RESIZE_INVALID)) output.writeUInt32BE(width + 1, 16);
    if (fs.existsSync(process.env.TEST_RESIZE_LARGE)) {
      const input = Buffer.concat(chunks);
      output.writeUInt32BE(width, 16);
      output.writeUInt32BE(height, 20);
      input.writeUInt32BE(width, 16);
      input.writeUInt32BE(height, 20);
      process.stdout.write(input);
      return;
    }
    process.stdout.write(output);
   };
   if (fs.existsSync(process.env.TEST_RESIZE_HOLD)) {
     const timer = setInterval(() => {
       if (!fs.existsSync(process.env.TEST_RESIZE_HOLD)) { clearInterval(timer); emitPng(); }
     }, 10);
   } else emitPng();
  });
  return;
}
if (fs.existsSync(process.env.TEST_FAIL)) process.exit(1);
let received = "";
process.stdin.on("data", (chunk) => {
  received += chunk.toString();
  if (!received.includes("known-h264-marker")) return;
  process.stdin.removeAllListeners("data");
  const emit = () => {
    const frame = Buffer.from([255,216,255,192,0,7,8,0,200,0,100,255,217]);
    const quality = Number(args.find((arg) => arg.startsWith("scale="))?.match(/iw\\/(\\d+)/)?.[1] ?? "1");
    frame.writeUInt16BE(Math.floor(200 / quality / 2) * 2, 7);
    frame.writeUInt16BE(Math.floor(100 / quality / 2) * 2, 9);
    process.stdout.write(frame.subarray(0, 5));
    setTimeout(() => process.stdout.write(frame.subarray(5)), 20);
  };
  if (!fs.existsSync(process.env.TEST_HANG)) emit();
  else {
    const timer = setInterval(() => {
      if (fs.existsSync(process.env.TEST_JPEG_NOW)) { clearInterval(timer); emit(); }
    }, 20);
  }
});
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
      TEST_DEVICES: join(dir, "devices"), TEST_FAIL: join(dir, "fail"), TEST_HANG: join(dir, "hang"),
       TEST_SLOW_SCAN: join(dir, "slow-scan"), TEST_HOLD_SCAN: join(dir, "hold-scan"),
       TEST_SNAPSHOTS: join(dir, "snapshots"), TEST_SLOW_SNAPSHOT: join(dir, "slow-snapshot"),
       TEST_MATCHING_SNAPSHOT: join(dir, "matching-snapshot"),
       TEST_RESIZE_SUCCESS: join(dir, "resize-success"),
       TEST_RESIZE_INVALID: join(dir, "resize-invalid"), TEST_RESIZE_LARGE: join(dir, "resize-large"),
       TEST_RESIZE_HOLD: join(dir, "resize-hold"),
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
  async function waitForAvdIdle() {
    for (let i = 0; i < 100; i++) {
      const list = await (await request("/avds")).json() as { devices: { name: string; status: string }[] };
      if (list.devices.find((device) => device.name === "Pixel_8")?.status === "idle") return;
      await Bun.sleep(10);
    }
    throw new Error("The fixture AVD did not finish stopping.");
  }

  test("AVD automatic mirroring checks ownership and occupancy without granting agent access", async () => {
    let runID = "";
    try {
      expect((await fetch(base + "/avds/mirror", { method: "POST" })).status).toBe(401);
      const started = await request("/avds/start", "POST", { name: "Pixel_8" });
      expect(started.status).toBe(200);
      ({ runID } = await started.json() as { runID: string });
      expect(runID).toBeTruthy();
      const mirror = (id: string, extra = {}) => request("/avds/mirror", "POST", { runID: id, quality: 2, ...extra });
      expect((await mirror(runID, { sessionID: session })).status).toBe(400);
      expect((await mirror("wrong")).status).toBe(409);
      expect((await mirror(runID)).status).toBe(409);
      writeFileSync(join(dir, "devices"), "one\nemulator-5554\n");
      expect((await request("/select", "POST", { serial: "one" })).status).toBe(200);
      expect((await mirror(runID)).status).toBe(409);
      expect((await (await request("/state")).json() as any).selectedSerial).toBe("one");
      await request("/stop", "POST");
      const response = await mirror(runID);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ selectedSerial: "emulator-5554", quality: 2 });
      await frame(0, "image/jpeg", 2);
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
      const response = await request("/avds/mirror", "POST", { runID, quality: 1 });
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
      const automatic = request("/avds/mirror", "POST", { runID, quality: 1 });
      await waitForCommand('"wm"', before);
      expect((await request("/select", "POST", { serial: "one" })).status).toBe(200);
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
    expect((await request("/select", "POST", { serial: "one" })).status).toBe(200);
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
    expect((await request("/select", "POST", { serial: "one" })).status).toBe(200);
    const next = await frame(seq);
    expect((await request("/surface/control", "POST", { controller: "user", viewer: "typing" })).status).toBe(200);
    const previous = countCommands('"input"');
    expect((await send([{ type: "text", text: "denied" }], { ...headers, "x-surface-frame-seq": String(next) })).status).toBe(409);
    expect(countCommands('"input"')).toBe(previous);
    unlinkSync(join(dir, "no-transport"));
    await request("/surface/control", "POST", { controller: "none" });
    await request("/stop", "POST");
  });
  test("legacy pointer fallback probes once per mirror and buffers gestures", async () => {
    writeFileSync(join(dir, "devices"), "one\ntwo\n");
    writeFileSync(join(dir, "legacy-input"), "");
    writeFileSync(join(dir, "probe-nonzero"), "");
    try {
      expect((await request("/select", "POST", { serial: "one" })).status).toBe(200);
      const first = await frame();
      const headers = { "x-surface-frame-seq": String(first), "x-surface-viewer": "legacy" };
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
      expect((await request("/select", "POST", { serial: "two" })).status).toBe(200);
      const second = await frame(first);
      const secondHeaders = { ...headers, "x-surface-frame-seq": String(second) };
      const secondProbe = '["-s","two","shell","input"]';
      const secondBefore = countCommands(secondProbe);
      expect((await request("/surface/input", "POST", { events: [pointer("down", 1, 1), pointer("up", 1, 1)] }, secondHeaders)).status).toBe(200);
      expect(countCommands(secondProbe)).toBe(secondBefore + 1);
    } finally {
      await request("/stop", "POST");
      unlinkSync(join(dir, "legacy-input"));
      unlinkSync(join(dir, "probe-nonzero"));
    }
  });
  test("pointer probe rejects transport errors without caching them", async () => {
    writeFileSync(join(dir, "devices"), "one\ntwo\n");
    writeFileSync(join(dir, "probe-fail"), "");
    writeFileSync(join(dir, "legacy-input"), "");
    try {
      expect((await request("/select", "POST", { serial: "one" })).status).toBe(200);
      const seq = await frame();
      const headers = { "x-surface-frame-seq": String(seq), "x-surface-viewer": "viewer" };
      const send = () => request("/surface/input", "POST", { events: [pointer("down", 10, 10)] }, headers);
      const probe = '["-s","one","shell","input"]';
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
    expect((await fetch(base + "/health")).status).toBe(401);
    const state = await (await request("/state")).json() as any;
    expect(state.devices.map((d: any) => d.serial)).toEqual(["one", "two"]);
    expect((await request("/select", "POST", { serial: "unauthorized" })).status).toBe(400);
    expect((await request("/select", "POST", { serial: "one" })).status).toBe(200);
    const first = await frame();
    expect((await request(`/surface/frame?after=${first}&wait=10`)).status).toBe(204);
    expect((await request("/surface/input", "POST", { events: "invalid" })).status).toBe(400);
    const headers = { "x-surface-frame-seq": String(first), "x-surface-viewer": "viewer" };
    const log = () => readFileSync(join(dir, "log"), "utf8");
    await request("/surface/input", "POST", { events: [{ ...pointer("move", 10, 10), buttons: 0 }] }, headers);
    expect(log()).not.toContain('"motionevent"');
    expect((await request("/surface/input", "POST", { events: [pointer("down", 50, 100)] }, headers)).status).toBe(200);
    expect(log()).toContain('["-s","one","shell","input","motionevent","DOWN","360","640"]');
    expect((await request("/surface/input", "POST", { events: [wheel(50, 100, 100)] }, headers)).status).toBe(200);
    expect(log()).not.toContain('"getprop"');
    expect(log()).not.toContain('"scroll"');
    expect((await request("/surface/input", "POST", { events: [pointer("move", 60, 120)] }, headers)).status).toBe(200);
    expect(log()).toContain('["-s","one","shell","input","motionevent","MOVE","432","768"]');
    expect(log()).not.toContain('"UP"');
    expect((await request("/surface/input", "POST", { events: [pointer("up", 60, 120)] }, headers)).status).toBe(200);
    expect(log()).toContain('["-s","one","shell","input","motionevent","UP","432","768"]');
    expect((await request("/surface/input", "POST", { events: [wheel(30, 40, 50), wheel(50, 100, 150)] }, headers)).status).toBe(200);
    expect(log()).toContain('["-s","one","shell","input","mouse","scroll","360","640","--axis","VSCROLL,-2"]');
    await request("/surface/input", "POST", { events: [wheel(25, 50, -1000)] }, headers);
    expect(log()).toContain('["-s","one","shell","input","mouse","scroll","180","320","--axis","VSCROLL,3"]');
    expect(log().split('"getprop"').length - 1).toBe(1);
    for (const [action, key] of [["back", "KEYCODE_BACK"], ["home", "KEYCODE_HOME"], ["recents", "KEYCODE_APP_SWITCH"],
      ["volume-down", "KEYCODE_VOLUME_DOWN"], ["volume-up", "KEYCODE_VOLUME_UP"]]) {
      expect((await request("/navigation", "POST", { action, serial: "one" }, headers)).status).toBe(200);
      expect(log()).toContain(`["-s","one","shell","input","keyevent","${key}"]`);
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
    expect((await request("/select", "POST", { serial: "two" })).status).toBe(200);
    const second = await frame(first);
    for (let i = 0; i < 100 && !log().includes('"CANCEL"'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log()).toContain('["-s","one","shell","input","motionevent","CANCEL","72","64"]');
    expect(second).toBeGreaterThan(first);
    expect((await request("/surface/input", "POST", { events: [pointer("down", 1, 1), pointer("up", 1, 1)] }, headers)).status).toBe(409);
    expect((await request("/surface/input", "POST", { events: [wheel(50, 100, 100)] }, headers)).status).toBe(409);
    const secondHeaders = { ...headers, "x-surface-frame-seq": String(second) };
    await request("/surface/input", "POST", { events: [wheel(50, 100, 100)] }, secondHeaders);
    await request("/surface/input", "POST", { events: [wheel(50, 100, -100)] }, secondHeaders);
    expect(log()).toContain('["-s","two","shell","getprop","ro.build.version.sdk"]');
    expect(log().split('"getprop"').length - 1).toBe(2);
    expect(log()).not.toContain('["-s","two","shell","input","mouse","scroll"');
    await request("/surface/input", "POST", { events: [pointer("down", 10, 10)] }, secondHeaders);
    await request("/surface/control", "POST", { controller: "none" });
    await request("/surface/input", "POST", { events: [pointer("up", 50, 100)] }, secondHeaders);
    for (let i = 0; i < 100 && !log().includes('["-s","two","shell","input","motionevent","CANCEL"'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log()).toContain('["-s","two","shell","input","motionevent","CANCEL","72","64"]');
    expect(log()).not.toContain('["-s","two","shell","input","motionevent","UP"');
    await request("/surface/input", "POST", { events: [pointer("down", 10, 10), pointer("up", 50, 100)] }, secondHeaders);
    expect(log()).toContain('["-s","two","shell","input","motionevent","UP","360","640"]');
    await request("/surface/input", "POST", { events: [pointer("down", 20, 20)] }, secondHeaders);
    await request("/surface/input", "POST", { events: [{ ...pointer("up", 20, 20), button: -1 }] }, secondHeaders);
    for (let i = 0; i < 100 && !log().includes('"CANCEL","144","128"'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log()).toContain('["-s","two","shell","input","motionevent","CANCEL","144","128"]');
    await request("/surface/input", "POST", { events: [pointer("down", 30, 30)] }, secondHeaders);
    await request("/surface/input", "POST", { events: [{ ...pointer("move", 30, 30), buttons: 0 }] }, secondHeaders);
    for (let i = 0; i < 100 && !log().includes('"CANCEL","216","192"'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log()).toContain('["-s","two","shell","input","motionevent","CANCEL","216","192"]');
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
  test("select accepts only numeric quality modes and passes the exact FFmpeg filter", async () => {
    try {
      let seq = 0;
      for (const quality of [undefined, 1, 2, 3]) {
        const response = await request("/select", "POST", { serial: "one", quality });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ status: "starting", quality: quality ?? 1, source: null });
        seq = await frame(seq, "image/jpeg", quality);
        expect(await (await request("/state")).json()).toMatchObject({ status: "live", quality: quality ?? 1, source: "video" });
        const encoder = commandLog().split("\n").filter((line) => line.startsWith('["ffmpeg",')).at(-1)!;
        const filter = quality === 2 || quality === 3
          ? ["-vf", `scale='max(2,trunc(iw/${quality}/2)*2)':'max(2,trunc(ih/${quality}/2)*2)'`] : [];
        expect(JSON.parse(encoder)).toEqual(["ffmpeg", "-loglevel", "error", "-f", "h264", "-i", "pipe:0",
          ...filter, "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"]);
      }
      const active = await access();
      const encoders = countCommands('["ffmpeg",');
      for (const quality of [null, false, 0, 4, 1.5, "2", [2], { value: 2 }]) {
        expect((await request("/select", "POST", { serial: "one", quality })).status).toBe(400);
      }
      expect(countCommands('["ffmpeg",')).toBe(encoders);
      expect(await access()).toEqual(active);
      expect(await (await request("/state")).json()).toMatchObject({ quality: 3, source: "video" });
    } finally {
      await request("/stop", "POST");
    }
  });
  test("stopped encoder keeps screenshot fallback and lost fallback reports error", async () => {
    writeFileSync(join(dir, "fail"), "");
    writeFileSync(join(dir, "snapshots"), "");
    expect((await request("/select", "POST", { serial: "one" })).status).toBe(200);
    const first = await frame(0, "image/png");
    const second = await frame(first, "image/png");
    expect(second).toBeGreaterThan(first);
    unlinkSync(join(dir, "snapshots"));
    let state: any;
    for (let i = 0; i < 200; i++) {
      state = await (await request("/state")).json();
      if (state.status === "error") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(state.status).toBe("error");
    expect(state.source).toBeNull();
    expect(state.message).toContain("Screen capture failed");
    await expectClear(await request("/surface/frame?after=0"), second);
  });
  test("snapshot fallback keeps the selected logical scale when FFmpeg fails", async () => {
    const paths = ["fail", "snapshots", "matching-snapshot"].map((name) => join(dir, name));
    for (const path of paths) writeFileSync(path, "");
    const snapshot = Buffer.from(png);
    snapshot.writeUInt32BE(100, 16);
    snapshot.writeUInt32BE(200, 20);
    try {
      expect((await request("/select", "POST", { serial: "one", quality: 3 })).status).toBe(200);
      await frame(0, "image/png", 3, snapshot);
      const encoders = countCommands('"png_pipe"');
      await frame(0, "image/png", 3, snapshot);
      await Bun.sleep(1200);
      expect(countCommands('"png_pipe"')).toBe(encoders);
      expect(await (await request("/state")).json()).toMatchObject({ status: "live", quality: 3, source: "snapshots" });
    } finally {
      await request("/stop", "POST");
      for (const path of paths) rmSync(path, { force: true });
    }
  });
  test("snapshot PNG bytes are resized for reduced quality without resizing agent captures", async () => {
    const paths = ["hang", "snapshots", "matching-snapshot", "resize-success"].map((name) => join(dir, name));
    for (const path of paths) writeFileSync(path, "");
    try {
      for (const quality of [2, 3]) {
        expect((await request("/select", "POST", { serial: "one", quality, sessionID: session })).status).toBe(200);
        const response = await liveResponse();
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/png");
        const width = Math.floor(100 / quality / 2) * 2;
        const height = Math.floor(200 / quality / 2) * 2;
        expect(response.headers.get("x-surface-width")).toBe(String(width));
        expect(response.headers.get("x-surface-height")).toBe(String(height));
        const bytes = Buffer.from(await response.arrayBuffer());
        expect(bytes.readUInt32BE(16)).toBe(width);
        expect(bytes.readUInt32BE(20)).toBe(height);
        const agent = await request("/agent/screenshot", "GET", undefined, agentHeaders());
        const original = Buffer.from(await agent.arrayBuffer());
        expect(original.readUInt32BE(16)).toBe(100);
        expect(original.readUInt32BE(20)).toBe(200);
        expect(bytes.length).toBeLessThan(original.length);
      }
      unlinkSync(join(dir, "matching-snapshot"));
      const before = countCommands('"png_pipe"');
      expect((await request("/select", "POST", { serial: "one", quality: 2 })).status).toBe(200);
      const response = await liveResponse();
      expect(Buffer.from(await response.arrayBuffer()).readUInt32BE(16)).toBe(1);
      expect(countCommands('"png_pipe"')).toBe(before);
      expect((await request("/select", "POST", { serial: "one", quality: 1 })).status).toBe(200);
      const full = await liveResponse();
      expect(full.headers.get("x-surface-width")).toBe("1");
      expect(Buffer.from(await full.arrayBuffer()).readUInt32BE(16)).toBe(1);
      expect(countCommands('"png_pipe"')).toBe(before);
    } finally {
      await request("/stop", "POST");
      for (const path of paths) rmSync(path, { force: true });
    }
  });
  test("snapshot invalid resized PNG disables retries, but a larger valid PNG does not", async () => {
    const paths = ["hang", "snapshots", "matching-snapshot", "resize-success", "resize-invalid", "resize-large"]
      .map((name) => join(dir, name));
    for (const path of paths.slice(0, 4)) writeFileSync(path, "");
    try {
      for (const mode of ["resize-invalid", "resize-large"]) {
        writeFileSync(join(dir, mode), "");
        expect((await request("/select", "POST", { serial: "one", quality: 2 })).status).toBe(200);
        const response = await liveResponse();
        const first = Number(response.headers.get("x-surface-seq"));
        expect(response.headers.get("x-surface-width")).toBe("50");
        expect(Buffer.from(await response.arrayBuffer()).readUInt32BE(16)).toBe(100);
        const count = countCommands('"png_pipe"');
        const next = await request(`/surface/frame?after=${first}&wait=2000`);
        expect(next.status).toBe(200);
        expect(countCommands('"png_pipe"')).toBe(mode === "resize-invalid" ? count : count + 1);
        unlinkSync(join(dir, mode));
      }
    } finally {
      await request("/stop", "POST");
      for (const path of paths) rmSync(path, { force: true });
    }
  });
  test("snapshot resize cannot replace newer video or publish after stop", async () => {
    const paths = ["hang", "snapshots", "matching-snapshot", "resize-success", "resize-hold", "jpeg-now"]
      .map((name) => join(dir, name));
    for (const path of paths.slice(0, 5)) writeFileSync(path, "");
    try {
      let count = countCommands('"png_pipe"');
      expect((await request("/select", "POST", { serial: "one", quality: 2 })).status).toBe(200);
      await waitForCommand('"png_pipe"', count);
      writeFileSync(join(dir, "jpeg-now"), "");
      const video = await frame(0, "image/jpeg", 2);
      unlinkSync(join(dir, "resize-hold"));
      await Bun.sleep(150);
      expect((await request(`/surface/frame?after=${video}&wait=10`)).status).toBe(204);
      unlinkSync(join(dir, "jpeg-now"));
      writeFileSync(join(dir, "resize-hold"), "");
      count = countCommands('"png_pipe"');
      expect((await request("/select", "POST", { serial: "one", quality: 2 })).status).toBe(200);
      await waitForCommand('"png_pipe"', count);
      await request("/stop", "POST");
      unlinkSync(join(dir, "resize-hold"));
      await Bun.sleep(150);
      const cleared = await expectClear(await request(`/surface/frame?after=${video}`), video);
      expect((await request(`/surface/frame?after=${cleared}`)).status).toBe(204);
    } finally {
      await request("/stop", "POST");
      for (const path of paths) rmSync(path, { force: true });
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
    expect((await request("/select", "POST", { serial: "one", quality: 3, sessionID: session })).status).toBe(200);
    const first = await frame(0, "image/png", 3, snapshot);
    expect(await (await request("/state")).json()).toMatchObject({ quality: 3, source: "snapshots" });
    const { target } = await access();
    expect((await access()).enabled).toBe(true);
    const headers = agentHeaders();
    const agent = await request("/agent/screenshot", "GET", undefined, headers);
    expect(agent.status).toBe(200);
    expect(agent.headers.get("x-android-width")).toBe("100");
    expect(agent.headers.get("x-android-height")).toBe("200");
    expect(Buffer.from(await agent.arrayBuffer())).toEqual(snapshot);
    const second = await frame(first, "image/png", 3, snapshot);
    expect(second).toBeGreaterThan(first);
    writeFileSync(join(dir, "slow-snapshot"), "");
    const count = () => readFileSync(join(dir, "log"), "utf8").split("\n").filter((line) => line.includes('"screencap"')).length;
    const previous = count();
    for (let i = 0; i < 100 && count() === previous; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(count()).toBeGreaterThan(previous);
    writeFileSync(join(dir, "jpeg-now"), "");
    const video = await frame(second, "image/jpeg", 3);
    expect(await (await request("/state")).json()).toMatchObject({ quality: 3, source: "video" });
    expect(await access()).toEqual({ enabled: true, target, serial: "one" });
    expect(agentHeaders()).toEqual(headers);
    const input = (seq: number, x: number, y: number) => request("/surface/input", "POST",
      { events: [pointer("down", x, y), pointer("up", x, y)] }, { "x-surface-frame-seq": String(seq) });
    const centerUp = '["-s","one","shell","input","motionevent","UP","360","640"]';
    const beforeCenter = countCommands(centerUp);
    expect((await input(first, 16, 33)).status).toBe(200);
    expect((await input(video, 16, 33)).status).toBe(200);
    expect(commandLog()).toContain('["-s","one","shell","input","motionevent","UP","360","640"]');
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect((await request(`/surface/frame?after=${video}&wait=10`)).status).toBe(204);
    writeFileSync(join(dir, "video-exit"), "");
    unlinkSync(join(dir, "slow-snapshot"));
    const resumed = await frame(video, "image/png", 3, snapshot);
    expect(resumed).toBeGreaterThan(video);
    expect(await (await request("/state")).json()).toMatchObject({ status: "live", quality: 3, source: "snapshots" });
    expect(await access()).toEqual({ enabled: true, target, serial: "one" });
    expect(agentHeaders()).toEqual(headers);
    expect((await request("/agent/back", "POST", { target }, headers)).status).toBe(200);
    expect((await input(resumed, 16, 33)).status).toBe(200);
    expect(countCommands(centerUp)).toBe(beforeCenter + 3);
    await request("/stop", "POST");
    for (const name of ["hang", "snapshots", "matching-snapshot", "jpeg-now", "video-exit"]) unlinkSync(join(dir, name));
  });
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
      expect((await request("/select", "POST", { serial: "one", sessionID })).status).toBe(400);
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
    for (const manual of [{ serial: "one", sessionID: null }, { serial: "one" }]) {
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
      expect((await selectOwner()).status).toBe(200);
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
      expect((await selectOwner()).status).toBe(200);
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
    const jpegNow = join(dir, "jpeg-now");
    const replacement = join(dir, "replacement");
    const hold = join(dir, "hold-scan");
    const disabled = { enabled: false, target: null, serial: null };
    try {
      writeFileSync(hang, "");
      for (const frameDuringScan of [false, true]) {
        expect((await selectOwner()).status).toBe(200);
        writeFileSync(replacement, "");
        writeFileSync(hold, "");
        const before = countCommands('["devices","-l"]');
        const scan = request("/state");
        await waitForCommand('["devices","-l"]', before);
        if (frameDuringScan) {
          writeFileSync(jpegNow, "");
          await frame();
          expect((await access()).enabled).toBe(true);
          expect(existsSync(descriptor(session))).toBe(true);
        }
        unlinkSync(hold);
        expect((await scan).status).toBe(200);
        if (!frameDuringScan) {
          writeFileSync(jpegNow, "");
          await frame();
        }
        expect(await access()).toEqual(disabled);
        expect(existsSync(descriptor(session))).toBe(false);
        unlinkSync(replacement);
        expect((await request("/state")).status).toBe(200);
        expect(await access()).toEqual(disabled);
        unlinkSync(jpegNow);
      }
    } finally {
      for (const path of [hang, jpegNow, replacement, hold]) rmSync(path, { force: true });
      await request("/stop", "POST");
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
    unlinkSync(join(dir, "ffmpeg"));
    expect((await request("/select", "POST", { serial: "one" })).status).toBe(200);
    let state: any;
    for (let i = 0; i < 700; i++) {
      state = await (await request("/state")).json();
      if (state.status === "error") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(state.status).toBe("error");
    expect(state.message).toContain("FFmpeg not found");
    expect(state.message).toContain("PATH");
  }, 16000);
});
