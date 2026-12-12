import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aXkAAAAASUVORK5CYII=";
const clearPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQUFAAAADEAGEplfmwAAAAAElFTkSuQmCC";
const sessionID = "sesIntegration";
const otherSessionID = "sesOther";
const hostHeaders = { authorization: "Bearer integration-host-token", "content-type": "application/json" };
let dir, home, service, base;

async function request(path, method = "GET", body) {
  return fetch(base + path, { method, headers: hostHeaders, body: body === undefined ? undefined : JSON.stringify(body) });
}

const launchInput = { apkPath: "build/outputs/demo.apk" };
const installInput = { ...launchInput, avd: "Fixture_API_35" };
const fixture = (name) => join(dir, name);
const apkDir = () => fixture("build/outputs");
const fixtureApk = () => fixture(launchInput.apkPath);
const bind = (directory = dir) => request("/simulator/bind", "POST", { sessionID, directory });
const simulator = async () => (await request("/simulator")).json();
const access = async (id = sessionID) => (await request(`/agent-access?sessionID=${id}`)).json();
async function clearFrame(after) {
  const frame = await request(`/surface/frame?after=${after}&wait=2000`);
  expect(frame.status).toBe(200);
  expect(Buffer.from(await frame.arrayBuffer()).toString("base64")).toBe(clearPng);
  const seq = Number(frame.headers.get("x-surface-seq"));
  expect(seq).toBeGreaterThan(Number(after));
  return seq;
}
async function liveFrame(after = 0) {
  return until(async () => {
    const frame = await request(`/surface/frame?after=${after}&wait=2000`);
    const data = Buffer.from(await frame.arrayBuffer()).toString("base64");
    if (data === clearPng) { after = Number(frame.headers.get("x-surface-seq")); return null; }
    if (!data) return null;
    expect(data).toBe(png);
    return Number(frame.headers.get("x-surface-seq"));
  });
}
async function until(check) {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result) return result;
    await Bun.sleep(25);
  }
  throw new Error(`Fixture condition did not resolve: ${JSON.stringify(await simulator())}`);
}

// The plugin runs in a separate process so os.homedir() sees only the temporary HOME.
async function pluginRun(mode, owner = sessionID, other = otherSessionID, directory = dir, { sessions, calls, swap, deny } = {}) {
  const script = `
    import plugin from ${JSON.stringify(pathToFileURL(join(import.meta.dir, "index.js")).href)};
    const tools = {};
    const sessions = ${JSON.stringify(sessions)};
    await plugin.setup({
      session: {get: async ({sessionID}) => sessions ? {data: sessions[sessionID]} :
        sessionID === ${JSON.stringify(owner)} ? {id: sessionID, location: {directory: ${JSON.stringify(directory)}}} : undefined},
      permission: {assert: async ({action}) => {
        if (action !== "android_devices_launch" && action !== "android_devices_install") throw new Error("bad permission");
        if (${!!deny}) throw new Error("permission denied");
        if (${!!swap}) {
          const { writeFileSync } = await import("node:fs");
          writeFileSync(${JSON.stringify(fixture("log.avd-replacement"))}, "");
        }
      }},
      tool:{transform: async fn => fn({add: t => {tools[t.name] = t}})},
    });
    const call = (name, input, sessionID) => tools["android_devices_" + name].execute(input, {sessionID, agent: "build", messageID: "msg_fixture", id: "call_1", signal: new AbortController().signal});
    if (process.env.RUN_MODE === "calls") {
      const results = [];
      for (const [name, input, sessionID] of ${JSON.stringify(calls)}) {
        try { results.push((await call(name, input, sessionID)).content); }
        catch (error) { results.push({error: error.message}); }
      }
      console.log(JSON.stringify(results));
    } else if (process.env.RUN_MODE === "launch") {
      const result = await call("launch", ${JSON.stringify(launchInput)}, ${JSON.stringify(owner)});
      let screenDenied = false;
      try { await call("screenshot", {}, ${JSON.stringify(owner)}); } catch { screenDenied = true; }
      console.log(JSON.stringify({ result, screenDenied }));
    } else if (process.env.RUN_MODE === "denied") {
      try { await call("screenshot", {}, ${JSON.stringify(owner)}); throw new Error("unexpected success"); }
      catch (e) { if (e.message === "unexpected success") throw e; console.log(JSON.stringify({denied: true})); }
    } else {
      const result = await call("screenshot", {}, ${JSON.stringify(owner)});
      const meta = JSON.parse(result.content[0].text.slice(result.content[0].text.indexOf("{")));
      const tap = await call("tap", {...meta, x: 0.5, y: 0.5}, ${JSON.stringify(owner)});
      const elementTap = await call("tap_element", {target: meta.target, by: "resource-id", value: "app:id/open"}, ${JSON.stringify(owner)});
      let otherDenied = false;
      try { await call("screenshot", {}, ${JSON.stringify(other)}); } catch { otherDenied = true; }
      let otherTapDenied = false;
      try { await call("tap", {...meta, x: 0.5, y: 0.5}, ${JSON.stringify(other)}); } catch { otherTapDenied = true; }
      console.log(JSON.stringify({result, meta, tap, elementTap, otherDenied, otherTapDenied}));
    }
  `;
  const child = Bun.spawn([process.execPath, "-e", script], {
    env: { ...process.env, HOME: home, RUN_MODE: mode },
    stdout: "pipe", stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`Plugin subprocess failed: ${stderr}`);
  return JSON.parse(stdout);
}

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "android-plugin-integration-")));
  home = join(dir, "home");
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(dir, "adb"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(args) + "\\n");
const has = name => fs.existsSync(process.env.TEST_LOG + "." + name);
if (args[0] === "devices") {
  console.log("List of devices attached\\none device model:Test_Phone transport_id:7");
  console.log("emulator-5556 offline transport_id:39");
  if (has("avd")) console.log("emulator-5558 device model:Fixture_Phone transport_id:" + (has("avd-replacement") ? "52" : "51"));
  if (has("online")) console.log("emulator-5554 device " + (has("future-product") ? "product:simulator_future model:Future_Model" : "product:simulator_phone model:Compose_Preview_Simulator") +
    " device:simulator transport_id:" + (has("replacement") ? "42" : has("reuse") ? "39" : "41"));
}
else if (args.join(" ") === "-t 41 shell input motionevent") {
  console.error("input motionevent is not supported");
  process.exit(127);
}
else if (args.includes("getprop")) console.log("Fixture_API_35");
else if (args.includes("get-current-user")) console.log("0");
else if (args.includes("install")) {
  fs.writeFileSync(process.env.TEST_LOG + ".install", JSON.stringify({ argv: args, bytes: fs.readFileSync(args.at(-1), "utf8") }));
  console.log("Success");
}
else if (args.includes("resolve-activity")) console.log(has("missing-launcher") ? "No activity found" :
  (has("nested-launcher") ? "priority=5 preferredOrder=0\\n" : "priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\\n") +
  (has("foreign-launcher") ? "com.other.app" : args.at(-1)) + (has("nested-launcher") ? "/.Outer$Launcher" : "/.Launcher"));
