// service/main.ts
import http from "node:http";
import { realpathSync, statSync as statSync2 } from "node:fs";
import { isAbsolute as isAbsolute2 } from "node:path";
// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = new WeakMap;
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== undefined)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1000));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;
// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);
// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 60000;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);
// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 30000;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 60000;
var MENTIONS_IDLE_MS = 10 * 60000;
class ServiceHostError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
}
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== undefined)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === undefined ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark })
  };
};
// node_modules/@openchamber/sdk/dist/file-editor.js
var patternExpressions = new Map;
// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 60000;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
var HOST_PUSH_TYPES = new Set([
  "workspace",
  "shells",
  "ready",
  "directory",
  "session",
  "connection",
  "settings",
  "session-lifecycle",
  "item",
  "resolve",
  "action",
  "service-event",
  "status-control-event",
  "popover-closed",
  "file-open",
  "file-snapshot",
  "file-saved",
  "generate-late",
  "microphone-audio",
  "microphone-ended"
]);
// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 60000;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_FRAME_WAIT_MS = 25000;
var SURFACE_INPUT_BATCH_MAX = 256;
var SURFACE_TEXT_MAX = 64000;
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var isFiniteNumber = (value) => Number(value) === value && Number.isFinite(value);
var isBool = (value) => value === true || value === false;
var isText = (value) => String(value) === value;
var readModifiers = (value) => {
  if (Object(value) !== value || value === null)
    return null;
  const wire = value;
  if (!isBool(wire.alt) || !isBool(wire.ctrl) || !isBool(wire.meta) || !isBool(wire.shift))
    return null;
  return { alt: wire.alt, ctrl: wire.ctrl, meta: wire.meta, shift: wire.shift };
};
var readEvent = (value) => {
  if (value.type === "text") {
    if (!isText(value.text) || value.text.length > SURFACE_TEXT_MAX)
      return null;
    return { type: "text", text: value.text };
  }
  const modifiers = readModifiers(value.modifiers);
  if (!modifiers)
    return null;
  if (value.type === "pointer") {
    if (value.action !== "down" && value.action !== "up" && value.action !== "move")
      return null;
    if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.button) || !isFiniteNumber(value.buttons))
      return null;
    return { type: "pointer", action: value.action, x: value.x, y: value.y, button: value.button, buttons: value.buttons, modifiers };
  }
  if (value.type === "wheel") {
    if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.deltaX) || !isFiniteNumber(value.deltaY))
      return null;
    return { type: "wheel", x: value.x, y: value.y, deltaX: value.deltaX, deltaY: value.deltaY, modifiers };
  }
  if (value.type === "key") {
    if (value.action !== "down" && value.action !== "up")
      return null;
    if (!isText(value.key) || !isText(value.code) || value.key.length > 64 || value.code.length > 64)
      return null;
    if (value.keyCode === undefined)
      return { type: "key", action: value.action, key: value.key, code: value.code, modifiers };
    if (!isFiniteNumber(value.keyCode) || !Number.isInteger(value.keyCode) || value.keyCode < 0 || value.keyCode > 255)
      return null;
    return { type: "key", action: value.action, key: value.key, code: value.code, keyCode: value.keyCode, modifiers };
  }
  return null;
};
var readSurfaceInputBatch = (body) => {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (Object(parsed) !== parsed || parsed === null || !Array.isArray(parsed.events))
    return null;
  if (parsed.events.length > SURFACE_INPUT_BATCH_MAX)
    return null;
  const events = [];
  for (const item of parsed.events) {
    if (Object(item) !== item || item === null)
      return null;
    const event = readEvent(item);
    if (!event)
      return null;
    events.push(event);
  }
  return { events };
};
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
var readSurfaceControlNotice = (body) => {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (Object(parsed) !== parsed || parsed === null)
    return null;
  const { controller, viewer } = parsed;
  if (!isText(controller) || !CONTROLLERS.has(controller))
    return null;
  const notice = { controller };
  if (controller === "user" && isText(viewer) && viewer.length > 0)
    notice.viewer = viewer;
  return notice;
};
// service/controller.ts
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
var MAX_FRAME = 8000000;
var CLEAR_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQUFAAAADEAGEplfmwAAAAAElFTkSuQmCC", "base64");
var SNAPSHOT_DELAY_MS = 100;
var MAX_INPUT_BYTES = 16000;
var keySegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function transportableText(text) {
  return Buffer.byteLength(text, "utf8") <= MAX_INPUT_BYTES && !text.includes("\x00") && !text.includes("%s") && [...text].every((char) => {
    const code = char.codePointAt(0);
    return code < 55296 || code > 57343;
  });
}
function shellWord(text) {
  return `'${text.replace(/'/g, "'\\''")}'`;
}
function sameGeometry(a, b) {
  return a.width === b.width && a.height === b.height && a.inputWidth === b.inputWidth && a.inputHeight === b.inputHeight;
}
function elementPoint(layout, input, geometry) {
  const invalid = { status: 502, message: "Android CLI did not return a valid flat layout." };
  const unavailable = { status: 422, message: "The matching element cannot be tapped." };
  if (!Array.isArray(layout))
    return invalid;
  const matches = [];
  for (const item of layout) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      return invalid;
    const node = item;
    if ("children" in node && (!Array.isArray(node.children) || node.children.length !== 0) || ["hidden", "off-screen"].some((key) => (key in node) && typeof node[key] !== "boolean") || ["text", "resource-id"].some((key) => (key in node) && typeof node[key] !== "string"))
      return invalid;
    if (node.hidden !== true && node["off-screen"] !== true && node[input.by] === input.value)
      matches.push(node);
  }
  if (!matches.length)
    return { status: 422, message: "No visible element matches the selector." };
  if (matches.length !== 1)
    return { status: 422, message: "More than one visible element matches the selector." };
  const { interactions, bounds } = matches[0];
  if (interactions !== undefined && (!Array.isArray(interactions) || interactions.some((item) => typeof item !== "string")))
    return invalid;
  if (!interactions?.includes("CLICKABLE"))
    return unavailable;
  const rect = typeof bounds === "string" && /^\[(\d+),(\d+)\]\[(\d+),(\d+)\](?![\s\S])/.exec(bounds);
  if (!rect)
    return unavailable;
  const [left, top, right, bottom] = rect.slice(1).map(Number);
  if (left >= right || top >= bottom || right > geometry.inputWidth || bottom > geometry.inputHeight)
    return unavailable;
  return { point: [String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2))] };
}
function simulatorLayout(stdout) {
  const value = JSON.parse(stdout);
  if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray(value.nodes))
    throw new Error("Invalid layout");
  const nodes = value.nodes;
  if (nodes.length > 1e4)
    throw new Error("Invalid layout");
  return nodes.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error("Invalid node");
    const node = item;
    if (typeof node.cls !== "string" || ["text", "resourceId", "desc"].some((key) => (key in node) && typeof node[key] !== "string") || !Array.isArray(node.bounds) || node.bounds.length !== 4 || node.bounds.some((n) => !Number.isInteger(n) || n < 0 || n > 16384) || "flags" in node && (!Array.isArray(node.flags) || node.flags.some((flag) => typeof flag !== "string"))) {
      throw new Error("Invalid node");
    }
    const [left, top, right, bottom] = node.bounds;
    const flags = node.flags ?? [];
    const interactions = [
      ...flags.includes("clickable") ? ["CLICKABLE"] : [],
      ...flags.includes("longClickable") ? ["LONG_CLICKABLE"] : [],
      ...flags.includes("editable") ? ["EDITABLE"] : []
    ];
    return {
      class: node.cls,
      ...node.text !== undefined ? { text: node.text } : {},
      ...node.resourceId !== undefined ? { "resource-id": node.resourceId } : {},
      ...node.desc !== undefined ? { "content-desc": node.desc } : {},
      bounds: `[${left},${top}][${right},${bottom}]`,
      interactions,
      state: flags.includes("focused") ? ["FOCUSED"] : []
    };
  });
}
function displaySize(stdout) {
  const size = [...stdout.matchAll(/(?:Physical|Override) size:\s*(\d+)x(\d+)/g)].at(-1);
  const width = Number(size?.[1]), height = Number(size?.[2]);
  if (!(width > 0 && width <= 16384 && height > 0 && height <= 16384))
    throw new Error("size");
  return { width, height };
}
async function awaitAvdDisplay(serial, blocked) {
  let transportID;
  for (let attempt = 0;attempt < 3; attempt++) {
    if (blocked())
      return null;
    try {
      const records = await adbInventory(AbortSignal.timeout(600));
      if (blocked())
        return null;
      const device = simulatorTransport(records, serial);
      const nextTransportID = device?.transportID;
      if (!device || !nextTransportID || isStandaloneSimulator(device.fields) || transportID && nextTransportID !== transportID)
        return null;
      transportID = nextTransportID;
      const stdout = await new Promise((resolve, reject) => {
        execFile("adb", ["-t", nextTransportID, "shell", "wm", "size"], { timeout: 600, env: childEnvironment() }, (error, output) => error ? reject(error) : resolve(output));
      });
      if (blocked())
        return null;
      displaySize(stdout);
      return nextTransportID;
    } catch {
      if (blocked())
        return null;
      if (attempt < 2)
        await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }
  throw new Error("The virtual device's screen size is not ready yet. Try mirroring again.");
}
function deviceRecords(stdout) {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^(\S+)\s+device(?:\s+(.*))?$/);
    if (!match)
      return [];
    const model = isStandaloneSimulator(match[2]?.split(/\s+/) ?? []) ? "Android Simulator" : match[2]?.match(/(?:^|\s)model:(\S+)/)?.[1]?.replace(/_/g, " ");
    const transportID = match[2]?.match(/(?:^|\s)transport_id:([1-9][0-9]{0,18})(?=\s|$)/)?.[1] ?? null;
    return [{ serial: match[1], label: model ? `${model} (${match[1]})` : match[1], transportID }];
  });
}
function childEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENCHAMBER|OPENCODE)_/.test(key)));
}
async function adbInventory(signal) {
  signal?.throwIfAborted();
  const stdout = await new Promise((resolve, reject) => {
    execFile("adb", ["devices", "-l"], { timeout: 5000, signal, env: childEnvironment() }, (error, output) => error ? reject(error) : resolve(output));
  });
  return stdout.split(/\r?\n/).flatMap((line) => {
    const [serial, status, ...fields] = line.trim().split(/\s+/);
    if (!status || line === "List of devices attached" || line.startsWith("*"))
      return [];
    return [{
      serial,
      status,
      fields,
      transportID: fields.find((field) => /^transport_id:[1-9][0-9]{0,18}$/.test(field))?.slice(13)
    }];
  });
}
function simulatorTransport(records, serial) {
  const matching = records.filter((record) => record.serial === serial);
  if (matching.length !== 1)
    return null;
  const [device] = matching;
  return device.status === "device" && device.transportID && records.filter((record) => record.transportID === device.transportID).length === 1 ? device : null;
}
function jpegSize(data) {
  let i = 2;
  while (i + 3 < data.length) {
    if (data[i] !== 255)
      return null;
    while (data[i] === 255)
      i++;
    const marker = data[i++];
    if (marker === 217 || marker === 218)
      return null;
    if (marker === 1 || marker >= 208 && marker <= 215)
      continue;
    if (i + 1 >= data.length)
      return null;
    const length = data.readUInt16BE(i);
    if (length < 2 || i + length > data.length)
      return null;
    if (marker >= 192 && marker <= 195 || marker >= 197 && marker <= 199 || marker >= 201 && marker <= 203 || marker >= 205 && marker <= 207) {
      if (length < 7)
        return null;
      const height = data.readUInt16BE(i + 3);
      const width = data.readUInt16BE(i + 5);
      return width && height ? { width, height } : null;
    }
    i += length;
  }
  return null;
}
function pngSize(data) {
  if (data.length < 45 || data.length > MAX_FRAME || !data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || data.readUInt32BE(8) !== 13 || data.toString("ascii", 12, 16) !== "IHDR")
    return null;
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
  if (!width || !height || width > 16384 || height > 16384)
    return null;
  let offset = 8;
  let hasImageData = false;
  while (offset + 12 <= data.length) {
    const length = data.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > data.length)
      return null;
    const type = data.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT" && length > 0)
      hasImageData = true;
    if (type === "IEND") {
      return hasImageData && length === 0 && end === data.length ? { width, height } : null;
    }
    offset = end;
  }
  return null;
}

