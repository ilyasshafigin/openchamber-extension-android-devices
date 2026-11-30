import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const token = "a".repeat(64);
const sessionID = "ses_test";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT1sAAAAASUVORK5CYII=", "base64");
let home, dir, server, tools;
let launchDir;
let lookupSession;
let assertPermission;
let plugin;
let requests = [];
let handler;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "android-plugin-test-"));
  mock.module("node:os", () => ({ homedir: () => home, tmpdir }));
  ({ default: plugin } = await import("./index.js"));
  dir = join(home, ".openchamber-android-devices");
  await mkdir(dir, { mode: 0o700 });
  launchDir = join(home, ".openchamber-android-devices-launch");
  await mkdir(launchDir, { mode: 0o700 });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push({ url: request.url, method: request.method, headers: new Headers(request.headers), body: request.method === "POST" ? await request.clone().json() : null });
      return handler(request);
    },
  });
  await writeFile(join(dir, `${sessionID}.json`), JSON.stringify({ port: server.port, token }), { mode: 0o600 });
  tools = {};
  await plugin.setup({
    session: { get: (input) => lookupSession(input) },
    permission: { assert: (input) => assertPermission(input) },
    tool: { transform: async (fn) => fn({ add: (tool) => { tools[tool.name] = tool; } }) },
  });
});

afterAll(async () => {
  server?.stop(true);
  mock.restore();
  await rm(home, { recursive: true, force: true });
});

const context = () => ({ sessionID, agent: "build", messageID: "msg_call", id: "call_1", signal: new AbortController().signal });
const run = (name, input = {}, ctx = context()) => tools[`android_devices_${name}`].execute(input, ctx);
const observation = { target: "live-123", width: 100, height: 200 };

