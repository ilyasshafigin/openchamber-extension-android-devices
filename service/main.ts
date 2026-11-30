import http from "node:http";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  createServiceHost, readSurfaceControlNotice, readSurfaceInputBatch,
  SURFACE_FRAME_WAIT_MS,
} from "@openchamber/sdk";
import { adbInventory, awaitAvdDisplay, Controller, isStandaloneSimulator, sameGeometry, simulatorTransport, type AgentWrite } from "./controller";
import { Grants, validSession } from "./grants";
import { Simulator } from "./simulator";
import { Avds } from "./avds";
import { stageApk, validApkPath } from "./apk";
import { installApkOnAvd, resolveInstallTarget, validAvdName, type InstallTarget } from "./install";

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!Number.isInteger(port) || port < 1 || port > 65535 || !token) {
  throw new Error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required");
}
const host = createServiceHost({ env: process.env });
const grants = new Grants(port);
const launchBindings = new Map<string, Grants>();
let shuttingDown = false;
const shutdownSignal = new AbortController();
let activeInstall: Promise<void> | undefined;
let failedAccess: { sessionID: string; target: string } | undefined;
function emitAccessChanged(sessionID: string) {
  void Promise.resolve().then(() => host.emit("android-devices-agent-access-changed", { sessionID })).catch(() => {});
}
const controller = new Controller((state) => {
  void Promise.resolve().then(() => host.emit("android-devices-status", state)).catch(() => {});
}, (transportChanged) => {
  const sessionID = grants.clear() ?? failedAccess?.sessionID;
  failedAccess = undefined;
  if (sessionID && (transportChanged || controller.owns(controller.state.selectedSerial ?? ""))) emitAccessChanged(sessionID);
});
const emitSimulatorChanged = () => {
  void Promise.resolve().then(() => host.emit("android-devices-simulator-changed", {})).catch(() => {});
};
const avds = new Avds(() => {
  void Promise.resolve().then(() => host.emit("android-devices-avds-changed", {})).catch(() => {});
});
function publishAccess(sessionID: string, target: string) {
  try { grants.enable(sessionID, target); }
  catch { failedAccess = { sessionID, target }; }
}
const simulator = new Simulator(controller, emitSimulatorChanged, (sessionID, { target }) => {
  publishAccess(sessionID, target);
  emitAccessChanged(sessionID);
});
let writeEpoch = 0;
let manualTakeovers = 0;
let mirrorRequests = 0;
let operations = Promise.resolve();
function serial<T>(operation: () => Promise<T> | T): Promise<T> {
  const result = operations.then(async () => { await controller.waitForCancellation(); return operation(); });
  operations = result.then(() => {}, () => {});
  return result;
}
function manualMirror<T>(operation: () => Promise<T> | T) {
  controller.noteMirrorIntent();
  simulator.mirrorChanged();
  mirrorRequests++;
  return serial(operation).finally(() => { mirrorRequests--; });
}
function send(res: http.ServerResponse, status: number, body: object) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}
async function body(req: http.IncomingMessage, max = 1024 * 1024): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    const bytes = Buffer.from(part);
    size += bytes.length;
    if (size > max) throw new Error("body too large");
    parts.push(bytes);
  }
  return Buffer.concat(parts).toString("utf8");
}
type AgentAction = "layout" | "screenshot" | AgentWrite["action"];
const agentRoutes = new Map<string, AgentAction>([
  ["GET /agent/layout", "layout"], ["GET /agent/screenshot", "screenshot"], ["POST /agent/tap", "tap"],
  ["POST /agent/tap-element", "tap-element"],
  ["POST /agent/swipe", "swipe"], ["POST /agent/back", "back"],
]);
const aborted = (req: http.IncomingMessage, res: http.ServerResponse) =>
  req.aborted || res.destroyed || req.socket.destroyed;
const conflict = (res: http.ServerResponse) => send(res, 409, { message: "The agent access or active device changed." });

async function json(req: http.IncomingMessage, max = 4096): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = JSON.parse(await body(req, max));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