class Controller {
  emit;
  onTargetLost;
  state = { devices: [], selectedSerial: null, status: "idle", message: null, quality: 1, source: null };
  frame = null;
  sequence = 0;
  clearSeq = 0;
  frames = new Map;
  generation = 0;
  mirrorIntent = 0;
  owned = null;
  ownedMirror = null;
  gesture = null;
  target = null;
  selectedTransport = null;
  onFirstFrame;
  children = [];
  commands = new Set;
  scans = new Set;
  cancellations = new Set;
  pending = null;
  controllerViewer = null;
  controlRevision = 0;
  wheelSupported = null;
  motionSupport = null;
  display = { width: 0, height: 0 };
  waiters = new Set;
  startupTimer = null;
  snapshotTimer = null;
  constructor(emit, onTargetLost = () => {}) {
    this.emit = emit;
    this.onTargetLost = onTargetLost;
  }
  run(args, scan = false, executable = "adb", maxBuffer = 1024 * 1024) {
    const commands = scan ? this.scans : this.commands;
    return new Promise((resolve, reject) => {
      const child = execFile(executable, args, { timeout: 5000, maxBuffer, env: childEnvironment() }, (error, stdout) => {
        commands.delete(child);
        if (error)
          reject(error);
        else
          resolve(stdout);
      });
      commands.add(child);
    });
  }
  transition(status, message) {
    this.state.status = status;
    this.state.message = message;
    const { selectedSerial, quality, source } = this.state;
    try {
      this.emit({ selectedSerial, status, message, quality, source });
    } catch {}
  }
  probeMotion(serial) {
    return new Promise((resolve, reject) => {
      const child = execFile("adb", ["-s", serial, "shell", "input"], { timeout: 5000, maxBuffer: 1024 * 1024, env: childEnvironment() }, (error, stdout, stderr) => {
        this.commands.delete(child);
        const help = `${stdout}
${stderr}`;
        const recognized = /(?:^|\n)\s*Usage:\s*input(?:\s|$)/i.test(help) && /(?:^|\n)\s*tap\s+</m.test(help) && /(?:^|\n)\s*swipe\s+</m.test(help);
        if (error && (typeof error.code !== "number" || error.killed || error.signal) || /(?:^|\n)\s*(?:adb(?:\.exe)?:|error:\s*(?:device|no devices|closed|protocol|transport))/i.test(help) || !recognized) {
          reject(error ?? new Error("Unrecognized input help"));
        } else {
          resolve(/(?:^|\n)\s*motionevent\s+</m.test(help));
        }
      });
      this.commands.add(child);
    });
  }
  clear() {
    this.generation++;
    this.target = null;
    this.selectedTransport = null;
    this.onFirstFrame = undefined;
    this.onTargetLost(false);
    this.wheelSupported = null;
    this.motionSupport = null;
    if (this.startupTimer)
      clearTimeout(this.startupTimer);
    this.startupTimer = null;
    if (this.snapshotTimer)
      clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    if (this.frame)
      this.clearSeq = ++this.sequence;
    this.frame = null;
    this.state.source = null;
    this.frames.clear();
    for (const child of this.children)
      child.kill();
    this.children = [];
    for (const child of this.commands)
      child.kill();
    this.commands.clear();
    this.clearInput();
    this.ownedMirror = null;
    for (const wake of this.waiters)
      wake();
  }
  publish(data, mime, size) {
    this.frame = { data, mime, seq: ++this.sequence, ...size };
    this.frames.set(this.frame.seq, size);
    while (this.frames.size > 128)
      this.frames.delete(this.frames.keys().next().value);
    if (this.startupTimer)
      clearTimeout(this.startupTimer);
    this.startupTimer = null;
    const source = mime === "image/jpeg" ? "video" : "snapshots";
    const sourceChanged = this.state.source !== source;
    this.state.source = source;
    if (this.state.status !== "live") {
      this.target = randomUUID();
      const onFirstFrame = this.onFirstFrame;
      this.onFirstFrame = undefined;
      const serial = this.state.selectedSerial;
      const transportID = this.selectedTransport;
      if (serial && transportID)
        onFirstFrame?.({ target: this.target, serial, transportID });
      this.transition("live", null);
    } else if (sourceChanged) {
      this.transition(this.state.status, this.state.message);
    }
    for (const wake of this.waiters)
      wake();
  }
  screenshot(selector, device) {
    return new Promise((resolve, reject) => {
      const child = execFile("adb", [selector, device, "exec-out", "screencap", "-p"], { timeout: 5000, maxBuffer: MAX_FRAME, encoding: "buffer", env: childEnvironment() }, (error, stdout) => {
        this.commands.delete(child);
        if (error)
          reject(error);
        else
          resolve(stdout);
      });
      this.commands.add(child);
    });
  }
  resizePng(data, size) {
    return new Promise((resolve, reject) => {
      const child = execFile("ffmpeg", [
        "-loglevel",
        "error",
        "-f",
        "png_pipe",
        "-i",
        "pipe:0",
        "-vf",
        `scale=${size.width}:${size.height}`,
        "-frames:v",
        "1",
        "-c:v",
        "png",
        "-f",
        "image2pipe",
        "pipe:1"
      ], { timeout: 1000, maxBuffer: MAX_FRAME, encoding: "buffer" }, (error, stdout) => {
        this.commands.delete(child);
        if (error)
          reject(error);
        else
          resolve(stdout);
      });
      this.commands.add(child);
      child.stdin?.on("error", () => {});
      child.stdin?.end(data);
    });
  }
  activeTarget() {
    const serial = this.state.selectedSerial;
    const transportID = this.selectedTransport;
    return this.state.status === "live" && serial && this.target && transportID ? { target: this.target, serial, transportID } : null;
  }
  async listDevices() {
    return deviceRecords(await this.run(["devices", "-l"], true));
  }
  mirrorRevision() {
    return this.state.status === "live" || this.state.status === "starting" ? null : this.mirrorIntent;
  }
  noteMirrorIntent() {
    this.mirrorIntent++;
  }
  owns(serial) {
    return this.owned?.serial === serial;
  }
  attachOwned(pinned, revision, display, data, onFirstFrame) {
    if (pinned.signal.aborted || this.mirrorRevision() !== revision || !pngSize(data))
      return false;
    this.owned = pinned;
    this.startOwnedMirror(pinned, 1, display, data, onFirstFrame);
    return true;
  }
  detachOwned(pinned) {
    if (this.owned !== pinned)
      return;
    if (this.ownedMirror === pinned)
      this.stop();
    this.owned = null;
    this.state.devices = this.state.devices.filter(({ serial }) => serial !== pinned.serial);
  }
  async verifyOwned(pinned) {
    const generation = this.generation;
    const valid = await confirmSimulator(pinned, pinned.signal);
    if (generation !== this.generation || this.ownedMirror !== pinned)
      return false;
    if (valid)
      return true;
    this.loseOwnedMirror();
    return false;
  }
  loseOwnedMirror() {
    this.onTargetLost(true);
    this.clear();
    this.state.selectedSerial = null;
    this.transition("error", "The simulator ADB transport changed or disconnected.");
  }
  startOwnedMirror(pinned, quality, display, data, onFirstFrame) {
    this.clear();
    const generation = this.generation;
    this.ownedMirror = pinned;
    this.state.selectedSerial = pinned.serial;
    this.state.quality = quality;
    this.selectedTransport = pinned.transportID;
    this.onFirstFrame = onFirstFrame;
    this.display = display;
    this.transition("starting", null);
    this.publish(data, "image/png", pngSize(data));
    const snapshot = async () => {
      if (generation !== this.generation)
        return;
      try {
        if (!await this.verifyOwned(pinned) || generation !== this.generation)
          return;
        const frame = await this.screenshot("-t", pinned.transportID);
        if (generation !== this.generation || !await this.verifyOwned(pinned) || generation !== this.generation)
          return;
        const size = pngSize(frame);
        if (!size)
          throw new Error("Invalid PNG");
        this.publish(frame, "image/png", size);
      } catch {
        if (generation === this.generation)
          this.loseOwnedMirror();
      }
      if (generation === this.generation)
        this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
    };
    this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
  }
  verifyRecords(active, records) {
    const sameSerial = records.filter((device) => device.serial === active.serial);
    if (sameSerial.length === 1 && sameSerial[0].transportID === active.transportID)
      return true;
    this.target = null;
    this.selectedTransport = null;
    this.onFirstFrame = undefined;
    this.onTargetLost(true);
    return false;
  }
  async verifyTransport(active) {
    if (this.activeTarget()?.target !== active.target)
      return false;
    if (this.ownedMirror)
      return await this.verifyOwned(this.ownedMirror) && this.activeTarget()?.target === active.target;
    const records = await this.listDevices();
    return this.activeTarget()?.target === active.target && this.verifyRecords(active, records);
  }
  hasManualControl() {
    return this.controllerViewer !== null || this.pending !== null;
  }
  async agentCapture(transportID) {
    const [data, display] = await Promise.all([
      this.screenshot("-t", transportID),
      this.run(["-t", transportID, "shell", "wm", "size"]).then(displaySize)
    ]);
    const size = pngSize(data);
    if (!size)
      throw new Error("Invalid PNG");
    const rotated = size.width > size.height !== display.width > display.height;
    const geometry = {
      ...size,
      inputWidth: rotated ? display.height : display.width,
      inputHeight: rotated ? display.width : display.height
    };
    return { data, geometry };
  }
  async agentLayout(active, flat = false) {
    if (this.ownedMirror && this.ownedMirror.serial === active.serial && this.ownedMirror.transportID === active.transportID) {
      let stdout2;
      try {
        stdout2 = await this.run(["-t", active.transportID, "shell", "uiautomator", "dump"], false, "adb", 1024 * 1024);
      } catch {
        throw new Error("Simulator ADB could not read the device layout.");
      }
      try {
        return simulatorLayout(stdout2);
      } catch {
        throw new Error("Simulator ADB did not return a valid flat layout.");
      }
    }
    if (this.owns(active.serial))
      throw new Error("Simulator ADB transport is no longer active.");
    let stdout;
    try {
      stdout = await this.run(["layout", `--device=${active.serial}`, ...flat ? ["--flat", "--full"] : []], false, "android", 1024 * 1024);
    } catch (error) {
      if (error.code === "ENOENT") {
        throw new Error("Android CLI not found. Install Android CLI and add it to PATH.");
      }
      throw new Error("Could not read the device layout.");
    }
    try {
      const layout = JSON.parse(stdout);
      if (!flat && (!layout || typeof layout !== "object"))
        throw new Error("Invalid layout");
      return layout;
    } catch {
      throw new Error("Android CLI did not return a valid JSON layout.");
    }
  }
  async agentInput(input, active, observed, permitted) {
    const canWrite = () => permitted() && this.activeTarget()?.target === input.target && !this.hasManualControl();
    const denied = { status: 409, message: "The agent no longer has control of this device." };
    const stale = { status: 409, message: "The display geometry changed. Read the screen again." };
    const verify = async () => canWrite() && await this.verifyTransport(active) && canWrite();
    if (!canWrite())
      return denied;
    let args;
    if (input.action === "back") {
      args = ["keyevent", "KEYCODE_BACK"];
    } else {
      if (!observed || input.action !== "tap-element" && (observed.width !== input.width || observed.height !== input.height))
        return stale;
      let current;
      const captureFailed = async () => {
        try {
          if (!await verify())
            return denied;
        } catch {}
        return canWrite() ? { status: 500, message: "Could not verify the display geometry." } : denied;
      };
      const transportFailed = { status: 502, message: "Could not verify the active device transport." };
      try {
        ({ geometry: current } = await this.agentCapture(active.transportID));
      } catch {
        return captureFailed();
      }
      if (!canWrite())
        return denied;
      if (!sameGeometry(current, observed))
        return stale;
      if (input.action === "tap-element") {
        try {
          if (!await verify())
            return denied;
        } catch {
          return transportFailed;
        }
        if (!canWrite())
          return denied;
        let layout;
        let layoutError;
        try {
          layout = await this.agentLayout(active, true);
        } catch (error) {
          layoutError = error instanceof Error ? error : new Error("Could not read the device layout.");
        }
        try {
          if (!await verify())
            return denied;
        } catch {
          return transportFailed;
        }
        if (!canWrite())
          return denied;
        if (layoutError)
          return { status: 502, message: layoutError.message };
        let after;
        try {
          ({ geometry: after } = await this.agentCapture(active.transportID));
        } catch {
          return captureFailed();
        }
        try {
          if (!await verify())
            return denied;
        } catch {
          return transportFailed;
        }
        if (!canWrite())
          return denied;
        if (!sameGeometry(current, after))
          return stale;
        const result = elementPoint(layout, input, after);
        if (!("point" in result))
          return result;
        args = ["tap", ...result.point];
      } else {
        const point = (x, y) => [
          String(Math.round(x * (current.inputWidth - 1))),
          String(Math.round(y * (current.inputHeight - 1)))
        ];
        args = input.action === "tap" ? ["tap", ...point(input.x, input.y)] : ["swipe", ...point(input.x1, input.y1), ...point(input.x2, input.y2), String(input.durationMs)];
        try {
          if (!await verify())
            return denied;
        } catch {
          return transportFailed;
        }
      }
    }
    if (!canWrite())
      return denied;
    try {
      await this.run(["-t", active.transportID, "shell", "input", ...args]);
      return { status: 200 };
    } catch {
      try {
        if (!await verify())
          return denied;
      } catch {}
      return { status: 500, message: "Could not send the agent action to the device." };
    }
  }
  stop() {
    this.noteMirrorIntent();
    this.clear();
    this.state.selectedSerial = null;
    this.transition("idle", null);
  }
  async shutdown() {
    this.stop();
    for (const child of this.scans)
      child.kill();
    this.scans.clear();
    await Promise.allSettled(this.cancellations);
  }
  async scanRecords() {
    const generation = this.generation;
    const serial = this.state.selectedSerial;
    const transportID = this.selectedTransport;
    try {
      const records = await this.listDevices();
      this.state.devices = records.map(({ serial: serial2, label }) => ({ serial: serial2, label }));
      if (generation !== this.generation)
        return records;
      if (this.state.selectedSerial && !this.state.devices.some((d) => d.serial === this.state.selectedSerial)) {
        this.clear();
        this.state.selectedSerial = null;
        this.transition("error", "The device is disconnected or not authorized.");
      } else if (this.ownedMirror) {
        const matching = records.filter((record) => record.serial === serial);
        if (matching.length !== 1 || matching[0].transportID !== transportID)
          this.loseOwnedMirror();
      } else if (serial && transportID && this.selectedTransport === transportID) {
        this.verifyRecords({ serial, transportID }, records);
      }
      return records;
    } catch {
      this.state.devices = [];
      if (generation === this.generation) {
        this.clear();
        this.state.selectedSerial = null;
        this.transition("error", "Could not list ADB devices.");
      }
      return null;
    }
  }
  async scan() {
    return await this.scanRecords() !== null;
  }
  async select(serial, quality, onFirstFrame, blocked = () => false) {
    if (blocked())
      return 409;
    const records = await this.scanRecords();
    if (!records)
      return 500;
    if (blocked())
      return 409;
    if (this.owned?.serial === serial) {
      const pinned = this.owned;
      try {
        const frame = await probeSimulator(pinned, pinned.signal);
        if (this.owned !== pinned || blocked())
          return 409;
        this.startOwnedMirror(pinned, quality, frame.display, frame.data, onFirstFrame);
        return 200;
      } catch {
        return 409;
      }
    }
    const selected = records.filter((device) => device.serial === serial);
    if (!selected.length) {
      this.transition(this.state.status, "The device was not found or is not authorized.");
      return 400;
    }
    this.clear();
    await this.waitForCancellation();
    const generation = this.generation;
    this.state.selectedSerial = serial;
    this.state.quality = quality;
    this.selectedTransport = selected.length === 1 ? selected[0].transportID : null;
    this.onFirstFrame = onFirstFrame;
    this.transition("starting", null);
    try {
      const stdout = await this.run(["-s", serial, "shell", "wm", "size"]);
      if (generation !== this.generation)
        return 409;
      this.display = displaySize(stdout);
      const adb = spawn("adb", ["-s", serial, "exec-out", "screenrecord", "--output-format=h264", "-"], { stdio: ["ignore", "pipe", "ignore"], env: childEnvironment() });
      const filter = quality === 1 ? [] : [
        "-vf",
        `scale='max(2,trunc(iw/${quality}/2)*2)':'max(2,trunc(ih/${quality}/2)*2)'`
      ];
      const ffmpeg = spawn("ffmpeg", [
        "-loglevel",
        "error",
        "-f",
        "h264",
        "-i",
        "pipe:0",
        ...filter,
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "pipe:1"
      ], { stdio: ["pipe", "pipe", "ignore"], env: childEnvironment() });
      this.children = [adb, ffmpeg];
      let buffer = Buffer.alloc(0);
      let videoAlive = true;
      let lastJpeg = 0;
      let jpegVersion = 0;
      let failures = 0;
      let resizeFailed = false;
      let videoError = "Screen mirroring stopped. Check ADB and FFmpeg.";
      const failVideo = (message = videoError) => {
        if (generation !== this.generation)
          return;
        if (!videoAlive)
          return;
        videoAlive = false;
        videoError = message;
        for (const child of this.children)
          child.kill();
        this.children = [];
      };
      const snapshot = async () => {
        if (generation !== this.generation)
          return;
        if (!lastJpeg || Date.now() - lastJpeg >= 1500) {
          const version = jpegVersion;
          try {
            const data = await this.screenshot("-s", serial);
            if (generation !== this.generation)
              return;
            const size = pngSize(data);
            if (!size)
              throw new Error("invalid PNG");
            failures = 0;
            const logicalSize = quality === 1 ? size : {
              width: Math.max(2, Math.floor(size.width / quality / 2) * 2),
              height: Math.max(2, Math.floor(size.height / quality / 2) * 2)
            };
            let output = data;
            if (version === jpegVersion && !resizeFailed && quality !== 1 && logicalSize.width <= size.width && logicalSize.height <= size.height && (logicalSize.width < size.width || logicalSize.height < size.height)) {
              try {
                const resized = await this.resizePng(data, logicalSize);
                const resizedSize = pngSize(resized);
                if (!resizedSize || resizedSize.width !== logicalSize.width || resizedSize.height !== logicalSize.height) {
                  throw new Error("invalid resized PNG");
                }
                if (resized.length < data.length)
                  output = resized;
              } catch {
                if (generation !== this.generation)
                  return;
                resizeFailed = true;
              }
            }
            if (generation !== this.generation)
              return;
            if (version === jpegVersion)
              this.publish(output, "image/png", logicalSize);
          } catch {
            if (generation !== this.generation)
              return;
            failures++;
            if (!videoAlive && this.frame && failures >= 3) {
              this.clear();
              this.transition("error", "Screen capture failed. Check the device connection.");
              return;
            }
          }
        }
        if (generation === this.generation)
          this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
      };
      this.startupTimer = setTimeout(() => {
        if (generation !== this.generation)
          return;
        this.clear();
        this.transition("error", `No first frame after 12 seconds. ${videoAlive ? "Check ADB and FFmpeg." : videoError}`);
      }, 12000);
      adb.on("error", () => failVideo());
      ffmpeg.on("error", (error) => failVideo(error.code === "ENOENT" ? "FFmpeg not found. Install FFmpeg and add it to PATH." : "Could not start FFmpeg."));
      adb.on("close", () => failVideo());
      ffmpeg.on("close", () => failVideo());
      ffmpeg.stdin?.on("error", () => failVideo());
      adb.stdout?.pipe(ffmpeg.stdin);
      snapshot();
      ffmpeg.stdout?.on("data", (chunk) => {
        if (generation !== this.generation || !videoAlive)
          return;
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length) {
          const start = buffer.indexOf(Buffer.from([255, 216]));
          if (start < 0) {
            buffer = buffer.subarray(Math.max(0, buffer.length - 1));
            break;
          }
          if (start)
            buffer = buffer.subarray(start);
          const end = buffer.indexOf(Buffer.from([255, 217]), 2);
          if (end < 0) {
            if (buffer.length > MAX_FRAME)
              failVideo();
            break;
          }
          const data = buffer.subarray(0, end + 2);
          buffer = buffer.subarray(end + 2);
          const size = data.length <= MAX_FRAME ? jpegSize(data) : null;
          if (!size)
            continue;
          jpegVersion++;
          lastJpeg = Date.now();
          this.publish(data, "image/jpeg", size);
        }
      });
      return 200;
    } catch {
      if (generation !== this.generation)
        return 409;
      this.clear();
      this.transition("error", "Could not read the device's screen size.");
      return 500;
    }
  }
  async nextFrame(after, wait) {
    const current = () => {
      if (this.frame)
        return this.frame.seq > after ? this.frame : null;
      return this.clearSeq > after ? { data: CLEAR_PNG, mime: "image/png", seq: this.clearSeq, width: 1, height: 1 } : null;
    };
    const ready = current();
    if (ready)
      return ready;
    if (wait <= 0)
      return null;
    await new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, wait);
      this.waiters.add(wake);
    });
    return current();
  }
  clearInput() {
    const touch = this.pending;
    const buffered = this.gesture !== null;
    this.pending = null;
    this.gesture = null;
    if (this.ownedMirror || buffered)
      return;
    if (!touch)
      return;
    const cancel = new Promise((resolve) => {
      execFile("adb", ["-s", touch.serial, "shell", "input", "motionevent", "CANCEL", String(touch.x), String(touch.y)], { timeout: 2000, env: childEnvironment() }, () => resolve());
    });
    this.cancellations.add(cancel);
    cancel.finally(() => this.cancellations.delete(cancel));
  }
  async waitForCancellation() {
    await Promise.allSettled(this.cancellations);
  }
  control(controller, viewer) {
    const owner = controller === "user" ? viewer ?? "" : null;
    if (this.pending && this.pending.viewer !== owner)
      this.clearInput();
    if (this.controllerViewer !== owner)
      this.controlRevision++;
    this.controllerViewer = owner;
  }
  async navigation(action, serial, viewer) {
    if (this.state.status !== "live" || this.state.selectedSerial !== serial) {
      return { status: 409, message: "The selected device is no longer available." };
    }
    if (this.controllerViewer !== null && this.controllerViewer !== viewer) {
      return { status: 409, message: "Another viewer controls the device." };
    }
    const keys = {
      back: "KEYCODE_BACK",
      home: "KEYCODE_HOME",
      recents: "KEYCODE_APP_SWITCH",
      "volume-down": "KEYCODE_VOLUME_DOWN",
      "volume-up": "KEYCODE_VOLUME_UP"
    };
    const owned = this.ownedMirror;
    const generation = this.generation;
    try {
      if (owned && (!await this.verifyOwned(owned) || generation !== this.generation))
        return { status: 409 };
      await this.run([owned ? "-t" : "-s", owned?.transportID ?? serial, "shell", "input", "keyevent", keys[action]]);
      return { status: 200 };
    } catch {
      return { status: 500, message: "Could not send the navigation action to the device." };
    }
  }
  async input(events, seq, viewer) {
    const frame = this.frames.get(seq);
    const serial = this.state.selectedSerial;
    if (!frame || !serial || this.state.status !== "live") {
      if (this.pending?.viewer === viewer)
        this.clearInput();
      return 409;
    }
    if (this.controllerViewer !== null && this.controllerViewer !== viewer)
      return 409;
    const generation = this.generation;
    const owned = this.ownedMirror;
    const coordinates = (x, y) => {
      let { width, height } = this.display;
      if (frame.width > frame.height !== width > height)
        [width, height] = [height, width];
      return {
        x: Math.max(0, Math.min(width - 1, Math.round(x * width / frame.width))),
        y: Math.max(0, Math.min(height - 1, Math.round(y * height / frame.height)))
      };
    };
    for (let i = 0;i < events.length; i++) {
      let event = events[i];
      if (event.type === "key" || event.type === "text") {
        if (event.type === "key" && (event.action !== "down" || event.modifiers.ctrl || event.modifiers.meta))
          continue;
        const keycode = event.type === "key" && event.key === "Backspace" ? "KEYCODE_DEL" : event.type === "key" && event.key === "Enter" ? "KEYCODE_ENTER" : undefined;
        const text = event.type === "text" ? event.text : event.key;
        if (event.type === "key" && !keycode && [...keySegmenter.segment(text)].length !== 1)
          continue;
        if (!keycode && !transportableText(text))
          return 422;
        if (event.type === "key" && !keycode && /\p{Cc}/u.test(text))
          continue;
        const active = this.activeTarget();
        if (!viewer || this.controllerViewer !== viewer || !active || generation !== this.generation)
          return 409;
        try {
          if (owned && (!await this.verifyOwned(owned) || generation !== this.generation))
            return 409;
          await this.run(["-t", active.transportID, "shell", "input", ...keycode ? ["keyevent", keycode] : ["text", shellWord(text)]]);
          if (generation !== this.generation || this.controllerViewer !== viewer || this.activeTarget()?.target !== active.target)
            return 409;
        } catch {
          return generation === this.generation ? 500 : 409;
        }
        continue;
      }
      if (event.type === "wheel") {
        if (owned)
          continue;
        let delta = event.deltaY;
        while (i + 1 < events.length) {
          const next = events[i + 1];
          if (next.type !== "wheel")
            break;
          delta += next.deltaY;
          event = next;
          i++;
        }
        if (this.pending || !delta)
          continue;
        try {
          if (this.wheelSupported === null) {
            const api = (await this.run(["-s", serial, "shell", "getprop", "ro.build.version.sdk"])).trim();
            if (generation !== this.generation)
              return 409;
            if (!/^\d+$/.test(api))
              return 500;
            this.wheelSupported = Number(api) >= 35;
          }
          if (!this.wheelSupported)
            continue;
          const { x: x2, y: y2 } = coordinates(event.x, event.y);
          const amount = -Math.sign(delta) * Math.min(3, Math.max(0.1, Math.abs(delta) / 100));
          await this.run(["-s", serial, "shell", "input", "mouse", "scroll", String(x2), String(y2), "--axis", `VSCROLL,${amount}`]);
          if (generation !== this.generation)
            return 409;
        } catch {
          return generation === this.generation ? 500 : 409;
        }
        continue;
      }
      if (event.type !== "pointer")
        continue;
      if (event.action === "move") {
        while (i + 1 < events.length) {
          const next = events[i + 1];
          if (next.type !== "pointer" || next.action !== "move" || (next.buttons & 1) !== (event.buttons & 1))
            break;
          event = next;
          i++;
        }
      }
      if (this.pending?.viewer === viewer && !(event.buttons & 1) && (event.action === "move" || event.action === "up" && event.button < 0)) {
        this.clearInput();
        await this.waitForCancellation();
        continue;
      }
      if (event.action === "down") {
        if (event.button !== 0 || this.pending)
          continue;
      } else if (!this.pending || this.pending.viewer !== viewer || (event.action === "move" ? !(event.buttons & 1) : event.button !== 0)) {
        continue;
      }
      if (this.pending && (this.pending.width !== frame.width || this.pending.height !== frame.height)) {
        this.clearInput();
        return 409;
      }
      const { x, y } = coordinates(event.x, event.y);
      let buffered = !!owned;
      if (!owned && event.action === "down") {
        const controlRevision = this.controlRevision;
        const support = this.motionSupport ??= this.probeMotion(serial);
        try {
          buffered = !await support;
        } catch {
          if (this.motionSupport === support)
            this.motionSupport = null;
          return generation === this.generation ? 500 : 409;
        }
        if (generation !== this.generation || this.state.status !== "live" || this.state.selectedSerial !== serial || this.controllerViewer !== null && this.controllerViewer !== viewer || this.controlRevision !== controlRevision || this.pending)
          return 409;
      } else if (!owned) {
        buffered = this.gesture !== null;
      }
      if (buffered) {
        if (event.action === "down")
          this.gesture = { x, y, started: Date.now() };
        this.pending = { serial, viewer, width: frame.width, height: frame.height, x, y };
        if (event.action !== "up")
          continue;
        const start = this.gesture;
        this.clearInput();
        if (!start)
          continue;
        const duration = String(Math.min(500, Math.max(50, Date.now() - start.started)));
        const args = Math.hypot(x - start.x, y - start.y) < 8 ? ["tap", String(x), String(y)] : ["swipe", String(start.x), String(start.y), String(x), String(y), duration];
        try {
          if (owned && (!await this.verifyOwned(owned) || generation !== this.generation))
            return 409;
          await this.run([owned ? "-t" : "-s", owned?.transportID ?? serial, "shell", "input", ...args]);
        } catch {
          return generation === this.generation ? 500 : 409;
        }
        continue;
      }
      this.pending = { serial, viewer, width: frame.width, height: frame.height, x, y };
      try {
        if (generation !== this.generation)
          return 409;
        await this.run(["-s", serial, "shell", "input", "motionevent", event.action.toUpperCase(), String(x), String(y)]);
        if (generation !== this.generation)
          return 409;
        if (event.action === "up")
          this.pending = null;
      } catch {
        this.clearInput();
        return 500;
      }
    }
    return 200;
  }
}
function simulatorAdb(pinned, args, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    execFile("adb", ["-t", pinned.transportID, ...args], { timeout: 5000, maxBuffer: MAX_FRAME, encoding: "buffer", env: childEnvironment(), signal }, (error, output) => error ? reject(error) : resolve(output));
  });
}
async function confirmSimulator(pinned, signal) {
  const device = simulatorTransport(await adbInventory(signal), pinned.serial);
  return device?.transportID === pinned.transportID && isStandaloneSimulator(device.fields);
}
var isStandaloneSimulator = (fields) => fields.includes("model:Compose_Preview_Simulator") && fields.includes("device:simulator");
async function probeSimulator(pinned, signal) {
  if (!await confirmSimulator(pinned, signal))
    throw new Error("The simulator ADB transport changed.");
  const [size, data] = await Promise.all([
    simulatorAdb(pinned, ["shell", "wm", "size"], signal),
    simulatorAdb(pinned, ["exec-out", "screencap", "-p"], signal)
  ]);
  if (!pngSize(data))
    throw new Error("Could not capture the first simulator frame.");
  if (!await confirmSimulator(pinned, signal))
    throw new Error("The simulator ADB transport changed.");
  return { display: displaySize(size.toString()), data };
}