describe("Android Devices plugin", () => {
  test("registers only eight closed direct tools", () => {
    expect(Object.keys(tools).sort()).toEqual(["android_devices_back", "android_devices_install", "android_devices_launch", "android_devices_layout", "android_devices_screenshot", "android_devices_swipe", "android_devices_tap", "android_devices_tap_element"]);
    for (const tool of Object.values(tools)) {
      expect(tool.input.additionalProperties).toBe(false);
      expect(tool.options).toEqual({ codemode: false });
      expect(tool.description).toContain(tool.name === "android_devices_launch" ? "OpenCode checks launch permission" :
        tool.name === "android_devices_install" ? "OpenCode checks install permission" : "start or restart the device display from this chat");
    }
  });

  test("launch reads only its own descriptor and passes no device, cwd or command", async () => {
    const input = { apkPath: "build/example app.apk" };
    const count = requests.length;
    await expect(run("launch", input)).rejects.toThrow("Open the Android Devices panel in this chat");
    for (const overrides of [{ apkPath: "../other.apk" }, { apkPath: "https://example.com/app.apk" }, { cwd: "/" }, { serial: "one" }]) {
      await expect(run("launch", { ...input, ...overrides })).rejects.toThrow("Invalid");
    }
    expect(requests.length).toBe(count);
    const launchToken = "b".repeat(64);
    await writeFile(join(launchDir, `${sessionID}.json`), JSON.stringify({ port: server.port, token: launchToken }), { mode: 0o600 });
    lookupSession = async () => undefined;
    await expect(run("launch", input, { ...context(), directory: home })).rejects.toThrow("Could not verify");
    expect(requests.length).toBe(count);
    lookupSession = async (input) => {
      expect(input).toEqual({ sessionID });
      return { id: sessionID, location: { directory: home } };
    };
    const canonicalHome = await realpath(home);
    assertPermission = async (request) => {
      expect(request).toEqual({
        sessionID, agent: "build", action: "android_devices_launch", resources: [join(canonicalHome, input.apkPath)], save: [],
        source: { type: "tool", messageID: "msg_call", id: "call_1" },
      });
      expect(requests.length).toBe(count);
    };
    handler = () => Response.json({ ok: true }, { status: 202 });
    expect((await run("launch", input)).content).toContain("launch accepted");
    expect(requests.at(-1).url.endsWith("/agent/launch")).toBe(true);
    expect(requests.at(-1).headers.get("authorization")).toBe(`Bearer ${launchToken}`);
    expect(requests.at(-1).headers.get("x-android-directory")).toBe(Buffer.from(await realpath(home)).toString("base64url"));
    expect(requests.at(-1).body).toEqual(input);
  });

  test("launch fails closed on unavailable context, denial, abort or moving chat", async () => {
    const input = { apkPath: "build/example.apk" };
    const count = requests.length;
    lookupSession = async () => ({ id: sessionID, location: { directory: home } });
    assertPermission = async () => { throw new Error("permission denied"); };
    await expect(run("launch", input, { ...context(), id: undefined })).rejects.toThrow("permission context");
    let unavailableLaunch;
    await plugin.setup({
      session: { get: lookupSession },
      tool: { transform: async (fn) => fn({ add: (tool) => {
        if (tool.name === "android_devices_launch") unavailableLaunch = tool;
      } }) },
    });
    await expect(unavailableLaunch.execute(input, context())).rejects.toThrow("permission context");
    await expect(run("launch", input)).rejects.toThrow("permission denied");
    const abort = new AbortController();
    assertPermission = async () => abort.abort();
    await expect(run("launch", input, { ...context(), signal: abort.signal })).rejects.toThrow();
    assertPermission = async () => { lookupSession = async () => ({ id: sessionID, location: { directory: dir } }); };
    await expect(run("launch", input)).rejects.toThrow("directory changed");
    expect(requests.length).toBe(count);
  });

  test("install resolves the exact target privately and asserts separate permission before forwarding it", async () => {
    const input = { apkPath: "example.apk", avd: "Example_API_35" };
    const target = { avd: input.avd, serial: "emulator-5554", transportID: "7" };
    const canonicalHome = await realpath(home);
    const count = requests.length;
    for (const invalid of [{ ...input, avd: `${input.avd}\n` }, { ...input, transportID: "7" }]) {
      await expect(run("install", invalid)).rejects.toThrow("Invalid");
    }
    lookupSession = async () => ({ id: "ses_other", location: { directory: home } });
    await expect(run("install", input)).rejects.toThrow("Could not verify");
    expect(requests.length).toBe(count);
    lookupSession = async () => ({ data: { id: sessionID, location: { directory: home } } });
    handler = (request) => new URL(request.url).pathname === "/agent/install-target"
      ? Response.json(target) : Response.json({ ok: true });
    assertPermission = async () => { throw new Error("permission denied"); };
    await expect(run("install", input)).rejects.toThrow("permission denied");
    expect(requests.length).toBe(count + 1);
    assertPermission = async (request) => {
      expect(requests.at(-1).url).toEndWith("/agent/install-target");
      expect(requests.at(-1).body).toEqual({ avd: input.avd });
      expect(request).toEqual({
        sessionID, agent: "build", action: "android_devices_install",
        resources: [join(canonicalHome, input.apkPath), `AVD: ${input.avd}`], save: [],
        source: { type: "tool", messageID: "msg_call", id: "call_1" },
      });
    };
    expect((await run("install", input)).content).toBe(`APK installed on AVD ${input.avd}.`);
    expect(requests.at(-1).url).toEndWith("/agent/install");
    expect(requests.at(-1).body).toEqual({ apkPath: input.apkPath, target });
  });

  test("rejects missing or unsafe context and model session ID", async () => {
    const count = requests.length;
    await expect(run("layout", {}, {})).rejects.toThrow("Start or restart the device display from this chat");
    await expect(run("layout", {}, { sessionID: "ses../other" })).rejects.toThrow("Start or restart the device display from this chat");
    await expect(run("layout", {}, { sessionID: `${sessionID}\n` })).rejects.toThrow("Start or restart the device display from this chat");
    await expect(run("layout", {}, { sessionID: "ses_missing" })).rejects.toThrow("Start or restart the device display from this chat");
    await expect(run("layout", { sessionID }, {})).rejects.toThrow("Invalid");
    expect(requests.length).toBe(count);
  });

  test("validates input before transport", async () => {
    const count = requests.length;
    await expect(run("tap", { ...observation, x: 2, y: 0 })).rejects.toThrow("Invalid");
    await expect(run("swipe", { ...observation, x1: 0, y1: 0, x2: 1, y2: 1, durationMs: 49 })).rejects.toThrow("Invalid");
    await expect(run("back", { target: "live", extra: true })).rejects.toThrow("Invalid");
    expect(requests.length).toBe(count);
  });

  test("reads layout and sends exact methods, headers and observations", async () => {
    handler = async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/agent/layout") return Response.json({ ...observation, layout: { text: "Example" } });
      return Response.json({ ok: true });
    };
    const layout = await run("layout");
    expect(JSON.parse(layout.content)).toEqual({ ...observation, layout: { text: "Example" } });
    const tap = { ...observation, x: 0.5, y: 1 };
    await run("tap", tap);
    const req = requests.at(-1);
    expect(req.url).toBe(`http://127.0.0.1:${server.port}/agent/tap`);
    expect(req.method).toBe("POST");
    expect(req.headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(req.headers.get("x-android-session")).toBe(sessionID);
    expect(req.headers.get("x-android-caller")).toBeNull();
    expect(req.body).toEqual(tap);
    await run("swipe", { ...observation, x1: 0, y1: 0, x2: 1, y2: 1, durationMs: 50 });
    await run("back", { target: observation.target });
    expect(requests.at(-1).url.endsWith("/agent/back")).toBe(true);
  });

  test("prefers a direct descriptor and sends only the actual caller for inherited mirror access", async () => {
    const child = "sesChild";
    const nested = "sesNested";
    const sessions = {
      [sessionID]: { id: sessionID, location: { directory: home } },
      [child]: { id: child, parentID: sessionID, location: { directory: dir } },
      [nested]: { id: nested, parentID: child },
    };
    const queries = [];
    lookupSession = async ({ sessionID: id }) => {
      queries.push(id);
      return id === nested ? sessions[id] : { data: sessions[id] };
    };
    handler = () => Response.json({ ...observation, layout: [] });
    await run("layout");
    expect(queries).toEqual([]);
    await run("layout", {}, { ...context(), sessionID: nested });
    expect(queries).toEqual([nested, child, sessionID]);
    expect(requests.at(-1).headers.get("x-android-session")).toBe(sessionID);
    expect(requests.at(-1).headers.get("x-android-caller")).toBe(nested);
    expect(requests.at(-1).headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(requests.at(-1).headers.get("x-android-directory")).toBeNull();
    const before = requests.length;
    await expect(run("launch", { apkPath: "demo.apk" }, { ...context(), sessionID: nested })).rejects.toThrow("Open the Android Devices panel in this chat");
    expect(queries).toEqual([nested, child, sessionID]);
    expect(requests.length).toBe(before);
  });

  test("denies invalid ancestry, cycles, excessive nesting, lookup errors and abort without transport", async () => {
    const child = "sesChild";
    const childContext = { ...context(), sessionID: child, parentID: sessionID };
    const denied = "Start or restart the device display";
    const before = requests.length;
    for (const response of [
      undefined, { id: child }, { id: child, parentID: null }, { id: child, parentID: "ses/unsafe" },
      { data: { id: "sesOther", parentID: sessionID } }, { id: child, parentID: child },
    ]) {
      lookupSession = async () => response;
      await expect(run("layout", {}, childContext)).rejects.toThrow(denied);
    }
    lookupSession = async ({ sessionID: id }) => {
      if (id === sessionID) throw new Error("get failed for owner");
      return { id, parentID: sessionID };
    };
    await expect(run("layout", {}, childContext)).rejects.toThrow(denied);
    lookupSession = async ({ sessionID: id }) => ({ id, parentID: id === child ? "sesCycle" : child });
    await expect(run("layout", {}, childContext)).rejects.toThrow(denied);
    let queryCount = 0;
    lookupSession = async ({ sessionID: id }) => ({ id, parentID: ++queryCount === 33 ? sessionID : `sesHop${queryCount}` });
    await expect(run("layout", {}, childContext)).rejects.toThrow(denied);
    expect(queryCount).toBe(33);
    const abort = new AbortController();
    lookupSession = () => { abort.abort(); return new Promise(() => {}); };
    await expect(run("layout", {}, { ...childContext, signal: abort.signal })).rejects.toThrow(denied);
    expect(requests.length).toBe(before);
  });

  test("sends exact element selector and rejects invalid selectors before transport", async () => {
    expect(tools.android_devices_tap_element.input.properties.by.enum).toEqual(["text", "resource-id"]);
    handler = () => Response.json({ ok: true });
    for (const by of ["text", "resource-id"]) {
      const input = { target: observation.target, by, value: "  Exact value  " };
      expect(JSON.parse((await run("tap_element", input)).content)).toEqual({ ok: true });
      expect(requests.at(-1).url).toBe(`http://127.0.0.1:${server.port}/agent/tap-element`);
      expect(requests.at(-1).method).toBe("POST");
      expect(requests.at(-1).body).toEqual(input);
    }
    const count = requests.length;
    for (const input of [
      { target: observation.target, by: "id", value: "valid" },
      { target: observation.target, by: "text", value: "" },
      { target: observation.target, by: "text", value: " \t\n" },
      { target: observation.target, by: "text", value: "a".repeat(1025) },
      { target: observation.target, by: "text", value: "valid", extra: true },
    ]) await expect(run("tap_element", input)).rejects.toThrow("Invalid");
    expect(requests.length).toBe(count);
  });

  test("returns screenshot as inline file with matching geometry", async () => {
    handler = () => new Response(png, { headers: { "content-type": "image/png", "x-android-target": observation.target, "x-android-width": "100", "x-android-height": "200" } });
    const result = await run("screenshot");
    expect(result.content[0].text).toContain(JSON.stringify(observation));
    expect(result.content[1]).toEqual({ type: "file", uri: `data:image/png;base64,${png.toString("base64")}`, mime: "image/png", name: "android-screen.png" });
  });

  test("rejects screenshot with missing or incorrect content type", async () => {
    for (const type of [undefined, "application/octet-stream"]) {
      handler = () => new Response(png, { headers: { ...(type ? { "content-type": type } : {}), "x-android-target": observation.target, "x-android-width": "100", "x-android-height": "200" } });
      await expect(run("screenshot")).rejects.toThrow("content type");
    }
  });

  test("rejects redirects and redacts bearer in errors", async () => {
    handler = () => Response.redirect(`http://127.0.0.1:${server.port}/agent/back`);
    const count = requests.length;
    await expect(run("layout")).rejects.toThrow();
    expect(requests.length).toBe(count + 1);
    handler = () => Response.json({ message: `bad ${token}` }, { status: 403 });
    try { await run("layout"); throw new Error("expected rejection"); } catch (error) {
      expect(error.message).not.toContain(token);
      expect(error.message).toContain("[redacted]");
    }
  });

  test("ignores ambient proxy settings in a separate process", async () => {
    let proxyHits = 0;
    const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { proxyHits++; return new Response("proxy", { status: 502 }); } });
    try {
      handler = () => Response.json({ ...observation, layout: { text: "direct" } });
      const script = `
        import plugin from ${JSON.stringify(new URL("./index.js", import.meta.url).href)};
        let tool;
        await plugin.setup({tool:{transform: async fn => fn({add: t => { if (t.name === "android_devices_layout") tool = t; }})}});
        const result = await tool.execute({}, {sessionID: ${JSON.stringify(sessionID)}, signal: new AbortController().signal});
        console.log(result.content);
      `;
      const proxyUrl = `http://127.0.0.1:${proxy.port}`;
      const child = Bun.spawn([process.execPath, "-e", script], {
        env: { ...process.env, HOME: home, HTTP_PROXY: proxyUrl, http_proxy: proxyUrl, HTTPS_PROXY: proxyUrl, https_proxy: proxyUrl, NO_PROXY: "", no_proxy: "" },
        stdout: "pipe", stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      expect(JSON.parse(stdout)).toEqual({ ...observation, layout: { text: "direct" } });
      expect(proxyHits).toBe(0);
    } finally {
      proxy.stop(true);
    }
  });

  test("rejects unsafe permissions and symlinks", async () => {
    const path = join(dir, `${sessionID}.json`);
    const saved = await readFile(path);
    await chmod(path, 0o644);
    await expect(run("layout")).rejects.toThrow("Start or restart the device display from this chat");
    await chmod(path, 0o600);
    await chmod(dir, 0o755);
    await expect(run("layout")).rejects.toThrow("Start or restart the device display from this chat");
    await chmod(dir, 0o700);
    await rm(path);
    await symlink(join(home, "outside"), path);
    await writeFile(join(home, "outside"), saved, { mode: 0o600 });
    await expect(run("layout")).rejects.toThrow("Start or restart the device display from this chat");
    await rm(path);
    await writeFile(path, saved, { mode: 0o600 });
  });

  test("rejects malformed descriptor port and token", async () => {
    const path = join(dir, `${sessionID}.json`);
    const saved = await readFile(path);
    const count = requests.length;
    for (const data of [{ port: 65536, token }, { port: server.port, token: "not-a-token" }, { port: server.port, token: `${token}\n` }, { port: server.port, token, host: "example.com" }]) {
      await writeFile(path, JSON.stringify(data));
      await expect(run("layout")).rejects.toThrow("Start or restart the device display from this chat");
    }
    expect(requests.length).toBe(count);
    await writeFile(path, saved);
  });

  test("propagates cancellation and contains no direct ADB invocation", async () => {
    handler = () => new Response("late");
    const controller = new AbortController();
    controller.abort();
    await expect(run("layout", {}, { sessionID, signal: controller.signal })).rejects.toThrow();
    const source = await readFile(new URL("./index.js", import.meta.url), "utf8");
    expect(source).not.toMatch(/child_process|Bun\.spawn|execFile|spawn\(/);
  });
});