function agentAccess(res: http.ServerResponse, url: URL) {
  const sessionID = url.searchParams.get("sessionID");
  if (!validSession(sessionID)) return send(res, 400, { message: "Invalid chat ID." });
  const active = controller.activeTarget();
  send(res, 200, {
    enabled: !!active && grants.get(sessionID)?.target === active.target,
    target: active?.target ?? null, serial: active?.serial ?? null,
    ...(active && failedAccess?.sessionID === sessionID && failedAccess.target === active.target
      ? { message: "Could not publish agent access for this chat." } : {}),
  });
}

function canonicalDirectory(directory: unknown) {
  try {
    if (typeof directory !== "string" || !isAbsolute(directory)) return null;
    const root = realpathSync(directory);
    return statSync(root).isDirectory() ? root : null;
  } catch { return null; }
}

const simulatorState = () => ({
  runID: simulator.runID,
  ...simulator.state,
});

async function simulatorBind(req: http.IncomingMessage, res: http.ServerResponse) {
  const value = await json(req);
  const { sessionID, directory } = value ?? {};
  if (!value || Object.keys(value).length !== 2 || !validSession(sessionID)) {
    return send(res, 400, { message: "Invalid simulator binding request." });
  }
  if (shuttingDown) return send(res, 503, { message: "Android Devices is shutting down." });
  const root = canonicalDirectory(directory);
  if (!root) return send(res, 400, { message: "Invalid project directory." });
  const previous = launchBindings.get(sessionID);
  if (previous?.get(sessionID)?.target !== root) {
    previous?.clear();
    launchBindings.delete(sessionID);
    const binding = new Grants(port, "launch");
    try { binding.enable(sessionID, root); }
    catch { return send(res, 500, { message: "Could not prepare simulator launch for this chat." }); }
    launchBindings.set(sessionID, binding);
  }
  return send(res, 200, simulatorState());
}

function validInstallTarget(target: unknown): target is InstallTarget {
  if (!target || typeof target !== "object" || Array.isArray(target) || Object.keys(target).length !== 3) return false;
  const { avd, serial, transportID } = target as Partial<InstallTarget>;
  return validAvdName(avd) && typeof serial === "string" && /^emulator-[0-9]{1,5}(?![\s\S])/.test(serial) &&
    typeof transportID === "string" && /^[1-9][0-9]{0,19}(?![\s\S])/.test(transportID);
}