// service/grants.ts
import { randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var validSession = (id) => typeof id === "string" && /^ses[A-Za-z0-9_-]{1,128}(?![\s\S])/.test(id);

class Grants {
  port;
  directory;
  grant;
  constructor(port, kind = "mirror") {
    this.port = port;
    this.directory = join(homedir(), kind === "launch" ? ".openchamber-android-devices-launch" : ".openchamber-android-devices");
  }
  checkDirectory() {
    const stat = lstatSync(this.directory);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 4095) !== 448) {
      throw new Error("Invalid permissions directory.");
    }
  }
  get(sessionID) {
    return this.grant?.sessionID === sessionID ? this.grant : undefined;
  }
  authenticate(sessionID, authorization) {
    const grant = this.get(sessionID);
    if (!grant || !authorization || !/^Bearer [a-f0-9]{64}$/.test(authorization))
      return;
    return timingSafeEqual(Buffer.from(authorization.slice(7), "hex"), Buffer.from(grant.token, "hex")) ? grant : undefined;
  }
  enable(sessionID, target) {
    if (this.grant)
      throw new Error("Agent access must be cleared before publishing a new descriptor.");
    try {
      mkdirSync(this.directory, { mode: 448 });
    } catch (error) {
      if (error.code !== "EEXIST")
        throw error;
    }
    this.checkDirectory();
    const token = randomBytes(32).toString("hex");
    const temporary = join(this.directory, `.${randomBytes(16).toString("hex")}.tmp`);
    const fd = openSync(temporary, "wx", 384);
    try {
      const grant = (() => {
        try {
          fchmodSync(fd, 384);
          const { dev, ino } = fstatSync(fd);
          writeFileSync(fd, JSON.stringify({ port: this.port, token }));
          return { sessionID, target, token, dev, ino, observations: new Map };
        } finally {
          closeSync(fd);
        }
      })();
      linkSync(temporary, join(this.directory, `${sessionID}.json`));
      this.grant = grant;
    } finally {
      try {
        unlinkSync(temporary);
      } catch {}
    }
  }
  clear() {
    const grant = this.grant;
    this.grant = undefined;
    if (!grant)
      return;
    try {
      this.checkDirectory();
      const path = join(this.directory, `${grant.sessionID}.json`);
      const stat = lstatSync(path);
      if (stat.isFile() && stat.dev === grant.dev && stat.ino === grant.ino)
        unlinkSync(path);
    } catch {}
    return grant.sessionID;
  }
}