else if (args.includes("am")) console.log("Starting: Intent { cmp=" + args.at(-1) + " }");
else if (args.includes("wm")) console.log("Physical size: 720x1280");
else if (args.join(" ") === "-t 41 shell settings get system show_touches") {
  console.log(has("show-touches") ? fs.readFileSync(process.env.TEST_LOG + ".show-touches", "utf8") : "null");
}
else if (args.length === 8 && args.slice(0, -1).join(" ") === "-t 41 shell settings put system show_touches" &&
    (args[7] === "0" || args[7] === "1")) {
  if (!has("ignore-show-touches")) fs.writeFileSync(process.env.TEST_LOG + ".show-touches", args[7]);
  if (has("replace-after-show-touches")) fs.writeFileSync(process.env.TEST_LOG + ".replacement", "");
}
else if (args.includes("uiautomator")) {
  const output = () => console.log(has("dump") ? fs.readFileSync(process.env.TEST_LOG + ".dump", "utf8") :
    JSON.stringify({nodes: [{cls: "android.view.View", text: "Open", resourceId: "app:id/open",
      desc: "Open screen", bounds: [100,200,140,260], flags: ["clickable", "longClickable", "editable", "focused"]}]}));
  if (has("hold-dump")) {
    const timer = setInterval(() => { if (!has("hold-dump")) { clearInterval(timer); output(); } }, 10);
  } else output();
}
else if (args.includes("screencap")) {
  const output = () => process.stdout.write(Buffer.from("${png}", "base64"));
  if (args[1] === "41" && has("hold-capture")) {
    fs.writeFileSync(process.env.TEST_LOG + ".capturing", "");
    const timer = setInterval(() => { if (!has("hold-capture")) { clearInterval(timer); output(); } }, 10);
  } else output();
}
else if (args.includes("screenrecord")) process.exit(1);
`, { mode: 0o755 });
  writeFileSync(fixture("android-simulator"), `#!${process.execPath}
const fs = require("node:fs");
const log = process.env.TEST_LOG;
const has = name => fs.existsSync(log + "." + name);
const argv = process.argv.slice(2);
const blank = argv[0] === "--headless";
const formFactor = blank ? argv[argv.indexOf("--form-factor") + 1] : "phone";
const native = has("native-control");
const nativeLog = value => { if (native) fs.appendFileSync(log + ".native-log", JSON.stringify(value) + "\\n"); };
fs.writeFileSync(log + ".started", JSON.stringify({
  pid: process.pid, argv, cwd: process.cwd(), ...(blank ? {} : { bytes: fs.readFileSync(argv[0], "utf8") }),
  leaked: Object.keys(process.env).filter(key => /^(OPENCHAMBER|OPENCODE)_/.test(key)),
}));
if (has("diagnostic")) {
  const mode = fs.readFileSync(log + ".diagnostic", "utf8");
  const text = mode === "java" ? "compose-preview android-simulator: the simulator needs Java 21+" :
    mode === "sdk" ? "compose-preview android-simulator: needs an Android SDK platform's android.jar" :
    mode === "java-home" ? "ERROR: JAVA_HOME is set to an invalid directory: " :
    mode === "java-path" ? "ERROR: JAVA_HOME is not set and no 'java' command could be found in your PATH." : "unrelated failure";
  fs.writeSync(2, text.slice(0, 17));
  fs.writeSync(2, text.slice(17) + " /sensitive/fake-path\\n");
  process.exit(mode === "other" ? 23 : 1);
}
const stop = () => {
  nativeLog({ op: "EOF" });
  fs.rmSync(log + ".online", { force: true });
  fs.appendFileSync(log + ".stopped", "EOF\\n");
  process.exit(0);
};
process.stdin.resume();
if (has("control-status") || has("old-control") || native) {
  let active = null;
  const untilReleased = (marker, fn) => {
    if (!has(marker)) return fn();
    const timer = setInterval(() => { if (!has(marker)) { clearInterval(timer); fn(); } }, 10);
  };
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, cmd, op, path, format, fps, maxSeconds } = JSON.parse(line);
    if (typeof id !== "string" || !id.startsWith("android-devices-") || cmd !== "screenrecord") return;
    nativeLog({ op, path, format, fps, maxSeconds });
    const reply = result => JSON.stringify({ id, ok: true, result });
    if (op === "status") {
      fs.writeFileSync(log + ".control-probed", id);
      const current = has("native-foreign") ? "/sensitive/competing.mp4" : active;
      console.log(has("old-control") ? JSON.stringify({ id, ok: false, error: "raw unsupported command" })
        : reply(current ? { state: "recording", format: "mp4", path: current } : { state: "idle" }));
    } else if (native && op === "start" && format === "mp4" && fps === 15 && maxSeconds === 600) {
      active = path;
      const bytes = Buffer.from("000000186674797069736f6d0000020069736f6d61766331000000086d646174", "hex");
      fs.writeFileSync(path, has("native-invalid-file") ? "not an MP4" : bytes);
      untilReleased("native-hold-start", () => {
        const started = reply({ state: "recording", format, path });
        if (has("native-auto")) {
          active = null;
          const event = JSON.stringify({ event: "screenrecord", state: "stopped", format, path });
          process.stdout.write(started + "\\n" + event + "\\n" + event + "\\n");
        } else console.log(started);
      });
    } else if (native && op === "stop" && active) {
      const path = active;
      active = null;
      untilReleased("native-hold-stop", () => console.log(reply({ state: "stopped", format: "mp4", path })));
    }
  });
}
if (has("ignore-eof")) {
  const keepAlive = setInterval(() => {}, 1000);
  process.on("SIGTERM", () => {
    clearInterval(keepAlive);
    fs.rmSync(log + ".online", { force: true });
    fs.appendFileSync(log + ".stopped", "SIGTERM\\n");
    process.exit(0);
  });
} else process.stdin.on("end", stop);
const timer = setInterval(() => {
  if (has("hold")) return;
  clearInterval(timer);
  const consolePort = has("collision") ? 5556 : 5554;
  if (!has("collision")) fs.writeFileSync(log + ".online", "");
  const device = { event: "device", serial: "emulator-" + consolePort, consolePort, adbPort: consolePort + 1,
    formFactor: has("wrong-form-factor") ? "wrong" : formFactor };
  if (blank) {
    console.log(JSON.stringify(device));
    return;
  }
  const installed = has("install-fail") ? { event: "installFailed", apk: "/sensitive", error: "raw-error" } :
    { event: "installed", package: has("wrong-package") ? "com.example;invalid" : "com.example.demo" };
  if (!has("hold-install")) console.log(JSON.stringify(device) + "\\n" + JSON.stringify(installed));
  else {
    console.log(JSON.stringify(device));
    const wait = setInterval(() => {
      if (has("hold-install")) return;
      clearInterval(wait);
      console.log(JSON.stringify(installed));
    }, 25);
  }
}, 25);
`, { mode: 0o755 });
  writeFileSync(join(dir, "android"), `#!${process.execPath}
const args = process.argv.slice(2);
console.log(JSON.stringify(args.includes("--flat") && args.includes("--full")
  ? [{text: "Open", "resource-id": "app:id/open", interactions: ["CLICKABLE"], bounds: "[100,200][140,260]"}]
  : {activities: []}));
`, { mode: 0o755 });
  const listener = createServer();
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  base = `http://127.0.0.1:${port}`;
  const bundlePath = process.env.ANDROID_DEVICES_TEST_BUNDLE_PATH;
  const bundled = !!bundlePath || process.env.ANDROID_DEVICES_TEST_BUNDLE === "1";
  if (bundled) {
    const node = Bun.which("node");
    if (!node) throw new Error("node not found");
    symlinkSync(node, join(dir, "node"));
  }
  service = spawn(bundled ? "node" : process.execPath, [bundlePath ?? join(import.meta.dir, "../service", bundled ? "main.js" : "main.ts")], {
    env: { ...process.env, PATH: dir, HOME: home, TEST_LOG: join(dir, "log"), OPENCHAMBER_SERVICE_PORT: String(port), OPENCHAMBER_SERVICE_TOKEN: "integration-host-token" },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await request("/health")).ok) return; } catch {}
    await Bun.sleep(20);
  }
  throw new Error("service did not start");
});