async function agentApk(req: http.IncomingMessage, res: http.ServerResponse, action: "launch" | "install-target" | "install") {
  const sessionID = req.headers["x-android-session"];
  const callerID = req.headers["x-android-caller"] ?? sessionID;
  const authorized = () => validSession(sessionID) && sessionID === callerID && req.headers.authorization !== `Bearer ${token}`
    ? launchBindings.get(sessionID)?.authenticate(sessionID, req.headers.authorization) : undefined;
  const binding = authorized();
  const unauthorized = () => send(res, 401, { message: "The APK operation is not bound to this chat." });
  if (!binding) return unauthorized();
  const value = await json(req, 12 * 1024);
  if (aborted(req, res)) return;
  if (shuttingDown || authorized() !== binding) return unauthorized();
  const encoded = req.headers["x-android-directory"];
  const directory = typeof encoded === "string" ? Buffer.from(encoded, "base64url").toString("utf8") : "";
  if (!directory || Buffer.from(directory, "utf8").toString("base64url") !== encoded ||
      directory !== binding.target || canonicalDirectory(directory) !== binding.target) {
    return send(res, 403, { message: "The APK binding does not match the current chat directory. Open the Android Devices panel in this chat." });
  }
  const bound = () => !shuttingDown && authorized() === binding && canonicalDirectory(directory) === binding.target;
  const invalid = () => send(res, 400, { message: "Invalid APK operation request." });
  if (!value) return invalid();
  if (action === "launch") {
    if (Object.keys(value).length !== 1 || !validApkPath(value.apkPath)) return invalid();
    if (mirrorRequests || activeInstall) return send(res, 409, { message: "Wait for the current mirroring or APK operation to finish." });
    const result = simulator.launch(binding.sessionID, directory, value.apkPath, bound);
    return send(res, result.status, result.status === 202 ? { ok: true } : { message: result.message });
  }
  const cancel = new AbortController();
  const disconnected = () => aborted(req, res) || cancel.signal.aborted;
  const onClose = () => cancel.abort();
  res.once("close", onClose);
  const signal = AbortSignal.any([cancel.signal, shutdownSignal.signal, AbortSignal.timeout(action === "install" ? 90_000 : 10_000)]);
  const allowed = () => !disconnected() && !signal.aborted && bound();
  try {
    if (action === "install-target") {
      if (Object.keys(value).length !== 1 || !validAvdName(value.avd)) return invalid();
      const target = await resolveInstallTarget(value.avd, signal);
      if (!allowed()) throw new Error("The AVD or chat binding changed.");
      return send(res, 200, target);
    }
    const { apkPath, target } = value;
    if (Object.keys(value).length !== 2 || !validApkPath(apkPath) || !validInstallTarget(target)) return invalid();
    if (activeInstall || simulator.state.status === "starting" || simulator.state.status === "stopping") {
      return send(res, 409, { message: "Wait for the current APK operation to finish." });
    }
    const operation = async () => {
      const staged = await stageApk(directory, apkPath, signal);
      try {
        if (!allowed()) throw new Error("The AVD or chat binding changed.");
        await installApkOnAvd(target, staged.path, allowed, signal);
      } finally { await staged.dispose().catch(() => {}); }
    };
    const installing = activeInstall = operation();
    try { await installing; }
    finally { activeInstall = undefined; }
    if (!allowed()) throw new Error("The chat binding changed during APK installation.");
    return send(res, 200, { ok: true });
  } catch (error) {
    if (!disconnected()) send(res, 409, { message: error instanceof Error ? error.message : "The APK operation failed." });
  } finally { res.off("close", onClose); }
}

function agentWrite(action: AgentWrite["action"], value: Awaited<ReturnType<typeof json>>): AgentWrite | null {
  if (!value || typeof value.target !== "string") return null;
  const { target, width, height, x, y, x1, y1, x2, y2, durationMs } = value;
  if (action === "back") return { action, target };
  if (action === "tap-element") {
    const { by, value: selector } = value;
    return (by === "text" || by === "resource-id") && typeof selector === "string" && /\S/.test(selector)
      ? { action, target, by, value: selector } : null;
  }
  const dimension = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 16384;
  const coordinate = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1;
  if (!dimension(width) || !dimension(height)) return null;
  if (action === "tap") return coordinate(x) && coordinate(y) ? { action, target, width, height, x, y } : null;
  if (!coordinate(x1) || !coordinate(y1) || !coordinate(x2) || !coordinate(y2) ||
      typeof durationMs !== "number" || !Number.isInteger(durationMs) || durationMs < 50 || durationMs > 500) return null;
  return { action, target, width, height, x1, y1, x2, y2, durationMs };
}