// service/simulator.ts
import { spawn as spawn2 } from "node:child_process";
import { randomUUID as randomUUID2 } from "node:crypto";
import { accessSync, constants as constants2, statSync } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { delimiter, isAbsolute, join as join2 } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

// service/apk.ts
import { constants } from "node:fs";
import { lstat, mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
var MAX_APK_SIZE = 1024 * 1024 * 1024;
var MAX_PATH_BYTES = 4096;
function validApkPath(value) {
  return typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= MAX_PATH_BYTES && !/[\x00-\x1f\x7f]/.test(value) && !path.isAbsolute(value) && !path.win32.isAbsolute(value) && !value.includes("\\") && !value.split("/").some((part) => part === ".." || part === "" || Buffer.byteLength(part) > 255) && value.endsWith(".apk");
}
async function stageApk(root, relativeApk, signal) {
  if (!validApkPath(relativeApk))
    throw new Error("Invalid APK path.");
  const cancelled = () => {
    if (signal?.aborted)
      throw new Error("APK staging cancelled.");
  };
  let directory;
  let source;
  let destination;
  try {
    cancelled();
    const canonicalRoot = await realpath(root);
    if (canonicalRoot !== root || !(await stat(canonicalRoot)).isDirectory())
      throw new Error("Invalid APK root.");
    let candidate = canonicalRoot;
    for (const part of relativeApk.split("/")) {
      candidate = path.join(candidate, part);
      if ((await lstat(candidate)).isSymbolicLink())
        throw new Error("APK path contains a symbolic link.");
    }
    const canonicalCandidate = await realpath(candidate);
    const relative = path.relative(canonicalRoot, canonicalCandidate);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || canonicalCandidate !== candidate)
      throw new Error("APK path is outside the root.");
    cancelled();
    source = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await source.stat();
    if (!info.isFile() || info.size === 0 || info.size > MAX_APK_SIZE) {
      throw new Error("APK must be a nonempty regular file no larger than 1 GiB.");
    }
    directory = await mkdtemp(path.join(tmpdir(), "android-devices-apk-"));
    const stagedPath = path.join(directory, "app.apk");
    destination = await open(stagedPath, "wx", 384);
    const buffer = Buffer.allocUnsafe(256 * 1024);
    let total = 0;
    while (true) {
      cancelled();
      const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
      if (!bytesRead)
        break;
      total += bytesRead;
      if (total > MAX_APK_SIZE)
        throw new Error("APK must be no larger than 1 GiB.");
      let written = 0;
      while (written < bytesRead) {
        cancelled();
        const result = await destination.write(buffer, written, bytesRead - written);
        if (!result.bytesWritten)
          throw new Error("Could not write staged APK.");
        written += result.bytesWritten;
      }
    }
    if (!total)
      throw new Error("APK must be nonempty.");
    cancelled();
    await destination.close();
    destination = undefined;
    await source.close();
    source = undefined;
    cancelled();
    const ownedDirectory = directory;
    return { path: stagedPath, dispose: async () => {
      await rm(ownedDirectory, { recursive: true, force: true });
    } };
  } catch (error) {
    await destination?.close().catch(() => {});
    await source?.close().catch(() => {});
    if (directory)
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    if (signal?.aborted)
      throw new Error("APK staging cancelled.");
    if (error instanceof Error && [
      "Invalid APK root.",
      "APK path contains a symbolic link.",
      "APK path is outside the root.",
      "APK must be a nonempty regular file no larger than 1 GiB.",
      "APK must be no larger than 1 GiB.",
      "APK must be nonempty.",
      "Could not write staged APK."
    ].includes(error.message))
      throw error;
    throw new Error("Could not stage APK from the verified root.");
  }
}