afterAll(async () => {
  if (service && service.exitCode === null && service.signalCode === null) {
    const closed = new Promise((resolve) => service.once("close", resolve));
    service.kill();
    await closed;
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("plugin and service share screenshot, taps and per-chat access wire protocol", async () => {
  const idleFrame = await clearFrame(0);
  expect((await request("/select", "POST", { serial: "one", transportID: "7", sessionID })).status).toBe(200);
  const frame = await request(`/surface/frame?after=${idleFrame}&wait=2000`);
  expect(frame.status).toBe(200);
  expect(frame.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await frame.arrayBuffer()).toString("base64")).toBe(png);
  const access = await (await request(`/agent-access?sessionID=${sessionID}`)).json();
  expect(access.enabled).toBe(true);
  expect(typeof access.target).toBe("string");
  const descriptor = JSON.parse(readFileSync(join(home, ".openchamber-android-devices", `${sessionID}.json`), "utf8"));

  const { result, meta, tap, elementTap, otherDenied, otherTapDenied } = await pluginRun("read");
  expect(meta).toEqual({ target: access.target, width: 1, height: 1 });
  expect(result.content[1]).toEqual({ type: "file", uri: `data:image/png;base64,${png}`, mime: "image/png", name: "android-screen.png" });
  expect(JSON.parse(tap.content)).toEqual({ ok: true });
  expect(JSON.parse(elementTap.content)).toEqual({ ok: true });
  expect(otherDenied).toBe(true);
  expect(otherTapDenied).toBe(true);
  const borrowed = await fetch(`${base}/agent/screenshot`, { headers: { authorization: `Bearer ${descriptor.token}`, "x-android-session": otherSessionID } });
  expect(borrowed.ok).toBe(false);
  expect(readFileSync(join(dir, "log"), "utf8")).toContain('["-t","7","shell","input","tap","360","640"]');
  expect(readFileSync(join(dir, "log"), "utf8")).toContain('["-t","7","shell","input","tap","120","230"]');

  expect((await request("/select", "POST", { serial: "one", transportID: "7", sessionID: otherSessionID })).status).toBe(200);
  await liveFrame();
  const nextAccess = await (await request(`/agent-access?sessionID=${otherSessionID}`)).json();
  expect(nextAccess.enabled).toBe(true);
  expect(nextAccess.target).not.toBe(access.target);
  expect(await pluginRun("denied")).toEqual({ denied: true });
  const stale = await fetch(`${base}/agent/screenshot`, { headers: { authorization: `Bearer ${descriptor.token}`, "x-android-session": sessionID } });
  expect(stale.ok).toBe(false);
  const next = await pluginRun("read", otherSessionID, sessionID);
  expect(next.meta.target).toBe(nextAccess.target);
  expect(next.otherDenied).toBe(true);
  expect(next.otherTapDenied).toBe(true);

  expect((await request("/stop", "POST")).status).toBe(200);
  expect(await pluginRun("denied", otherSessionID)).toEqual({ denied: true });
}, 20000);

test("verified descendants share a child owner's mirror but not observations, human control or launch authorization", async () => {
  const owner = otherSessionID;
  const child = "sesChild";
  const nested = "sesNested";
  const sibling = "sesSibling";
  const unrelated = "sesUnrelated";
  const malformed = "sesMalformed";
  const mismatched = "sesMismatched";
  const orphan = "sesOrphan";
  const cycleA = "sesCycleA";
  const cycleB = "sesCycleB";
  const sessions = {
    [sessionID]: { id: sessionID, location: { directory: dir } },
    [owner]: { id: owner, parentID: sessionID, location: { directory: dir } },
    [child]: { id: child, parentID: owner, location: { directory: home } },
    [nested]: { id: nested, parentID: child, location: { directory: home } },
    [sibling]: { id: sibling, parentID: sessionID, location: { directory: dir } },
    [unrelated]: { id: unrelated, location: { directory: dir } },
    [malformed]: { id: malformed, parentID: "ses/invalid" },
    [mismatched]: { id: unrelated, parentID: owner },
    [orphan]: { id: orphan, parentID: "sesMissing" },
    [cycleA]: { id: cycleA, parentID: cycleB },
    [cycleB]: { id: cycleB, parentID: cycleA },
  };
  const run = (calls) => pluginRun("calls", owner, sibling, dir, { sessions, calls });
  const disabled = { error: expect.stringContaining("Start or restart the device display") };
  const readFirst = { error: expect.stringContaining("Read the device screen before sending input") };
  expect((await request("/select", "POST", { serial: "one", transportID: "7", sessionID: owner })).status).toBe(200);
  await liveFrame();
  const { target } = await access(owner);
  const back = { target };
  const tap = { target, width: 1, height: 1, x: 0.5, y: 0.5 };
  const deniedCallers = [sessionID, sibling, unrelated, malformed, mismatched, orphan, cycleA];
  const [childLayout, ownerUnobserved, nestedUnobserved, childInput, nestedScreenshot, nestedInput, ownerLayout, ownerInput, ...denied] = await run([
    ["layout", {}, child], ["back", back, owner], ["tap", tap, nested], ["tap", tap, child],
    ["screenshot", {}, nested], ["tap", tap, nested], ["layout", {}, owner], ["back", back, owner],
    ...deniedCallers.map((id) => ["screenshot", {}, id]),
  ]);
  expect(JSON.parse(childLayout)).toMatchObject({ target, width: 1, height: 1 });
  expect(ownerUnobserved).toEqual(readFirst);
  expect(nestedUnobserved).toEqual(readFirst);
  expect(nestedScreenshot[1]).toMatchObject({ mime: "image/png" });
  expect(JSON.parse(ownerLayout)).toMatchObject({ target });
  for (const input of [childInput, nestedInput, ownerInput]) expect(JSON.parse(input)).toEqual({ ok: true });
  expect(denied).toEqual(deniedCallers.map(() => disabled));
  expect((await access(child)).enabled).toBe(false);
  expect(existsSync(join(home, ".openchamber-android-devices", `${child}.json`))).toBe(false);
  expect(existsSync(join(home, ".openchamber-android-devices", `${nested}.json`))).toBe(false);

  const descriptor = JSON.parse(readFileSync(join(home, ".openchamber-android-devices", `${owner}.json`), "utf8"));
  const callerRequest = (caller) => fetch(`${base}/agent/layout`, { headers: {
    authorization: `Bearer ${descriptor.token}`, "x-android-session": owner, "x-android-caller": caller,
  } });
  expect((await callerRequest("ses/invalid")).status).toBe(401);
  expect((await request("/simulator/bind", "POST", { sessionID: owner, directory: dir })).status).toBe(200);
  expect(await run([["launch", launchInput, child], ["install", installInput, child]])).toEqual([
    { error: expect.stringContaining("Open the Android Devices panel in this chat") },
    { error: expect.stringContaining("Open the Android Devices panel in this chat") },
  ]);
  expect((await simulator()).status).toBe("idle");

  expect((await request("/surface/control", "POST", { controller: "user", viewer: "test" })).status).toBe(200);
  const [humanLayout, blockedInput] = await run([["layout", {}, nested], ["back", back, nested]]);
  expect(JSON.parse(humanLayout)).toMatchObject({ target });
  expect(blockedInput).toEqual({ error: expect.stringContaining("(409)") });
  expect((await request("/surface/control", "POST", { controller: "none" })).status).toBe(200);
  expect(await run([["back", back, nested]])).toEqual([JSON.stringify({ ok: true })]);

  expect((await request("/select", "POST", { serial: "one", transportID: "7", sessionID: owner })).status).toBe(200);
  await liveFrame();
  const newTarget = (await access(owner)).target;
  expect(newTarget).not.toBe(target);
  expect((await callerRequest(nested)).status).toBe(401);
  const [unobservedAgain, layout, staleInput] = await run([["back", { target: newTarget }, nested], ["layout", {}, nested], ["back", back, nested]]);
  expect(unobservedAgain).toEqual(readFirst);
  expect(JSON.parse(layout)).toMatchObject({ target: newTarget });
  expect(staleInput).toEqual({ error: expect.stringContaining("(409)") });
  expect((await request("/stop", "POST")).status).toBe(200);
  expect(await run([["layout", {}, nested]])).toEqual([disabled]);
}, 20_000);

test("launch binding, mirror access, cadence and process cleanup", async () => {
  const log = () => readFileSync(fixture("log"), "utf8");
  const marker = (name) => fixture(`log.${name}`);
  const resource = await bind();
  expect(resource.status).toBe(200);
  expect(await resource.json()).toEqual({ status: "idle", runID: null, serial: null, message: null, available: true });
  expect((await access()).enabled).toBe(false);
  const launchDescriptor = join(home, ".openchamber-android-devices-launch", `${sessionID}.json`);
  expect(statSync(launchDescriptor).mode & 0o777).toBe(0o600);
  const { token } = JSON.parse(readFileSync(launchDescriptor, "utf8"));
  expect((await bind()).status).toBe(200);
  expect(JSON.parse(readFileSync(launchDescriptor, "utf8")).token).toBe(token);
  const agent = (path, method = "GET", body, id = sessionID, cwd = dir) => fetch(base + path, {
    method, headers: {
      authorization: `Bearer ${token}`, "x-android-session": id, "content-type": "application/json",
      "x-android-directory": Buffer.from(cwd).toString("base64url"),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const launch = () => agent("/agent/launch", "POST", launchInput);
  expect((await request("/agent/launch", "POST", launchInput)).status).toBe(401);
  expect((await agent("/agent/launch", "POST", launchInput, otherSessionID)).status).toBe(401);
  expect((await agent("/simulator/stop", "POST", {})).status).toBe(401);
  expect((await agent("/agent/screenshot")).status).toBe(401);
  expect((await agent("/agent/launch", "POST", launchInput, sessionID, home)).status).toBe(403);
  await expect(pluginRun("launch", sessionID, otherSessionID, home)).rejects.toThrow("does not match the current chat directory");
  expect((await agent("/agent/launch", "POST", { ...launchInput, apk: "/any.apk" })).status).toBe(400);
  const rejectedApk = async (message) => {
    expect((await launch()).status).toBe(202);
    await until(async () => (await simulator()).status === "error");
    expect((await simulator()).message).toContain(message);
  };
  await rejectedApk("Could not stage APK");
  expect(existsSync(marker("started"))).toBe(false);

  mkdirSync(apkDir(), { recursive: true });
  const apk = fixtureApk();
  symlinkSync("/etc/hosts", apk);
  await rejectedApk("symbolic link");
  rmSync(apk);
  mkdirSync(apk);
  await rejectedApk("regular file");
  rmSync(apk, { recursive: true });
  writeFileSync(apk, "fake fixture");
  expect((await request("/select", "POST", { serial: "one", transportID: "7", sessionID })).status).toBe(200);
  await liveFrame();
  const mirrorToken = JSON.parse(readFileSync(join(home, ".openchamber-android-devices", `${sessionID}.json`), "utf8")).token;
  expect(mirrorToken).not.toBe(token);
  expect((await fetch(`${base}/agent/launch`, {
    method: "POST", headers: { authorization: `Bearer ${mirrorToken}`, "x-android-session": sessionID }, body: JSON.stringify(launchInput),
  })).status).toBe(401);
  expect((await launch()).status).toBe(409);
  expect((await request("/stop", "POST")).status).toBe(200);

  writeFileSync(marker("hold-install"), "");
  const result = await pluginRun("launch");
  expect(result.result.content).toContain("launch accepted");
  expect(result.screenDenied).toBe(true);
  const started = await until(() => existsSync(marker("started")) && JSON.parse(readFileSync(marker("started"), "utf8")));
  const stagedApk = started.argv[0];
  expect(stagedApk).not.toBe(apk);
  expect(started).toMatchObject({
    cwd: dir, argv: [stagedApk, "--headless", "--adb", "--control", "stdio", "--network", "offline"],
    bytes: "fake fixture", leaked: [],
  });
  await until(async () => (await simulator()).serial === "emulator-5554");
  const pending = await simulator();
  expect(pending).toMatchObject({ status: "starting" });
  expect((await access()).enabled).toBe(false);
  expect(typeof pending.runID).toBe("string");
  expect(log()).not.toContain('"-t","41","shell","am"');
  expect((await launch()).status).toBe(409);
  expect((await request("/simulator/bind", "POST", { sessionID: otherSessionID, directory: home })).status).toBe(200);
  expect((await request("/simulator/stop", "POST", { runID: "stale" })).status).toBe(409);
  expect(await simulator()).toMatchObject({ runID: pending.runID, status: "starting" });
  rmSync(marker("hold-install"));
  await until(async () => (await simulator()).status === "running");
  expect(await simulator()).toEqual({ runID: pending.runID, status: "running", serial: "emulator-5554", message: null, available: true });
  expect((await (await request("/state")).json()).devices).toEqual([
    { serial: "one", label: "Test Phone (one)", transportID: "7" },
    { serial: "emulator-5554", label: "Android Simulator (emulator-5554)", transportID: "41" },
  ]);
  expect(existsSync(stagedApk)).toBe(true);
  expect(log()).toContain('["-t","41","shell","pm","resolve-activity","--brief","com.example.demo"]');
  expect(log()).toContain('["-t","41","shell","am","start","-n","com.example.demo/.Launcher"]');
  expect((await bind(home)).status).toBe(200);
  expect((await launch()).status).toBe(401);
  await expect(pluginRun("launch")).rejects.toThrow("does not match the current chat directory");
  const seq = await liveFrame();
  const tick = performance.now();
  expect(await liveFrame(seq)).toBeGreaterThan(seq);
  expect(performance.now() - tick).toBeLessThan(1000);
  const owner = await access();
  expect(owner.enabled).toBe(true);
  expect((await access(otherSessionID)).enabled).toBe(false);
  const ownerToken = () => JSON.parse(readFileSync(join(home, ".openchamber-android-devices", `${sessionID}.json`), "utf8")).token;
  const ownerCall = (path, method = "GET", body, id = sessionID) => fetch(`${base}/agent/${path}`, {
    method, headers: { authorization: `Bearer ${ownerToken()}`, "x-android-session": id, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const observation = await ownerCall("screenshot");
  expect(observation.status).toBe(200);
  await observation.arrayBuffer();
  expect((await ownerCall("screenshot", "GET", undefined, otherSessionID)).status).toBe(401);
  const layoutResponse = await ownerCall("layout");
  expect(layoutResponse.status).toBe(200);
  expect(await layoutResponse.json()).toEqual({ target: owner.target, width: 1, height: 1, layout: [{
    class: "android.view.View", text: "Open", "resource-id": "app:id/open", "content-desc": "Open screen",
    bounds: "[100,200][140,260]", interactions: ["CLICKABLE", "LONG_CLICKABLE", "EDITABLE"], state: ["FOCUSED"],
  }] });
  const tapElement = (by, value) => ownerCall("tap-element", "POST", { target: owner.target, by, value });
  expect((await tapElement("text", "Open")).status).toBe(200);
  expect((await tapElement("resource-id", "app:id/open")).status).toBe(200);
  const taps = () => log().split("\n").filter((line) => line === '["-t","41","shell","input","tap","120","230"]').length;
  expect(taps()).toBe(2);
  const node = { cls: "android.view.View", text: "Open", bounds: [100, 200, 140, 260], flags: ["clickable"] };
  writeFileSync(marker("dump"), JSON.stringify({ nodes: [node, node] }));
  expect((await tapElement("text", "Open")).status).toBe(422);
  expect(taps()).toBe(2);
  for (const invalid of ["private invalid dump", JSON.stringify({ nodes: [node, { ...node, bounds: [0, 1, "bad", 4] }] })]) {
    writeFileSync(marker("dump"), invalid);
    const failure = await ownerCall("layout");
    expect(failure.status).toBe(502);
    expect(await failure.json()).toEqual({ message: "Simulator ADB did not return a valid flat layout." });
    expect((await tapElement("text", "Open")).status).toBe(502);
    expect(taps()).toBe(2);
  }
  rmSync(marker("dump"));
  expect(log()).toContain('["-t","41","shell","uiautomator","dump"]');
  expect((await request("/surface/control", "POST", { controller: "user", viewer: "test" })).status).toBe(200);
  expect((await ownerCall("back", "POST", { target: owner.target })).status).toBe(409);
  expect((await request("/surface/control", "POST", { controller: "none" })).status).toBe(200);
  expect((await request("/navigation", "POST", { serial: "emulator-5554", action: "back" })).status).toBe(200);
  const pointer = (action, x, y) => ({
    type: "pointer", action, x, y, button: 0, buttons: action === "down" ? 1 : 0,
    modifiers: { alt: false, ctrl: false, meta: false, shift: false },
  });
  const input = (events) => fetch(`${base}/surface/input`, {
    method: "POST", headers: { ...hostHeaders, "x-surface-frame-seq": String(seq), "x-surface-viewer": "test" },
    body: JSON.stringify({ events }),
  });
  expect((await input([pointer("down", 0, 0), pointer("up", 0, 0)])).status).toBe(200);
  expect((await input([pointer("down", 0, 0), pointer("up", 1, 1)])).status).toBe(200);
  expect(log()).toContain('["-t","41","exec-out","screencap","-p"]');
  expect(log()).toContain('["-t","41","shell","input","keyevent","KEYCODE_BACK"]');
  expect(log()).toContain('["-t","41","shell","input","tap","0","0"]');
  expect(log()).toContain('["-t","41","shell","input","swipe","0","0","719","1279",');
  expect((await request("/stop", "POST")).status).toBe(200);
  const blank = await clearFrame(seq);
  expect((await access()).enabled).toBe(false);
  expect(await simulator()).toMatchObject({ status: "running" });
  expect(existsSync(marker("online"))).toBe(true);
  const logBeforeStaleSelection = log().length;
  for (const transportID of [null, "42"]) {
    expect((await request("/select", "POST", { serial: "emulator-5554", transportID, sessionID: otherSessionID })).status).toBe(409);
  }
  expect(log().slice(logBeforeStaleSelection)).not.toMatch(/"wm"|"screencap"|"screenrecord"/);
  expect((await access()).enabled).toBe(false);
  expect((await access(otherSessionID)).enabled).toBe(false);
  expect((await request("/select", "POST", { serial: "emulator-5554", transportID: "41", sessionID: otherSessionID })).status).toBe(200);
  const remirror = await liveFrame(blank);
  expect(remirror).toBeGreaterThan(blank);
  expect(await access()).toMatchObject({ enabled: true });
  expect((await access()).target).not.toBe(owner.target);
  expect((await access(otherSessionID)).enabled).toBe(false);
  writeFileSync(marker("hold-dump"), "");
  const dumpCount = log().split('"uiautomator"').length;
  const reading = ownerCall("layout");
  await until(() => log().split('"uiautomator"').length > dumpCount);
  writeFileSync(marker("hold-capture"), "");
  await until(() => existsSync(marker("capturing")));
  const lastGood = await liveFrame();
  writeFileSync(marker("replacement"), "");
  rmSync(marker("hold-dump"));
  const rejected = await reading;
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).not.toHaveProperty("layout");
  rmSync(marker("hold-capture"));
  const lost = await clearFrame(lastGood);
  expect(lost).toBe(lastGood + 1);
  expect((await request("/navigation", "POST", { serial: "emulator-5554", action: "back" })).status).toBe(409);
  expect((await access()).enabled).toBe(false);
  expect((await request("/select", "POST", { serial: "emulator-5554", transportID: "41" })).status).toBe(409);
  rmSync(marker("replacement"));
  expect((await request("/select", "POST", { serial: "emulator-5554", transportID: "41" })).status).toBe(200);
  const beforePower = await liveFrame(lost);
  expect((await request("/simulator/stop", "POST", { runID: pending.runID })).status).toBe(200);
  const poweredOff = await clearFrame(beforePower);
  expect((await request(`/surface/frame?after=${poweredOff}`)).status).toBe(204);
  expect((await access()).enabled).toBe(false);
  expect(await simulator()).toMatchObject({ runID: null, status: "idle" });
  expect((await request("/simulator/stop", "POST", { runID: pending.runID })).status).toBe(409);
  expect(readFileSync(marker("stopped"), "utf8")).toBe("EOF\n");
  expect(() => process.kill(started.pid, 0)).toThrow();
  expect(log()).not.toMatch(/"-s","emulator-|"-t","(?:39|42)"|kill-server|"motionevent"/);
  expect((await launch()).status).toBe(401);
}, 20_000);

test("install requires a direct binding and permission, rechecks transport and stages the APK", async () => {
  mkdirSync(apkDir(), { recursive: true });
  writeFileSync(fixtureApk(), "install fixture");
  expect((await bind()).status).toBe(200);
  const marker = (name) => fixture(`log.${name}`);
  const installCalls = [["install", installInput, sessionID]];
  const run = (options = {}) => pluginRun("calls", sessionID, otherSessionID, dir, { calls: installCalls, ...options });
  const targetRequest = { avd: installInput.avd };
  const target = { avd: installInput.avd, serial: "emulator-5558", transportID: "51" };
  const { token } = JSON.parse(readFileSync(join(home, ".openchamber-android-devices-launch", `${sessionID}.json`), "utf8"));
  const agent = (path, body, extra = {}) => fetch(`${base}/agent/${path}`, {
    method: "POST", body: JSON.stringify(body), headers: {
      authorization: `Bearer ${token}`, "x-android-session": sessionID,
      "x-android-directory": Buffer.from(dir).toString("base64url"), ...extra,
    },
  });

  expect((await request("/agent/install-target", "POST", targetRequest)).status).toBe(401);
  expect((await request("/agent/install", "POST", { apkPath: installInput.apkPath, target })).status).toBe(401);
  expect((await agent("install-target", targetRequest, { "x-android-caller": otherSessionID })).status).toBe(401);
  expect((await agent("install", { apkPath: installInput.apkPath, target }, { "x-android-caller": otherSessionID })).status).toBe(401);
  expect((await agent("install-target", { ...targetRequest, serial: "one" })).status).toBe(400);
  expect((await agent("install", { apkPath: installInput.apkPath, target: { ...target, serial: "one" } })).status).toBe(400);
  writeFileSync(marker("online"), "");
  expect((await agent("install-target", targetRequest)).status).toBe(409);
  rmSync(marker("online"));
  writeFileSync(marker("avd"), "");
  try {
    expect((await agent("install-target", { avd: installInput.avd.toLowerCase() })).status).toBe(409);
    expect(await (await agent("install-target", targetRequest)).json()).toEqual(target);
    expect(await run({ deny: true })).toEqual([{ error: "permission denied" }]);
    expect(await run({ swap: true })).toEqual([{ error: expect.stringContaining("Could not install") }]);
    expect(existsSync(marker("install"))).toBe(false);
    rmSync(marker("avd-replacement"));
    expect(await run()).toEqual([`APK installed on AVD ${installInput.avd}.`]);
    const installed = JSON.parse(readFileSync(marker("install"), "utf8"));
    const staged = installed.argv.at(-1);
    expect(staged).not.toBe(fixtureApk());
    expect(installed).toEqual({
      argv: ["-t", "51", "install", "--no-incremental", "-R", "--user", "0", staged],
      bytes: "install fixture",
    });
    expect(existsSync(staged)).toBe(false);
  } finally {
    for (const name of ["avd", "avd-replacement", "install"]) rmSync(marker(name), { force: true });
  }
}, 20_000);

test("Show taps requires a supported live owned mirror and verifies pinned settings readback", async () => {
  mkdirSync(apkDir(), { recursive: true });
  writeFileSync(fixtureApk(), "fake fixture");
  expect((await bind()).status).toBe(200);
  const marker = (name) => fixture(`log.${name}`);
  const remove = (name) => rmSync(marker(name), { force: true });
  const serial = "emulator-5554";
  const writes = () => existsSync(fixture("log")) ? readFileSync(fixture("log"), "utf8")
    .split("\n").filter((line) => line.includes('"put","system","show_touches"')).map((line) => JSON.parse(line)) : [];
  const dock = (path, body, seq, viewer = "fixture-viewer", auth = hostHeaders.authorization) => fetch(base + path, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { ...hostHeaders, authorization: auth, "x-surface-viewer": viewer, "x-surface-frame-seq": String(seq) },
  });
  const show = (enabled, seq, viewer, auth) => dock("/mirror/show-taps", { serial, enabled }, seq, viewer, auth);
  const stopOwned = async () => {
    const state = await simulator();
    if (state.runID) expect((await request("/simulator/stop", "POST", { runID: state.runID })).status).toBe(200);
  };
  const before = writes().length;
  try {
    expect((await show(true, 1)).status).toBe(409);
    writeFileSync(marker("old-control"), "");
    await pluginRun("launch");
    let seq = await liveFrame();
    await until(() => existsSync(marker("control-probed")));
    expect(await simulator()).toMatchObject({ status: "running", serial });
    expect(await simulator()).not.toHaveProperty("showTaps");
    expect((await show(true, seq)).status).toBe(409);
    expect(writes()).toHaveLength(before);
    const oldID = readFileSync(marker("control-probed"), "utf8");
    await stopOwned();
    remove("old-control");
    writeFileSync(marker("control-status"), "");
    await pluginRun("launch");
    await until(async () => (await simulator()).showTaps === false);
    expect((await simulator()).nativeRecording).toBe(true);
    expect(readFileSync(marker("control-probed"), "utf8")).not.toBe(oldID);
    seq = await liveFrame();
    expect((await show(true, seq, "fixture-viewer", "Bearer wrong")).status).toBe(401);
    expect((await dock("/mirror/show-taps", { serial, enabled: true, extra: true }, seq)).status).toBe(400);
    expect((await show(true, 1)).status).toBe(409);
    expect((await request("/surface/control", "POST", { controller: "user", viewer: "fixture-viewer" })).status).toBe(200);
    expect((await show(true, seq, "other-viewer")).status).toBe(409);
    expect((await dock("/mirror/freeze", { serial, frozen: true }, seq)).status).toBe(200);
    const frozen = await liveFrame();
    expect((await show(true, frozen)).status).toBe(409);
    expect((await dock("/mirror/freeze", { serial, frozen: false }, frozen)).status).toBe(200);
    expect(writes()).toHaveLength(before);
    seq = await liveFrame(frozen);
    const result = await show(true, seq);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true });
    expect((await simulator()).showTaps).toBe(true);
    expect(writes().at(-1)).toEqual(["-t", "41", "shell", "settings", "put", "system", "show_touches", "1"]);
    writeFileSync(marker("ignore-show-touches"), "");
    expect((await show(false, await liveFrame())).status).toBe(502);
    expect((await simulator()).showTaps).toBe(true);
    remove("ignore-show-touches");
    writeFileSync(marker("replace-after-show-touches"), "");
    expect((await show(false, await liveFrame())).status).toBe(409);
    expect((await simulator()).showTaps).toBe(true);
  } finally {
    await request("/surface/control", "POST", { controller: "none" });
    await stopOwned();
    for (const name of ["control-status", "control-probed", "old-control", "show-touches", "ignore-show-touches",
      "replace-after-show-touches", "replacement"]) remove(name);
  }
}, 20_000);

test("Record chooses native Simulator recording automatically, blocks Freeze and drains before child EOF", async () => {
  mkdirSync(apkDir(), { recursive: true });
  writeFileSync(fixtureApk(), "fake fixture");
  expect((await bind()).status).toBe(200);
  const marker = (name) => fixture(`log.${name}`);
  const set = (name) => writeFileSync(marker(name), "");
  const remove = (name) => rmSync(marker(name), { force: true });
  const downloads = join(home, "Downloads");
  const files = () => existsSync(downloads) ? readdirSync(downloads).filter((name) => /^android-recording-.*\.mp4$/.test(name)) : [];
  const staging = () => readdirSync(downloads).filter((name) => name.startsWith(".android-simulator-recording-"));
  const commands = () => existsSync(marker("native-log"))
    ? readFileSync(marker("native-log"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  const count = (op) => commands().filter((command) => command.op === op).length;
  const state = async () => (await request("/state")).json();
  const serial = "emulator-5554";
  const dock = (path, body, seq) => fetch(base + path, {
    method: "POST", body: JSON.stringify({ serial, ...body }),
    headers: { ...hostHeaders, "x-surface-viewer": "native-fixture", "x-surface-frame-seq": String(seq) },
  });
  const recording = (action, seq, fields = {}) => dock("/mirror/recording", { action, ...fields }, seq);
  const start = async () => recording("start", await liveFrame());
  const freeze = (seq, frozen = true) => dock("/mirror/freeze", { frozen }, seq);
  const ffmpeg = fixture("ffmpeg");
  const initial = files().length;
  set("native-control");
  try {
    await pluginRun("launch");
    await until(async () => (await simulator()).nativeRecording === true);
    expect((await recording("start", await liveFrame(), { mode: "simulator" })).status).toBe(400);
    expect((await recording("start", await liveFrame(), { path: "/nope" })).status).toBe(400);
    const first = await liveFrame();
    expect((await freeze(first)).status).toBe(200);
    const held = await liveFrame();
    const frozenStart = await recording("start", held);
    expect(frozenStart.status).toBe(409);
    expect(await frozenStart.json()).toEqual({ message: "Resume the mirror before recording." });
    expect(count("start")).toBe(0);
    expect((await freeze(held, false)).status).toBe(200);
    await liveFrame(held);
    set("native-foreign");
    expect((await start()).status).toBe(409);
    expect(count("start")).toBe(0);
    expect(count("stop")).toBe(0);
    remove("native-foreign");
    await until(() => staging().length === 0);

    expect((await start()).status).toBe(200);
    expect(await state()).toMatchObject({ recording: true, recordingMode: "simulator" });
    expect((await start()).status).toBe(409);
    const command = commands().find(({ op }) => op === "start");
    expect(command).toMatchObject({ format: "mp4", fps: 15, maxSeconds: 600 });
    expect(command.path.startsWith(join(downloads, ".android-simulator-recording-"))).toBe(true);
    expect(statSync(join(command.path, "..")).mode & 0o777).toBe(0o700);
    const seq = await liveFrame();
    expect((await freeze(seq)).status).toBe(409);
    expect(count("stop")).toBe(0);
    set("native-hold-stop");
    const saving = recording("stop", await liveFrame());
    await until(() => count("stop") === 1);
    expect((await freeze(await liveFrame())).status).toBe(409);
    remove("native-hold-stop");
    const saved = await saving;
    expect(saved.status).toBe(200);
    const { path: output } = await saved.json();
    expect(readFileSync(output).toString("ascii", 4, 8)).toBe("ftyp");
    expect((await freeze(await liveFrame())).status).toBe(200);
    const frozen = await liveFrame();
    expect((await freeze(frozen, false)).status).toBe(200);
    await liveFrame(frozen);

    set("native-auto");
    expect((await start()).status).toBe(200);
    await until(() => files().length === initial + 2);
    await until(async () => (await state()).recording === false);
    expect(count("stop")).toBe(1);
    remove("native-auto");

    set("native-hold-start");
    const starting = start();
    await until(() => count("start") === 3);
    const pending = await until(async () => {
      const current = await state();
      return current.recordingStartID && current;
    });
    expect(pending.recordingMode).toBe("simulator");
    expect(pending.recording).not.toBe(true);
    expect((await freeze(await liveFrame())).status).toBe(409);
    expect((await recording("cancel", await liveFrame(), { startID: pending.recordingStartID })).status).toBe(200);
    expect((await start()).status).toBe(409);
    expect(count("stop")).toBe(1);
    remove("native-hold-start");
    expect((await starting).status).toBe(409);
    await until(() => count("stop") === 2 && staging().length === 0);
    expect(files()).toHaveLength(initial + 2);

    set("native-invalid-file");
    expect((await start()).status).toBe(200);
    expect((await recording("stop", await liveFrame())).status).toBe(502);
    expect(files()).toHaveLength(initial + 2);
    expect(staging()).toHaveLength(0);
    remove("native-invalid-file");

    expect((await start()).status).toBe(200);
    set("native-hold-stop");
    const stopping = request("/simulator/stop", "POST", { runID: (await simulator()).runID });
    await until(() => count("stop") === 4);
    expect(await simulator()).toMatchObject({ status: "stopping" });
    expect((await access()).enabled).toBe(false);
    expect(count("EOF")).toBe(0);
    remove("native-hold-stop");
    expect((await stopping).status).toBe(200);
    expect(commands().slice(-2).map(({ op }) => op)).toEqual(["stop", "EOF"]);
    expect(files()).toHaveLength(initial + 3);
    expect(staging()).toHaveLength(0);

    remove("native-control");
    remove("control-probed");
    set("old-control");
    writeFileSync(ffmpeg, `#!${process.execPath}
const fs = require("node:fs");
const output = process.argv.at(-1);
if (!output.endsWith(".mp4")) process.exit(1);
fs.writeFileSync(output, "legacy frame recording");
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
`, { mode: 0o755 });
    await pluginRun("launch");
    await until(() => existsSync(marker("control-probed")));
    expect(await simulator()).not.toHaveProperty("nativeRecording");
    expect((await start()).status).toBe(200);
    expect(await state()).toMatchObject({ recording: true, recordingMode: "frames" });
    expect((await freeze(await liveFrame())).status).toBe(409);
    const legacy = await recording("stop", await liveFrame());
    expect(legacy.status).toBe(200);
    expect(readFileSync((await legacy.json()).path, "utf8")).toBe("legacy frame recording");
  } finally {
    for (const name of ["native-hold-start", "native-hold-stop"]) remove(name);
    const { runID } = await simulator();
    if (runID) await request("/simulator/stop", "POST", { runID });
    for (const name of ["native-control", "native-log", "native-foreign", "native-auto", "native-invalid-file", "old-control", "control-probed"]) remove(name);
    rmSync(ffmpeg, { force: true });
  }
}, 20_000);

test("blank Simulator power uses fixed forms and grants only its launch chat after the first frame", async () => {
  const marker = (name) => fixture(`log.${name}`);
  const start = (formFactor, id) => request("/simulator/start", "POST", { formFactor, sessionID: id });
  const serial = "emulator-5554";
  const select = (transportID, id = sessionID) => request("/select", "POST", { serial, transportID, sessionID: id });
  const executable = fixture("android-simulator");
  const stop = async () => {
    const { runID } = await simulator();
    if (runID) expect((await request("/simulator/stop", "POST", { runID })).status).toBe(200);
  };
  try {
    rmSync(marker("started"), { force: true });
    expect((await simulator()).available).toBe(true);
    expect(existsSync(marker("started"))).toBe(false);
    chmodSync(executable, 0o644);
    expect((await simulator()).available).toBe(false);
    expect((await start("phone")).status).toBe(503);
    chmodSync(executable, 0o755);
    for (const value of [{}, { formFactor: "watch" }, { formFactor: "--adb" }, { formFactor: "phone", sessionID: "bad/chat" },
      { formFactor: "phone", sessionID: [] }, { formFactor: "tv", sessionID, transportID: "41" },
      { formFactor: "tv", apkPath: "app.apk" }]) {
      expect((await request("/simulator/start", "POST", value)).status).toBe(400);
    }
    expect((await fetch(`${base}/simulator/start`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ formFactor: "phone" }) })).status).toBe(401);
    expect(existsSync(marker("started"))).toBe(false);
    expect((await request("/select", "POST", { serial: "one", transportID: "7", sessionID })).status).toBe(200);
    expect((await start("phone")).status).toBe(409);
    expect((await request("/stop", "POST")).status).toBe(200);

    writeFileSync(marker("wrong-form-factor"), "");
    expect((await start("tv")).status).toBe(202);
    await until(async () => (await simulator()).status === "error");
    expect((await simulator()).message).toContain("form factor");
    expect((await access()).enabled).toBe(false);
    rmSync(marker("wrong-form-factor"));

    for (const formFactor of ["phone", "wear", "tv"]) {
      const offset = readFileSync(fixture("log"), "utf8").length;
      writeFileSync(marker("hold-capture"), "");
      const launchChat = formFactor === "phone" ? sessionID : formFactor === "tv" ? null : undefined;
      const powering = await start(formFactor, launchChat);
      expect(powering.status).toBe(202);
      const starting = await powering.json();
      expect(starting).toMatchObject({ status: "starting", formFactor, available: true, runID: expect.any(String) });
      expect(starting).not.toHaveProperty("transportID");
      expect((await start(formFactor)).status).toBe(409);
      await until(async () => (await simulator()).transportID === "41");
      expect(await simulator()).toMatchObject({ status: "starting", formFactor, transportID: "41" });
      expect((await access()).enabled).toBe(false);
      rmSync(marker("hold-capture"));
      await until(async () => (await simulator()).status === "running");
      expect(await simulator()).toMatchObject({ serial, runID: starting.runID, formFactor, transportID: "41" });
      const started = JSON.parse(readFileSync(marker("started"), "utf8"));
      expect(started).toMatchObject({ cwd: home,
        argv: ["--headless", "--adb", "--control", "stdio", "--network", "offline", "--form-factor", formFactor], leaked: [] });
      expect(started).not.toHaveProperty("bytes");
      const adb = readFileSync(fixture("log"), "utf8").slice(offset);
      expect(adb).toContain('["-t","41","exec-out","screencap","-p"]');
      expect(adb).not.toMatch(/"pm"|"am"|"install"|"-s","emulator-5554"/);
      expect((await access()).enabled).toBe(!!launchChat);
      expect((await start("tv")).status).toBe(409);

      if (formFactor === "phone") {
        const launchAccess = await access();
        expect(launchAccess).toMatchObject({ enabled: true, serial });
        expect((await access(otherSessionID)).enabled).toBe(false);
        expect((await select("42")).status).toBe(409);
        expect(await access()).toEqual(launchAccess);
        expect((await select("41", otherSessionID)).status).toBe(200);
        expect((await access()).enabled).toBe(false);
        const ownerAccess = await access(otherSessionID);
        expect(ownerAccess).toMatchObject({ enabled: true, serial });
        const { token } = JSON.parse(readFileSync(join(home, ".openchamber-android-devices", `${otherSessionID}.json`), "utf8"));
        // Plugin ancestor resolution is exercised separately by the verified-descendants test;
        // the extension service receives the owner grant and the authorized caller ID.
        const read = (kind, owner, caller = owner) => fetch(`${base}/agent/${kind}`, {
          headers: { authorization: `Bearer ${token}`, "x-android-session": owner, "x-android-caller": caller },
        });
        const owner = await read("layout", otherSessionID);
        expect(owner.status).toBe(200);
        expect(await owner.json()).toMatchObject({ target: ownerAccess.target });
        const descendant = await read("screenshot", otherSessionID, "sesBlankChild");
        expect(descendant.status).toBe(200);
        expect(Buffer.from(await descendant.arrayBuffer()).toString("base64")).toBe(png);
        expect((await read("layout", sessionID)).status).toBe(401);
        writeFileSync(marker("replacement"), "");
        await until(async () => !(await access(otherSessionID)).enabled);
        expect((await select("42")).status).toBe(409);
        expect((await access()).enabled).toBe(false);
      }
      await stop();
      rmSync(marker("replacement"), { force: true });
      expect(await simulator()).not.toHaveProperty("formFactor");
      expect(await simulator()).not.toHaveProperty("transportID");
      expect((await access()).enabled).toBe(false);
      expect((await access(otherSessionID)).enabled).toBe(false);
    }
  } finally {
    chmodSync(executable, 0o755);
    for (const name of ["hold-capture", "replacement", "wrong-form-factor"]) rmSync(marker(name), { force: true });
    await stop();
    await request("/stop", "POST");
  }
}, 20_000);

test("simulator diagnostics classify startup and unexpected exit without exposing stderr", async () => {
  const marker = (name) => fixture("log." + name);
  const start = () => request("/simulator/start", "POST", { formFactor: "phone", sessionID });
  try {
    for (const [mode, expected] of [["java", "requires Java 21"], ["java-home", "set JAVA_HOME"],
      ["java-path", "set JAVA_HOME"], ["sdk", "requires an Android SDK platform"],
      ["other", "exit code 23"]]) {
      writeFileSync(marker("diagnostic"), mode);
      expect((await start()).status).toBe(202);
      const failed = await until(async () => {
        const current = await simulator();
        return current.status === "error" && current;
      });
      expect(failed.message).toContain(expected);
      expect(JSON.stringify(failed)).not.toContain("/sensitive/fake-path");
      expect(failed.runID).toBeNull();
    }
    rmSync(marker("diagnostic"));
    expect((await start()).status).toBe(202);
    await until(async () => (await simulator()).status === "running");
    await until(async () => (await access()).enabled);
    const pid = JSON.parse(readFileSync(marker("started"), "utf8")).pid;
    process.kill(pid, "SIGKILL");
    const failed = await until(async () => {
      const current = await simulator();
      return current.status === "error" && current;
    });
    expect(failed.message).toContain("signal SIGKILL");
    expect(failed.runID).toBeNull();
    expect((await access()).enabled).toBe(false);
    rmSync(marker("online"), { force: true });
    expect((await start()).status).toBe(202);
    const running = await until(async () => {
      const current = await simulator();
      return current.status === "running" && current;
    });
    expect((await request("/simulator/stop", "POST", { runID: running.runID })).status).toBe(200);
    expect(await simulator()).toMatchObject({ status: "idle", message: null, runID: null });
  } finally {
    rmSync(marker("diagnostic"), { force: true });
    rmSync(marker("online"), { force: true });
    const current = await simulator();
    if (current.runID) await request("/simulator/stop", "POST", { runID: current.runID });
  }
}, 20000);

test("rejects reused offline identities and cleans up on mirror takeover and service SIGTERM", async () => {
  mkdirSync(apkDir(), { recursive: true });
  writeFileSync(fixtureApk(), "fake fixture");
  expect((await bind()).status).toBe(200);
  const marker = (name) => fixture(`log.${name}`);
  const start = () => pluginRun("launch");
  const stopped = () => existsSync(marker("stopped")) ? readFileSync(marker("stopped"), "utf8").trim().split("\n").length : 0;
  const log = () => existsSync(fixture("log")) ? readFileSync(fixture("log"), "utf8") : "";
  const adbBefore = log().split("\n").filter((line) => line.includes('"-t","41"')).length;
  let exits = stopped();
  for (const [mode, message] of [
    ["collision", "already present"], ["reuse", "not a fresh"],
    ["install-fail", "could not install"], ["wrong-package", "valid installed package"],
  ]) {
    writeFileSync(marker(mode), "");
    await start();
    await until(async () => (await simulator()).status === "error");
    expect((await simulator()).message).toContain(message);
    expect((await simulator()).message).not.toMatch(/sensitive|raw-error/);
    expect(stopped()).toBe(++exits);
    rmSync(marker(mode));
  }
  expect(log().split("\n").filter((line) => line.includes('"-t","41"')).length).toBe(adbBefore);
  expect(log()).not.toMatch(/"-s","emulator-|"-t","39"|kill-server/);

  for (const mode of ["missing-launcher", "foreign-launcher"]) {
    const offset = log().length;
    writeFileSync(marker(mode), "");
    await start();
    await until(async () => (await simulator()).status === "error");
    expect((await simulator()).message).toContain("no valid launcher");
    expect(log().slice(offset)).not.toContain('"-t","41","shell","am","start"');
    expect(stopped()).toBe(++exits);
    rmSync(marker(mode));
  }

  const offset = log().length;
  writeFileSync(marker("hold-install"), "");
  rmSync(marker("started"), { force: true });
  await start();
  await until(async () => (await simulator()).serial === "emulator-5554");
  const reboundApk = JSON.parse(readFileSync(marker("started"), "utf8")).argv[0];
  expect(existsSync(reboundApk)).toBe(true);
  expect((await bind(home)).status).toBe(200);
  rmSync(marker("hold-install"));
  await until(async () => (await simulator()).status === "error");
  expect((await simulator()).message).toContain("authorization changed");
  expect(log().slice(offset)).not.toContain("resolve-activity");
  expect(existsSync(reboundApk)).toBe(false);
  expect(stopped()).toBe(++exits);
  expect((await bind()).status).toBe(200);

  const futureSimulatorOffset = log().length;
  writeFileSync(marker("nested-launcher"), "");
  writeFileSync(marker("future-product"), "");
  await start();
  await until(async () => (await simulator()).status === "running");
  expect(log().slice(futureSimulatorOffset)).toContain(`["-t","41","shell","am","start","-n","'com.example.demo/.Outer$Launcher'"]`);
  rmSync(marker("nested-launcher"));
  const owned = await simulator();
  expect((await request("/select", "POST", { serial: "one", transportID: "7", sessionID: otherSessionID })).status).toBe(200);
  await liveFrame();
  const ordinary = await access(otherSessionID);
  expect(ordinary).toMatchObject({ enabled: true, serial: "one" });
  expect((await request("/simulator/stop", "POST", { runID: owned.runID })).status).toBe(200);
  rmSync(marker("future-product"));
  const stillVisible = await request("/surface/frame");
  expect(Buffer.from(await stillVisible.arrayBuffer()).toString("base64")).toBe(png);
  expect(await access(otherSessionID)).toEqual(ordinary);
  expect(stopped()).toBe(++exits);
  expect((await request("/stop", "POST")).status).toBe(200);

  for (const action of ["select", "shutdown"]) {
    writeFileSync(marker("hold"), "");
    if (action === "shutdown") writeFileSync(marker("ignore-eof"), "");
    rmSync(marker("started"), { force: true });
    await start();
    const started = await until(() => existsSync(marker("started")) && JSON.parse(readFileSync(marker("started"), "utf8")));
    if (action === "select") {
      expect((await request("/select", "POST", { serial: "one", transportID: "7" })).status).toBe(200);
      rmSync(marker("hold"));
      await until(async () => (await simulator()).status === "error");
      expect((await (await request("/state")).json()).selectedSerial).toBe("one");
      expect((await request("/stop", "POST")).status).toBe(200);
    } else {
      const closed = new Promise((resolve) => service.once("close", resolve));
      service.kill("SIGTERM");
      expect(await closed).toBe(0);
      expect(existsSync(join(home, ".openchamber-android-devices-launch", `${sessionID}.json`))).toBe(false);
      expect(readFileSync(marker("stopped"), "utf8")).toEndWith("SIGTERM\n");
    }
    expect(stopped()).toBe(++exits);
    expect(() => process.kill(started.pid, 0)).toThrow();
    expect(existsSync(started.argv[0])).toBe(false);
  }
}, 20_000);