async function agent(req: http.IncomingMessage, res: http.ServerResponse, action: AgentAction) {
  const sessionID = req.headers["x-android-session"];
  // Плагин подтверждает родство; сервис проверяет токен владельца и разделяет наблюдения.
  const callerID = req.headers["x-android-caller"] ?? sessionID;
  const grant = validSession(sessionID) && req.headers.authorization !== `Bearer ${token}`
    ? grants.authenticate(sessionID, req.headers.authorization) : undefined;
  if (!grant || !validSession(sessionID) || !validSession(callerID)) return send(res, 401, { message: "Agent access is not authorized." });
  const active = controller.activeTarget();
  if (!active || active.target !== grant.target) return conflict(res);
  const { target, transportID } = active;
  let closed = false;
  res.once("close", () => { closed = true; });
  const disconnected = () => closed || aborted(req, res);
  const granted = () => !disconnected() && grants.get(sessionID) === grant &&
    controller.activeTarget()?.target === target;
  if (action === "layout" || action === "screenshot") {
    const verify = async () => granted() && await controller.verifyTransport(active) && granted();
    const denied = () => disconnected() ? undefined : conflict(res);
    try {
      if (!await verify()) return denied();
      let layout: unknown;
      let before;
      if (action === "layout") {
        ({ geometry: before } = await controller.agentCapture(transportID));
        if (!await verify()) return denied();
        layout = await controller.agentLayout(active);
        if (!await verify()) return denied();
      }
      const { data, geometry } = await controller.agentCapture(transportID);
      if (!await verify() || !granted()) return denied();
      if (before && !sameGeometry(before, geometry)) {
        return send(res, 409, { message: "The display geometry changed. Read the screen again." });
      }
      grant.observations.set(callerID, geometry);
      const { width, height } = geometry;
      if (action === "layout") return send(res, 200, { target, width, height, layout });
      res.writeHead(200, {
        "Content-Type": "image/png", "Content-Length": String(data.length), "Cache-Control": "no-store",
        "x-android-target": target, "x-android-width": String(width), "x-android-height": String(height),
      });
      return res.end(data);
    } catch (error) {
      if (granted()) {
        try { await controller.verifyTransport(active); } catch { /* verification failed; do not return data */ }
      }
      if (!granted()) return denied();
      return send(res, 502, {
        message: error instanceof Error && action === "layout" &&
          (error.message.startsWith("Android CLI") || error.message.startsWith("Simulator ADB"))
          ? error.message : action === "layout" ? "Could not read the device layout or display." : "Could not capture the device screen.",
      });
    }
  }
  const epoch = writeEpoch;
  const blocked = manualTakeovers > 0 || controller.hasManualControl();
  const observed = grant.observations.get(callerID);
  const write = agentWrite(action, await json(req));
  if (disconnected()) return;
  if (!write) return send(res, 400, { message: "Invalid agent input." });
  if (!observed) return send(res, 409, { message: "Read the device screen before sending input." });
  return serial(async () => {
    if (disconnected()) return;
    const permitted = () => granted() && !blocked && manualTakeovers === 0 && writeEpoch === epoch;
    if (!permitted()) return conflict(res);
    try { if (!await controller.verifyTransport(active)) return conflict(res); }
    catch { return send(res, 502, { message: "Could not verify the active device transport." }); }
    const result = await controller.agentInput(write, active, observed, permitted);
    if (!disconnected()) send(res, result.status, result.message ? { message: result.message } : { ok: true });
  });
}