// service/simulator.ts
function androidSimulator() {
  for (const directory of [...(process.env.PATH ?? "").split(delimiter), join2(homedir2(), ".local", "bin")]) {
    if (!isAbsolute(directory))
      continue;
    const executable = join2(directory, "android-simulator");
    try {
      if (!statSync(executable).isFile())
        continue;
      accessSync(executable, constants2.X_OK);
      return executable;
    } catch {}
  }
  throw new Error("android-simulator CLI not found. Install android-simulator and add it to PATH.");
}
function readStartup(child, signal, onDevice) {
  return new Promise((resolve, reject) => {
    const stdout = child.stdout;
    let pending = "";
    let serial = null;
    let packageName = null;
    const cancel = () => finish("Simulator launch was cancelled.");
    const finish = (message) => {
      signal.removeEventListener("abort", cancel);
      stdout.off("data", data);
      stdout.resume();
      if (!message && serial && packageName)
        resolve({ serial, packageName });
      else
        reject(new Error(message ?? "Android Simulator did not report a valid simulator device and installation."));
    };
    const data = (chunk) => {
      pending += chunk.toString("utf8");
      let end;
      while ((end = pending.indexOf(`
`)) !== -1) {
        if (end > 64 * 1024)
          return finish("Android Simulator produced an oversized startup event.");
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (!event || typeof event !== "object" || !("event" in event))
          continue;
        if (event.event === "device") {
          if (!("serial" in event) || !("consolePort" in event) || !("adbPort" in event) || typeof event.consolePort !== "number" || !Number.isInteger(event.consolePort) || event.consolePort <= 0 || event.consolePort >= 65535 || event.adbPort !== event.consolePort + 1 || event.serial !== `emulator-${event.consolePort}` || serial && event.serial !== serial) {
            return finish("Android Simulator did not report a valid simulator device.");
          }
          if (!serial) {
            serial = event.serial;
            try {
              onDevice(serial);
            } catch (error) {
              return finish(error instanceof Error ? error.message : "Invalid simulator device.");
            }
          }
        } else if (event.event === "installFailed") {
          return finish("Android Simulator could not install the APK.");
        } else if (event.event === "installed") {
          if (!("package" in event) || typeof event.package !== "string" || event.package.length > 255 || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+(?![\s\S])/.test(event.package) || packageName && packageName !== event.package) {
            return finish("Android Simulator did not report a valid installed package.");
          }
          packageName = event.package;
        }
      }
      if (pending.length > 64 * 1024)
        return finish("Android Simulator produced an oversized startup event.");
      if (serial && packageName)
        finish();
    };
    if (signal.aborted)
      return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    stdout.on("data", data);
  });
}

class Simulator {
  controller;
  emit;
  onFirstFrame;
  state = { status: "idle", serial: null, message: null };
  job;
  constructor(controller, emit, onFirstFrame) {
    this.controller = controller;
    this.emit = emit;
    this.onFirstFrame = onFirstFrame;
  }
  get runID() {
    return this.job?.runID ?? null;
  }
  ownerFor(serial) {
    return this.state.status === "running" && this.job?.serial === serial ? this.job.sessionID : undefined;
  }
  update(status, serial, message = null) {
    this.state = { status, serial, message };
    this.emit();
  }
  blocksSelection(serial) {
    const job = this.job;
    if (!job?.previous)
      return false;
    if (job.serial === serial)
      return this.state.status !== "running";
    return !job.serial && !job.previous.some((record) => record.serial === serial);
  }
  launch(sessionID, directory, apkPath, allowed) {
    const revision = this.controller.mirrorRevision();
    if (this.job || revision === null)
      return { status: 409, message: "Stop mirroring or power off the owned simulator before launching." };
    const job = { runID: randomUUID2(), sessionID, cancel: new AbortController };
    this.job = job;
    this.update("starting", null, "Starting the simulator…");
    this.start(job, revision, directory, apkPath, allowed);
    return { status: 202 };
  }
  async start(job, revision, cwd, apkPath, allowed) {
    const signal = job.cancel.signal;
    const timeout = setTimeout(() => {
      this.cleanup(job, "The simulator did not produce a first frame in time.");
    }, 240000);
    const checkMirror = () => {
      signal.throwIfAborted();
      if (!allowed())
        throw new Error("The chat directory or APK authorization changed during simulator startup.");
      if (this.controller.mirrorRevision() !== revision)
        throw new Error("Mirroring changed during simulator startup.");
    };
    try {
      const staged = await (job.staging = stageApk(cwd, apkPath, signal));
      checkMirror();
      const executable = androidSimulator();
      let previous;
      try {
        previous = await adbInventory(signal);
      } catch {
        throw new Error("Could not list ADB devices before launch.");
      }
      checkMirror();
      job.previous = previous;
      const child = spawn2(executable, [staged.path, "--headless", "--adb", "--control", "stdio", "--network", "offline"], { cwd, env: childEnvironment(), stdio: ["pipe", "pipe", "ignore"], detached: true });
      job.child = child;
      child.stdin?.on("error", () => {});
      const exited = () => {
        this.cleanup(job, "Android Simulator exited before the simulator was stopped.");
      };
      child.on("error", exited);
      child.on("exit", exited);
      child.stdout.on("error", exited);
      child.stdout.on("end", exited);
      child.stdout.on("close", exited);
      const { serial, packageName } = await readStartup(child, signal, (deviceSerial) => {
        checkMirror();
        if (previous.some((record) => record.serial === deviceSerial)) {
          throw new Error("The reported simulator serial was already present in ADB.");
        }
        job.serial = deviceSerial;
        this.update("starting", deviceSerial, "Waiting for Android Simulator to install the APK…");
      });
      checkMirror();
      this.update("starting", serial, "Waiting for the simulator’s ADB transport…");
      let transportID;
      while (true) {
        let inventory;
        try {
          inventory = await adbInventory(signal);
        } catch {
          throw new Error("Could not list ADB devices during launch.");
        }
        checkMirror();
        const matching = inventory.filter((record) => record.serial === serial);
        const device = simulatorTransport(inventory, serial);
        if (matching.some((record) => record.status === "device" && record.transportID) && (!device || !isStandaloneSimulator(device.fields) || previous.some((record) => record.transportID === device.transportID))) {
          throw new Error("The reported ADB transport is not a fresh standalone simulator.");
        }
        if (device?.transportID) {
          transportID = device.transportID;
          break;
        }
        await pause(250, undefined, { signal });
      }
      const pinned = { serial, transportID, signal };
      job.pinned = pinned;
      this.update("starting", serial, "Waiting for the first simulator frame…");
      let started;
      try {
        if (!await confirmSimulator(pinned, signal))
          throw new Error;
        checkMirror();
        const output = await simulatorAdb(pinned, ["shell", "pm", "resolve-activity", "--brief", packageName], signal);
        const lines = output.toString("utf8").trim().split(/\r?\n/);
        const component = lines.length === 1 ? lines[0] : lines.length === 2 && /^priority=-?\d+(?: |$)/.test(lines[0]) ? lines[1] : undefined;
        const activity = component?.slice(packageName.length + 1);
        if (!component?.startsWith(`${packageName}/`) || !activity || activity.length > 512 || !/^\.?[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*(?![\s\S])/.test(activity)) {
          throw new Error("The APK has no valid launcher activity.");
        }
        if (!await confirmSimulator(pinned, signal))
          throw new Error;
        checkMirror();
        const argument = component.includes("$") ? `'${component}'` : component;
        started = await simulatorAdb(pinned, ["shell", "am", "start", "-n", argument], signal);
      } catch (error) {
        if (error instanceof Error && error.message === "The APK has no valid launcher activity.")
          throw error;
        throw new Error("Could not start the APK launcher on the simulator.");
      }
      if (!/^Starting: Intent \{/m.test(started.toString()) || /^(?:Error|Exception)\b/m.test(started.toString())) {
        throw new Error("Could not start the APK launcher on the simulator.");
      }
      while (true) {
        checkMirror();
        let frame;
        try {
          frame = await probeSimulator(pinned, signal);
        } catch {
          if (!await confirmSimulator(pinned, signal).catch(() => false))
            throw new Error("The simulator ADB transport changed during startup.");
          await pause(250, undefined, { signal });
          continue;
        }
        checkMirror();
        if (!this.controller.attachOwned(pinned, revision, frame.display, frame.data, (active) => this.onFirstFrame(job.sessionID, active))) {
          throw new Error("Mirroring changed during simulator startup.");
        }
        this.update("running", serial);
        break;
      }
    } catch (error) {
      if (!signal.aborted)
        await this.cleanup(job, error instanceof Error ? error.message : "Could not start the simulator.");
    } finally {
      clearTimeout(timeout);
    }
  }
  mirrorChanged() {
    if (this.job && this.state.status === "starting")
      this.cleanup(this.job, "Mirroring changed during simulator startup.");
  }
  async stop() {
    if (this.job)
      await this.cleanup(this.job);
    else
      this.update("idle", null);
  }
  async stopOwned(runID) {
    const job = this.job;
    if (!job || job.runID !== runID)
      return false;
    await this.cleanup(job);
    return true;
  }
  cleanup(job, error = null) {
    if (job.cleanup)
      return job.cleanup;
    if (this.job !== job)
      return Promise.resolve();
    job.cleanup = Promise.resolve().then(async () => {
      job.cancel.abort();
      if (job.pinned)
        this.controller.detachOwned(job.pinned);
      this.update("stopping", job.serial ?? null);
      const closed = await stopProcess(job.child);
      if (closed) {
        const staged = await job.staging?.catch(() => {
          return;
        });
        await staged?.dispose().catch(() => {});
      }
      if (closed)
        this.job = undefined;
      else
        job.cleanup = undefined;
      this.update(closed && !error ? "idle" : "error", closed ? null : job.serial ?? null, closed ? error : "Could not confirm the simulator process stopped.");
    });
    return job.cleanup;
  }
}
async function stopProcess(child) {
  child?.stdin?.end();
  const pid = child?.pid;
  if (!pid)
    return true;
  const signalGroup = (signal) => {
    try {
      process.kill(-pid, signal);
      return true;
    } catch (error) {
      return error.code !== "ESRCH";
    }
  };
  for (const signal of [0, "SIGTERM", "SIGKILL"]) {
    if (!signalGroup(signal))
      return true;
    for (let i = 0;i < 8; i++) {
      await pause(50);
      if (!signalGroup(0))
        return true;
    }
  }
  return false;
}

// service/avds.ts
import { execFile as execFile2, spawn as spawn3 } from "node:child_process";
import { randomUUID as randomUUID3 } from "node:crypto";
import { homedir as homedir3 } from "node:os";
import { join as join3 } from "node:path";
async function connectedAvds(names) {
  const result = new Map;
  try {
    const records = await adbInventory();
    const candidates = records.filter((record) => /^emulator-[0-9]+$/.test(record.serial) && simulatorTransport(records, record.serial) === record && !isStandaloneSimulator(record.fields));
    const found = await Promise.all(candidates.map(async ({ serial }) => {
      try {
        const output = await new Promise((resolve, reject) => {
          execFile2("adb", ["-s", serial, "emu", "avd", "name"], { env: childEnvironment(), timeout: 5000, maxBuffer: 4096 }, (error, stdout) => error ? reject(error) : resolve(stdout));
        });
        const match = output.match(/^([^\r\n]+)(?:\r?\nOK)?(?:\r?\n)?(?![\s\S])/);
        return match && names.has(match[1]) ? { name: match[1], serial } : null;
      } catch {
        return null;
      }
    }));
    for (const item of found) {
      if (item)
        result.set(item.name, [...result.get(item.name) ?? [], item.serial]);
    }
  } catch {}
  return result;
}

class Avds {
  emit;
  owned = new Map;
  starting = new Set;
  closed = false;
  message;
  constructor(emit) {
    this.emit = emit;
  }
  changed() {
    try {
      this.emit();
    } catch {}
  }
  async discover() {
    const env = childEnvironment();
    const candidates = [...new Set([
      "emulator",
      ...[env.ANDROID_HOME, env.ANDROID_SDK_ROOT, join3(homedir3(), "Library", "Android", "sdk")].filter((root) => !!root).map((root) => join3(root, "emulator", "emulator"))
    ])];
    for (const executable of candidates) {
      try {
        const output = await new Promise((resolve, reject) => {
          execFile2(executable, ["-list-avds"], { env, timeout: 5000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
            if (error)
              reject(error);
            else
              resolve(stdout);
          });
        });
        return { executable, names: [...new Set(output.split(/\r?\n/).filter(Boolean))] };
      } catch (error) {
        if (error.code !== "ENOENT")
          throw new Error("Could not list Android virtual devices.");
      }
    }
    throw new Error("Android emulator executable not found. Install the Android SDK emulator or add it to PATH.");
  }
  async list() {
    let names = [];
    let message = this.message;
    try {
      names = (await this.discover()).names;
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not list Android virtual devices.";
    }
    const all = new Set([...names, ...this.owned.keys()]);
    const connected = await connectedAvds(all);
    return { devices: [...all].map((name) => {
      const run = this.owned.get(name);
      const serials = connected.get(name);
      return { name, runID: run?.runID ?? null, status: run?.status ?? "idle", serial: serials?.length === 1 ? serials[0] : null };
    }), ...message ? { message } : {} };
  }
  isRunning(runID, name) {
    const run = this.owned.get(name);
    return !this.closed && run?.runID === runID && run.status === "running";
  }
  async ready(runID) {
    const run = [...this.owned.values()].find((item) => item.runID === runID && item.status === "running");
    if (!run || this.closed)
      return null;
    const serials = (await connectedAvds(new Set([run.name]))).get(run.name);
    return this.isRunning(runID, run.name) && serials?.length === 1 ? { name: run.name, serial: serials[0] } : null;
  }
  async start(name) {
    if (this.closed)
      throw new Error("Android Devices is shutting down.");
    if (this.starting.has(name) || this.owned.has(name))
      throw new Error("This virtual device is already running or starting in Android Devices.");
    this.starting.add(name);
    try {
      const { executable, names } = await this.discover();
      if (this.closed)
        throw new Error("Android Devices is shutting down.");
      if (!names.includes(name))
        throw new Error("Virtual device not found. Refresh the list.");
      const child = spawn3(executable, ["-avd", name, "-no-window"], { env: childEnvironment(), stdio: "ignore" });
      const run = { name, runID: randomUUID3(), child, status: "running" };
      this.owned.set(name, run);
      child.once("exit", (code, signal) => {
        if (this.owned.get(name) !== run)
          return;
        this.owned.delete(name);
        if (run.status !== "stopping" && (signal || code !== 0)) {
          this.message = `Emulator ${name} exited ${signal ? `with signal ${signal}` : `with code ${code}`}.`;
        }
        this.changed();
      });
      await new Promise((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", () => reject(new Error(`Could not start emulator ${name}.`)));
      }).catch((error) => {
        if (this.owned.get(name) === run)
          this.owned.delete(name);
        this.message = error.message;
        this.changed();
        throw error;
      });
      this.message = undefined;
      this.changed();
      return run.runID;
    } finally {
      this.starting.delete(name);
    }
  }
  stop(runID) {
    const run = [...this.owned.values()].find((item) => item.runID === runID);
    if (!run || run.status !== "running")
      throw new Error("The owned emulator changed. Refresh its status.");
    if (!run.child.kill("SIGTERM"))
      throw new Error("Could not stop the owned emulator.");
    run.status = "stopping";
    this.changed();
  }
  async shutdown() {
    this.closed = true;
    const runs = [...this.owned.values()];
    await Promise.all(runs.map((run) => new Promise((resolve) => {
      if (run.child.exitCode !== null || run.child.signalCode !== null)
        return resolve();
      const timer = setTimeout(resolve, 2000);
      run.child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      run.child.kill("SIGTERM");
    })));
  }
}

// service/install.ts
import { execFile as execFile3 } from "node:child_process";
function validAvdName(value) {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,128}(?![\s\S])/.test(value);
}
function adb(args, signal, timeout = 5000) {
  if (signal?.aborted)
    return Promise.reject(new Error("The operation was cancelled."));
  return new Promise((resolve, reject) => {
    execFile3("adb", args, { signal, timeout, maxBuffer: 1024 * 1024, env: childEnvironment() }, (error, stdout) => error ? reject(new Error("ADB operation failed.")) : resolve(stdout));
  });
}
function singleLine(output) {
  const trimmed = output.trim();
  return trimmed && !/[\r\n]/.test(trimmed) ? trimmed : null;
}
async function resolveInstallTarget(avd, signal) {
  if (!validAvdName(avd))
    throw new Error("Invalid virtual device name.");
  try {
    const records = await adbInventory(signal);
    const candidates = records.filter((record) => /^emulator-[0-9]+$/.test(record.serial) && simulatorTransport(records, record.serial) === record && record.fields.filter((field) => field.startsWith("transport_id:")).length === 1 && records.filter((other) => other.fields.includes(`transport_id:${record.transportID}`)).length === 1 && !isStandaloneSimulator(record.fields) && !record.fields.some((field) => field.startsWith("usb:") || field === "model:Compose_Preview_Simulator" || field === "device:simulator"));
    const matches = [];
    for (const candidate of candidates) {
      const name = singleLine(await adb(["-t", candidate.transportID, "shell", "getprop", "ro.boot.qemu.avd_name"], signal));
      if (name === avd)
        matches.push({ avd, serial: candidate.serial, transportID: candidate.transportID });
    }
    if (matches.length !== 1)
      throw new Error;
    return matches[0];
  } catch {
    throw new Error("Could not identify a unique ready virtual device.");
  }
}
async function installApkOnAvd(target, apk, allowed, signal) {
  try {
    const initial = await resolveInstallTarget(target.avd, signal);
    if (initial.serial !== target.serial || initial.transportID !== target.transportID)
      throw new Error;
    const current = await resolveInstallTarget(target.avd, signal);
    if (current.serial !== target.serial || current.transportID !== target.transportID)
      throw new Error;
    const user = singleLine(await adb(["-t", current.transportID, "shell", "am", "get-current-user"], signal));
    if (user !== "0")
      throw new Error;
    if (signal?.aborted || !allowed() || signal?.aborted)
      throw new Error;
    const output = await adb(["-t", current.transportID, "install", "--no-incremental", "-R", "--user", "0", apk], signal, 90000);
    if (!/^(?:Performing (?:Streamed|Push) Install\r?\n)?Success(?:\r?\n)?(?![\s\S])/.test(output))
      throw new Error;
  } catch {
    throw new Error("Could not install the APK on the virtual device.");
  }
}

// service/main.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!Number.isInteger(port) || port < 1 || port > 65535 || !token) {
  throw new Error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required");
}
var host = createServiceHost({ env: process.env });
var grants = new Grants(port);
var launchBindings = new Map;
var shuttingDown = false;
var shutdownSignal = new AbortController;
var activeInstall;
var failedAccess;
function emitAccessChanged(sessionID) {
  Promise.resolve().then(() => host.emit("android-devices-agent-access-changed", { sessionID })).catch(() => {});
}
var controller = new Controller((state) => {
  Promise.resolve().then(() => host.emit("android-devices-status", state)).catch(() => {});
}, (transportChanged) => {
  const sessionID = grants.clear() ?? failedAccess?.sessionID;
  failedAccess = undefined;
  if (sessionID && (transportChanged || controller.owns(controller.state.selectedSerial ?? "")))
    emitAccessChanged(sessionID);
});
var emitSimulatorChanged = () => {
  Promise.resolve().then(() => host.emit("android-devices-simulator-changed", {})).catch(() => {});
};
var avds = new Avds(() => {
  Promise.resolve().then(() => host.emit("android-devices-avds-changed", {})).catch(() => {});
});
function publishAccess(sessionID, target) {
  try {
    grants.enable(sessionID, target);
  } catch {
    failedAccess = { sessionID, target };
  }
}
var simulator = new Simulator(controller, emitSimulatorChanged, (sessionID, { target }) => {
  publishAccess(sessionID, target);
  emitAccessChanged(sessionID);
});
var writeEpoch = 0;
var manualTakeovers = 0;
var mirrorRequests = 0;
var operations = Promise.resolve();
function serial(operation) {
  const result = operations.then(async () => {
    await controller.waitForCancellation();
    return operation();
  });
  operations = result.then(() => {}, () => {});
  return result;
}
function manualMirror(operation) {
  controller.noteMirrorIntent();
  simulator.mirrorChanged();
  mirrorRequests++;
  return serial(operation).finally(() => {
    mirrorRequests--;
  });
}
function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}
async function body(req, max = 1024 * 1024) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    const bytes = Buffer.from(part);
    size += bytes.length;
    if (size > max)
      throw new Error("body too large");
    parts.push(bytes);
  }
  return Buffer.concat(parts).toString("utf8");
}
var agentRoutes = new Map([
  ["GET /agent/layout", "layout"],
  ["GET /agent/screenshot", "screenshot"],
  ["POST /agent/tap", "tap"],
  ["POST /agent/tap-element", "tap-element"],
  ["POST /agent/swipe", "swipe"],
  ["POST /agent/back", "back"]
]);
var aborted = (req, res) => req.aborted || res.destroyed || req.socket.destroyed;
var conflict = (res) => send(res, 409, { message: "The agent access or active device changed." });
async function json(req, max = 4096) {
  try {
    const value = JSON.parse(await body(req, max));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
function agentAccess(res, url) {
  const sessionID = url.searchParams.get("sessionID");
  if (!validSession(sessionID))
    return send(res, 400, { message: "Invalid chat ID." });
  const active = controller.activeTarget();
  send(res, 200, {
    enabled: !!active && grants.get(sessionID)?.target === active.target,
    target: active?.target ?? null,
    serial: active?.serial ?? null,
    ...active && failedAccess?.sessionID === sessionID && failedAccess.target === active.target ? { message: "Could not publish agent access for this chat." } : {}
  });
}
function canonicalDirectory(directory) {
  try {
    if (typeof directory !== "string" || !isAbsolute2(directory))
      return null;
    const root = realpathSync(directory);
    return statSync2(root).isDirectory() ? root : null;
  } catch {
    return null;
  }
}
var simulatorState = () => ({
  runID: simulator.runID,
  ...simulator.state
});
async function simulatorBind(req, res) {
  const value = await json(req);
  const { sessionID, directory } = value ?? {};
  if (!value || Object.keys(value).length !== 2 || !validSession(sessionID)) {
    return send(res, 400, { message: "Invalid simulator binding request." });
  }
  if (shuttingDown)
    return send(res, 503, { message: "Android Devices is shutting down." });
  const root = canonicalDirectory(directory);
  if (!root)
    return send(res, 400, { message: "Invalid project directory." });
  const previous = launchBindings.get(sessionID);
  if (previous?.get(sessionID)?.target !== root) {
    previous?.clear();
    launchBindings.delete(sessionID);
    const binding = new Grants(port, "launch");
    try {
      binding.enable(sessionID, root);
    } catch {
      return send(res, 500, { message: "Could not prepare simulator launch for this chat." });
    }
    launchBindings.set(sessionID, binding);
  }
  return send(res, 200, simulatorState());
}
function validInstallTarget(target) {
  if (!target || typeof target !== "object" || Array.isArray(target) || Object.keys(target).length !== 3)
    return false;
  const { avd, serial: serial2, transportID } = target;
  return validAvdName(avd) && typeof serial2 === "string" && /^emulator-[0-9]{1,5}(?![\s\S])/.test(serial2) && typeof transportID === "string" && /^[1-9][0-9]{0,19}(?![\s\S])/.test(transportID);
}
async function agentApk(req, res, action) {
  const sessionID = req.headers["x-android-session"];
  const callerID = req.headers["x-android-caller"] ?? sessionID;
  const authorized = () => validSession(sessionID) && sessionID === callerID && req.headers.authorization !== `Bearer ${token}` ? launchBindings.get(sessionID)?.authenticate(sessionID, req.headers.authorization) : undefined;
  const binding = authorized();
  const unauthorized = () => send(res, 401, { message: "The APK operation is not bound to this chat." });
  if (!binding)
    return unauthorized();
  const value = await json(req, 12 * 1024);
  if (aborted(req, res))
    return;
  if (shuttingDown || authorized() !== binding)
    return unauthorized();
  const encoded = req.headers["x-android-directory"];
  const directory = typeof encoded === "string" ? Buffer.from(encoded, "base64url").toString("utf8") : "";
  if (!directory || Buffer.from(directory, "utf8").toString("base64url") !== encoded || directory !== binding.target || canonicalDirectory(directory) !== binding.target) {
    return send(res, 403, { message: "The APK binding does not match the current chat directory. Open the Android Devices panel in this chat." });
  }
  const bound = () => !shuttingDown && authorized() === binding && canonicalDirectory(directory) === binding.target;
  const invalid = () => send(res, 400, { message: "Invalid APK operation request." });
  if (!value)
    return invalid();
  if (action === "launch") {
    if (Object.keys(value).length !== 1 || !validApkPath(value.apkPath))
      return invalid();
    if (mirrorRequests || activeInstall)
      return send(res, 409, { message: "Wait for the current mirroring or APK operation to finish." });
    const result = simulator.launch(binding.sessionID, directory, value.apkPath, bound);
    return send(res, result.status, result.status === 202 ? { ok: true } : { message: result.message });
  }
  const cancel = new AbortController;
  const disconnected = () => aborted(req, res) || cancel.signal.aborted;
  const onClose = () => cancel.abort();
  res.once("close", onClose);
  const signal = AbortSignal.any([cancel.signal, shutdownSignal.signal, AbortSignal.timeout(action === "install" ? 90000 : 1e4)]);
  const allowed = () => !disconnected() && !signal.aborted && bound();
  try {
    if (action === "install-target") {
      if (Object.keys(value).length !== 1 || !validAvdName(value.avd))
        return invalid();
      const target2 = await resolveInstallTarget(value.avd, signal);
      if (!allowed())
        throw new Error("The AVD or chat binding changed.");
      return send(res, 200, target2);
    }
    const { apkPath, target } = value;
    if (Object.keys(value).length !== 2 || !validApkPath(apkPath) || !validInstallTarget(target))
      return invalid();
    if (activeInstall || simulator.state.status === "starting" || simulator.state.status === "stopping") {
      return send(res, 409, { message: "Wait for the current APK operation to finish." });
    }
    const operation = async () => {
      const staged = await stageApk(directory, apkPath, signal);
      try {
        if (!allowed())
          throw new Error("The AVD or chat binding changed.");
        await installApkOnAvd(target, staged.path, allowed, signal);
      } finally {
        await staged.dispose().catch(() => {});
      }
    };
    const installing = activeInstall = operation();
    try {
      await installing;
    } finally {
      activeInstall = undefined;
    }
    if (!allowed())
      throw new Error("The chat binding changed during APK installation.");
    return send(res, 200, { ok: true });
  } catch (error) {
    if (!disconnected())
      send(res, 409, { message: error instanceof Error ? error.message : "The APK operation failed." });
  } finally {
    res.off("close", onClose);
  }
}
function agentWrite(action, value) {
  if (!value || typeof value.target !== "string")
    return null;
  const { target, width, height, x, y, x1, y1, x2, y2, durationMs } = value;
  if (action === "back")
    return { action, target };
  if (action === "tap-element") {
    const { by, value: selector } = value;
    return (by === "text" || by === "resource-id") && typeof selector === "string" && /\S/.test(selector) ? { action, target, by, value: selector } : null;
  }
  const dimension = (n) => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 16384;
  const coordinate = (n) => typeof n === "number" && n >= 0 && n <= 1;
  if (!dimension(width) || !dimension(height))
    return null;
  if (action === "tap")
    return coordinate(x) && coordinate(y) ? { action, target, width, height, x, y } : null;
  if (!coordinate(x1) || !coordinate(y1) || !coordinate(x2) || !coordinate(y2) || typeof durationMs !== "number" || !Number.isInteger(durationMs) || durationMs < 50 || durationMs > 500)
    return null;
  return { action, target, width, height, x1, y1, x2, y2, durationMs };
}
async function agent(req, res, action) {
  const sessionID = req.headers["x-android-session"];
  const callerID = req.headers["x-android-caller"] ?? sessionID;
  const grant = validSession(sessionID) && req.headers.authorization !== `Bearer ${token}` ? grants.authenticate(sessionID, req.headers.authorization) : undefined;
  if (!grant || !validSession(sessionID) || !validSession(callerID))
    return send(res, 401, { message: "Agent access is not authorized." });
  const active = controller.activeTarget();
  if (!active || active.target !== grant.target)
    return conflict(res);
  const { target, transportID } = active;
  let closed = false;
  res.once("close", () => {
    closed = true;
  });
  const disconnected = () => closed || aborted(req, res);
  const granted = () => !disconnected() && grants.get(sessionID) === grant && controller.activeTarget()?.target === target;
  if (action === "layout" || action === "screenshot") {
    const verify = async () => granted() && await controller.verifyTransport(active) && granted();
    const denied = () => disconnected() ? undefined : conflict(res);
    try {
      if (!await verify())
        return denied();
      let layout;
      let before;
      if (action === "layout") {
        ({ geometry: before } = await controller.agentCapture(transportID));
        if (!await verify())
          return denied();
        layout = await controller.agentLayout(active);
        if (!await verify())
          return denied();
      }
      const { data, geometry } = await controller.agentCapture(transportID);
      if (!await verify() || !granted())
        return denied();
      if (before && !sameGeometry(before, geometry)) {
        return send(res, 409, { message: "The display geometry changed. Read the screen again." });
      }
      grant.observations.set(callerID, geometry);
      const { width, height } = geometry;
      if (action === "layout")
        return send(res, 200, { target, width, height, layout });
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": String(data.length),
        "Cache-Control": "no-store",
        "x-android-target": target,
        "x-android-width": String(width),
        "x-android-height": String(height)
      });
      return res.end(data);
    } catch (error) {
      if (granted()) {
        try {
          await controller.verifyTransport(active);
        } catch {}
      }
      if (!granted())
        return denied();
      return send(res, 502, {
        message: error instanceof Error && action === "layout" && (error.message.startsWith("Android CLI") || error.message.startsWith("Simulator ADB")) ? error.message : action === "layout" ? "Could not read the device layout or display." : "Could not capture the device screen."
      });
    }
  }
  const epoch = writeEpoch;
  const blocked = manualTakeovers > 0 || controller.hasManualControl();
  const observed = grant.observations.get(callerID);
  const write = agentWrite(action, await json(req));
  if (disconnected())
    return;
  if (!write)
    return send(res, 400, { message: "Invalid agent input." });
  if (!observed)
    return send(res, 409, { message: "Read the device screen before sending input." });
  return serial(async () => {
    if (disconnected())
      return;
    const permitted = () => granted() && !blocked && manualTakeovers === 0 && writeEpoch === epoch;
    if (!permitted())
      return conflict(res);
    try {
      if (!await controller.verifyTransport(active))
        return conflict(res);
    } catch {
      return send(res, 502, { message: "Could not verify the active device transport." });
    }
    const result = await controller.agentInput(write, active, observed, permitted);
    if (!disconnected())
      send(res, result.status, result.message ? { message: result.message } : { ok: true });
  });
}
async function route(req, res) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const key = `${req.method} ${url.pathname}`;
  if (req.method === "POST") {
    if (url.pathname === "/agent/launch")
      return agentApk(req, res, "launch");
    if (url.pathname === "/agent/install-target")
      return agentApk(req, res, "install-target");
    if (url.pathname === "/agent/install")
      return agentApk(req, res, "install");
  }
  const action = agentRoutes.get(key);
  if (action)
    return agent(req, res, action);
  if (req.headers.authorization !== `Bearer ${token}`) {
    return send(res, 401, url.pathname === "/agent-access" || url.pathname.startsWith("/avds") ? { message: "Unauthorized." } : { error: "unauthorized" });
  }
  if (key === "GET /avds")
    return send(res, 200, await avds.list());
  if (key === "POST /avds/start" || key === "POST /avds/stop") {
    const value = await json(req);
    const field = key === "POST /avds/start" ? "name" : "runID";
    if (!value || Object.keys(value).length !== 1 || typeof value[field] !== "string" || !value[field]) {
      return send(res, 400, { message: "Invalid virtual device request." });
    }
    if (shuttingDown)
      return send(res, 503, { message: "Android Devices is shutting down." });
    try {
      if (field === "name") {
        const runID = await avds.start(value.name);
        return send(res, 200, { ok: true, runID });
      }
      avds.stop(value.runID);
      return send(res, 200, { ok: true });
    } catch (error) {
      return send(res, 409, { message: error instanceof Error ? error.message : "Virtual device operation failed." });
    }
  }
  if (key === "POST /avds/mirror") {
    const value = await json(req);
    if (!value || Object.keys(value).length !== 2 || typeof value.runID !== "string" || !value.runID || value.quality !== 1 && value.quality !== 2 && value.quality !== 3) {
      return send(res, 400, { message: "Invalid virtual device mirroring request." });
    }
    const { runID, quality } = value;
    const revision = controller.mirrorRevision();
    const unavailable = () => send(res, 409, { message: "The virtual device or mirroring is no longer available." });
    if (shuttingDown || revision === null || mirrorRequests || simulator.state.status === "starting")
      return unavailable();
    const device = await avds.ready(runID);
    if (aborted(req, res))
      return;
    if (!device)
      return unavailable();
    const waitingBlocked = () => shuttingDown || aborted(req, res) || !avds.isRunning(runID, device.name) || controller.mirrorRevision() !== revision || mirrorRequests > 0 || simulator.state.status === "starting";
    let transportID;
    try {
      transportID = await awaitAvdDisplay(device.serial, waitingBlocked);
    } catch (error) {
      if (aborted(req, res))
        return;
      if (waitingBlocked())
        return unavailable();
      return send(res, 503, { message: error instanceof Error ? error.message : "Virtual device screen is not ready." });
    }
    if (!transportID || waitingBlocked())
      return unavailable();
    return serial(async () => {
      const blocked = () => shuttingDown || aborted(req, res) || !avds.isRunning(runID, device.name) || controller.mirrorRevision() !== revision || mirrorRequests > 1 || simulator.state.status === "starting";
      if (blocked() || mirrorRequests)
        return unavailable();
      mirrorRequests++;
      try {
        let current;
        try {
          current = simulatorTransport(await adbInventory(AbortSignal.timeout(600)), device.serial);
        } catch {
          return unavailable();
        }
        if (blocked() || !current || current.transportID !== transportID || isStandaloneSimulator(current.fields))
          return unavailable();
        const status = await controller.select(device.serial, quality, undefined, blocked);
        if (aborted(req, res))
          return;
        return status === 200 ? send(res, 200, controller.state) : status === 409 || status === 400 ? unavailable() : send(res, status, controller.state);
      } finally {
        mirrorRequests--;
      }
    });
  }
  if (key === "GET /agent-access")
    return agentAccess(res, url);
  if (key === "GET /simulator")
    return send(res, 200, simulatorState());
  if (key === "POST /simulator/bind")
    return simulatorBind(req, res);
  if (key === "POST /simulator/stop") {
    const value = await json(req);
    if (!value || Object.keys(value).length !== 1 || typeof value.runID !== "string" || !value.runID) {
      return send(res, 400, { message: "Invalid simulator stop request." });
    }
    if (!await simulator.stopOwned(value.runID))
      return send(res, 409, { message: "The owned simulator changed. Refresh its status." });
    return send(res, 200, simulatorState());
  }
  if (key === "GET /health")
    return send(res, 200, { ok: true });
  if (key === "GET /state") {
    return serial(async () => {
      const ok = await controller.scan();
      send(res, ok ? 200 : 500, controller.state);
    });
  }
  if (key === "POST /select") {
    let value;
    try {
      value = JSON.parse(await body(req));
    } catch {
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
      if (aborted(req, res))
        return;
      const status = await controller.select(selected, quality, ({ target }) => {
        if (controller.owns(selected)) {
          const owner = simulator.ownerFor(selected);
          if (owner) {
            publishAccess(owner, target);
            emitAccessChanged(owner);
          }
        } else if (sessionID !== null)
          publishAccess(sessionID, target);
      }, () => simulator.blocksSelection(selected));
      if (!aborted(req, res))
        send(res, status, controller.state);
    });
  }
  if (key === "POST /stop") {
    return manualMirror(() => {
      controller.stop();
      send(res, 200, controller.state);
    });
  }
  if (key === "POST /navigation") {
    let value;
    try {
      value = JSON.parse(await body(req));
    } catch {
      return send(res, 400, { ...controller.state, message: "Invalid navigation request." });
    }
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key2) => key2 !== "action" && key2 !== "serial") || !("action" in value) || !("serial" in value) || value.action !== "back" && value.action !== "home" && value.action !== "recents" && value.action !== "volume-down" && value.action !== "volume-up" || typeof value.serial !== "string" || !value.serial) {
      return send(res, 400, { ...controller.state, message: "Invalid navigation request." });
    }
    const { action: action2, serial: target } = value;
    const viewer = String(req.headers["x-surface-viewer"] ?? "");
    return serial(async () => {
      const result = await controller.navigation(action2, target, viewer);
      send(res, result.status, result.message ? { ...controller.state, message: result.message } : controller.state);
    });
  }
  if (key === "GET /surface/frame") {
    const after = Math.max(0, Number(url.searchParams.get("after")) || 0);
    const wait = Math.max(0, Math.min(SURFACE_FRAME_WAIT_MS, Number(url.searchParams.get("wait")) || 0));
    const frame = await controller.nextFrame(after, wait);
    if (res.destroyed)
      return;
    if (!frame) {
      res.writeHead(204, { "Cache-Control": "no-store" });
      return res.end();
    }
    res.writeHead(200, {
      "Content-Type": frame.mime,
      "Content-Length": String(frame.data.length),
      "Cache-Control": "no-store",
      "x-surface-seq": String(frame.seq),
      "x-surface-width": String(frame.width),
      "x-surface-height": String(frame.height)
    });
    return res.end(frame.data);
  }
  if (key === "POST /surface/input") {
    const batch = readSurfaceInputBatch(await body(req));
    if (!batch)
      return send(res, 400, { error: "bad input batch" });
    const seq = Number(req.headers["x-surface-frame-seq"] ?? "0");
    const viewer = String(req.headers["x-surface-viewer"] ?? "");
    return serial(async () => {
      const status = await controller.input(batch.events, seq, viewer);
      send(res, status, status === 200 ? { ok: true } : { error: status === 409 ? "stale frame" : status === 422 ? "Text cannot be sent through ADB input; check its length and unsupported characters." : "input failed" });
    });
  }
  if (key === "POST /surface/control") {
    const notice = readSurfaceControlNotice(await body(req));
    if (!notice)
      return send(res, 400, { error: "bad control notice" });
    const takeover = notice.controller === "user";
    if (takeover) {
      writeEpoch++;
      manualTakeovers++;
    }
    return serial(() => {
      if (takeover)
        manualTakeovers--;
      controller.control(notice.controller, notice.viewer);
      send(res, 200, { ok: true });
    });
  }
  if (key === "POST /surface/resize")
    return send(res, 400, { error: "fixed size" });
  return send(res, 404, { error: "not found" });
}
var server = http.createServer((req, res) => {
  route(req, res).catch(() => {
    if (!res.headersSent)
      send(res, 500, req.url?.startsWith("/avds") ? { message: "Virtual device service error." } : req.url?.startsWith("/agent") ? { message: "Agent service error." } : { error: "service error" });
    else
      res.destroy();
  });
});
async function shutdown() {
  if (shuttingDown)
    return;
  shuttingDown = true;
  shutdownSignal.abort();
  for (const binding of launchBindings.values())
    binding.clear();
  launchBindings.clear();
  await activeInstall?.catch(() => {});
  await avds.shutdown();
  await simulator.stop();
  await controller.shutdown();
  server.close();
  process.exit(0);
}
process.on("SIGINT", () => {
  shutdown();
});
process.on("SIGTERM", () => {
  shutdown();
});
server.listen(port, "127.0.0.1");