async function route(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const key = `${req.method} ${url.pathname}`;
  if (req.method === "POST") {
    if (url.pathname === "/agent/launch") return agentApk(req, res, "launch");
    if (url.pathname === "/agent/install-target") return agentApk(req, res, "install-target");
    if (url.pathname === "/agent/install") return agentApk(req, res, "install");
  }
  const action = agentRoutes.get(key);
  if (action) return agent(req, res, action);
  if (req.headers.authorization !== `Bearer ${token}`) {
    return send(res, 401, url.pathname === "/agent-access" || url.pathname.startsWith("/avds")
      ? { message: "Unauthorized." } : { error: "unauthorized" });
  }
  if (key === "GET /avds") return send(res, 200, await avds.list());
  if (key === "POST /avds/start" || key === "POST /avds/stop") {
    const value = await json(req);
    const field = key === "POST /avds/start" ? "name" : "runID";
    if (!value || Object.keys(value).length !== 1 || typeof value[field] !== "string" || !value[field]) {
      return send(res, 400, { message: "Invalid virtual device request." });
    }
    if (shuttingDown) return send(res, 503, { message: "Android Devices is shutting down." });
    try {
      if (field === "name") {
        const runID = await avds.start(value.name as string);
        return send(res, 200, { ok: true, runID });
      }
      avds.stop(value.runID as string);
      return send(res, 200, { ok: true });
    } catch (error) {
      return send(res, 409, { message: error instanceof Error ? error.message : "Virtual device operation failed." });
    }
  }
  if (key === "POST /avds/mirror") {
    const value = await json(req);
    if (!value || Object.keys(value).length !== 2 || typeof value.runID !== "string" || !value.runID ||
        (value.quality !== 1 && value.quality !== 2 && value.quality !== 3)) {
      return send(res, 400, { message: "Invalid virtual device mirroring request." });
    }
    const { runID, quality } = value;
    const revision = controller.mirrorRevision();
    const unavailable = () => send(res, 409, { message: "The virtual device or mirroring is no longer available." });
    if (shuttingDown || revision === null || mirrorRequests || simulator.state.status === "starting") return unavailable();
    const device = await avds.ready(runID);
    if (aborted(req, res)) return;
    if (!device) return unavailable();
    const waitingBlocked = () => shuttingDown || aborted(req, res) || !avds.isRunning(runID, device.name) ||
      controller.mirrorRevision() !== revision || mirrorRequests > 0 || simulator.state.status === "starting";
    let transportID: string | null;
    try { transportID = await awaitAvdDisplay(device.serial, waitingBlocked); }
    catch (error) {
      if (aborted(req, res)) return;
      if (waitingBlocked()) return unavailable();
      return send(res, 503, { message: error instanceof Error ? error.message : "Virtual device screen is not ready." });
    }
    if (!transportID || waitingBlocked()) return unavailable();
    return serial(async () => {
      const blocked = () => shuttingDown || aborted(req, res) || !avds.isRunning(runID, device.name) ||
        controller.mirrorRevision() !== revision || mirrorRequests > 1 || simulator.state.status === "starting";
      if (blocked() || mirrorRequests) return unavailable();
      mirrorRequests++;
      try {
        let current;
        try { current = simulatorTransport(await adbInventory(AbortSignal.timeout(600)), device.serial); }
        catch { return unavailable(); }
        if (blocked() || !current || current.transportID !== transportID || isStandaloneSimulator(current.fields)) return unavailable();
        const status = await controller.select(device.serial, quality, undefined, blocked);
        if (aborted(req, res)) return;
        return status === 200 ? send(res, 200, controller.state) :
          status === 409 || status === 400 ? unavailable() : send(res, status, controller.state);
      } finally { mirrorRequests--; }
    });
  }
  if (key === "GET /agent-access") return agentAccess(res, url);
  if (key === "GET /simulator") return send(res, 200, simulatorState());
  if (key === "POST /simulator/bind") return simulatorBind(req, res);
  if (key === "POST /simulator/stop") {
    const value = await json(req);
    if (!value || Object.keys(value).length !== 1 || typeof value.runID !== "string" || !value.runID) {
      return send(res, 400, { message: "Invalid simulator stop request." });
    }
    if (!await simulator.stopOwned(value.runID)) return send(res, 409, { message: "The owned simulator changed. Refresh its status." });
    return send(res, 200, simulatorState());
  }
  if (key === "GET /health") return send(res, 200, { ok: true });
  if (key === "GET /state") {
    return serial(async () => { const ok = await controller.scan(); send(res, ok ? 200 : 500, controller.state); });
  }
  if (key === "POST /select") {
    let value: unknown;
    try { value = JSON.parse(await body(req)); } catch {
      return send(res, 400, { ...controller.state, message: "Invalid request." });
    }
    const selected = value && typeof value === "object" && "serial" in value ? value.serial : null;
    if (typeof selected !== "string" || !selected) {
      return send(res, 400, { ...controller.state, message: "Select a device." });
    }
    const quality = value && typeof value === "object" && "quality" in value ? value.quality : 1;
    if (quality !== 1 && quality !== 2 && quality !== 3) {
      return send(res, 400, { ...controller.state, message: "Invalid mirroring quality." });
    }
    const sessionID = value && typeof value === "object" && "sessionID" in value ? value.sessionID : null;
    if (sessionID !== null && !validSession(sessionID)) {
      return send(res, 400, { ...controller.state, message: "Invalid chat ID." });
    }
    return manualMirror(async () => {
      if (aborted(req, res)) return;
      const status = await controller.select(selected, quality, ({ target }) => {
        if (controller.owns(selected)) {
          const owner = simulator.ownerFor(selected);
          if (owner) {
            publishAccess(owner, target);
            emitAccessChanged(owner);
          }
        } else if (sessionID !== null) publishAccess(sessionID, target);
      }, () => simulator.blocksSelection(selected));
      if (!aborted(req, res)) send(res, status, controller.state);
    });
  }
  if (key === "POST /stop") {
    return manualMirror(() => { controller.stop(); send(res, 200, controller.state); });
  }
  if (key === "POST /navigation") {
    let value: unknown;
    try { value = JSON.parse(await body(req)); } catch {
      return send(res, 400, { ...controller.state, message: "Invalid navigation request." });
    }
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some((key) => key !== "action" && key !== "serial") ||
        !("action" in value) || !("serial" in value) ||
        (value.action !== "back" && value.action !== "home" && value.action !== "recents" &&
          value.action !== "volume-down" && value.action !== "volume-up") ||
        typeof value.serial !== "string" || !value.serial) {
      return send(res, 400, { ...controller.state, message: "Invalid navigation request." });
    }
    const { action, serial: target } = value;
    const viewer = String(req.headers["x-surface-viewer"] ?? "");
    return serial(async () => {
      const result = await controller.navigation(action, target, viewer);
      send(res, result.status, result.message ? { ...controller.state, message: result.message } : controller.state);
    });
  }
  if (key === "GET /surface/frame") {
    const after = Math.max(0, Number(url.searchParams.get("after")) || 0);
    const wait = Math.max(0, Math.min(SURFACE_FRAME_WAIT_MS, Number(url.searchParams.get("wait")) || 0));
    const frame = await controller.nextFrame(after, wait);
    if (res.destroyed) return;
    if (!frame) { res.writeHead(204, { "Cache-Control": "no-store" }); return res.end(); }
    res.writeHead(200, {
      "Content-Type": frame.mime, "Content-Length": String(frame.data.length), "Cache-Control": "no-store",
      "x-surface-seq": String(frame.seq), "x-surface-width": String(frame.width), "x-surface-height": String(frame.height),
    });
    return res.end(frame.data);
  }
  if (key === "POST /surface/input") {
    const batch = readSurfaceInputBatch(await body(req));
    if (!batch) return send(res, 400, { error: "bad input batch" });
    const seq = Number(req.headers["x-surface-frame-seq"] ?? "0");
    const viewer = String(req.headers["x-surface-viewer"] ?? "");
    return serial(async () => {
      const status = await controller.input(batch.events, seq, viewer);
      send(res, status, status === 200 ? { ok: true } : { error: status === 409 ? "stale frame" :
        status === 422 ? "Text cannot be sent through ADB input; check its length and unsupported characters." : "input failed" });
    });
  }
  if (key === "POST /surface/control") {
    const notice = readSurfaceControlNotice(await body(req));
    if (!notice) return send(res, 400, { error: "bad control notice" });
    const takeover = notice.controller === "user";
    if (takeover) {
      writeEpoch++;
      manualTakeovers++;
    }
    return serial(() => {
      if (takeover) manualTakeovers--;
      controller.control(notice.controller, notice.viewer);
      send(res, 200, { ok: true });
    });
  }
  if (key === "POST /surface/resize") return send(res, 400, { error: "fixed size" });
  return send(res, 404, { error: "not found" });
}

const server = http.createServer((req, res) => {
  void route(req, res).catch(() => {
    if (!res.headersSent) send(res, 500, req.url?.startsWith("/avds") ? { message: "Virtual device service error." } : req.url?.startsWith("/agent")
      ? { message: "Agent service error." } : { error: "service error" });
    else res.destroy();
  });
});
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  shutdownSignal.abort();
  for (const binding of launchBindings.values()) binding.clear();
  launchBindings.clear();
  await activeInstall?.catch(() => {});
  await avds.shutdown();
  await simulator.stop();
  await controller.shutdown();
  server.close();
  process.exit(0);
}
process.on("SIGINT", () => { void shutdown(); });
process.on("SIGTERM", () => { void shutdown(); });
server.listen(port, "127.0.0.1");
