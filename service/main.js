// service/main.ts
import http from "node:http";
import { realpathSync, statSync as statSync2 } from "node:fs";
import { writeFile } from "node:fs/promises";
import { randomUUID as randomUUID7 } from "node:crypto";
import { homedir as homedir6 } from "node:os";
import { isAbsolute as isAbsolute3, join as join9 } from "node:path";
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
// service/adb-inventory.ts
import { execFile } from "node:child_process";
function parseMirrorDevices(stdout) {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^(\S+)\s+device(?:\s+(.*))?$/);
    if (!match)
      return [];
    const model = isStandaloneSimulator(match[2]?.split(/\s+/) ?? []) ? "Android Simulator" : match[2]?.match(/(?:^|\s)model:(\S+)/)?.[1]?.replace(/_/g, " ");
    const transportID = match[2]?.match(/(?:^|\s)transport_id:([1-9][0-9]{0,18})(?=\s|$)/)?.[1] ?? null;
    return [{ serial: match[1], label: model ? `${model} (${match[1]})` : match[1], transportID, fields: match[2]?.split(/\s+/) ?? [] }];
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
  return parseAdbInventory(stdout);
}
function parseAdbInventory(stdout) {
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
var isStandaloneSimulator = (fields) => fields.includes("device:simulator") && fields.some((field) => /^product:simulator_.+/.test(field));

// service/controller.ts
import { execFile as execFile2, spawn as spawn2 } from "node:child_process";
import { createHash, randomUUID as randomUUID2 } from "node:crypto";
import { homedir } from "node:os";
import { join as join2 } from "node:path";

// service/h264.ts
var MAX_NAL = 8 * 1024 * 1024;
var MAX_UNIT = 16 * 1024 * 1024;
var MAX_UNIT_NALS = 1024;
var MAX_CONFIG = 4096;
var MAX_CONFIG_COUNT = 32;
var MAX_CONFIG_TOTAL = 64 * 1024;
var MAX_SLICE_HEADER = 128;
var START_CODE = Buffer.from([0, 0, 0, 1]);

class Unsupported extends Error {
}

class Incomplete extends Error {
}
function requireSupported(condition) {
  if (!condition)
    throw new Unsupported;
}

class Bits {
  bytes;
  offset = 0;
  zeros = 0;
  byte = 0;
  left = 0;
  constructor(bytes) {
    this.bytes = bytes;
  }
  read(n) {
    let value = 0;
    while (n-- > 0) {
      if (!this.left) {
        if (this.offset === this.bytes.length)
          throw new Incomplete;
        let byte = this.bytes[this.offset++];
        if (this.zeros === 2) {
          requireSupported(byte >= 3);
          if (byte === 3) {
            if (this.offset === this.bytes.length)
              throw new Incomplete;
            byte = this.bytes[this.offset++];
            requireSupported(byte <= 3);
            this.zeros = 0;
          }
        }
        this.zeros = byte === 0 ? this.zeros + 1 : 0;
        this.byte = byte;
        this.left = 8;
      }
      value = value * 2 + (this.byte >> --this.left & 1);
    }
    return value;
  }
  ue(max = 2147483646) {
    let zeros = 0;
    while (!this.read(1))
      requireSupported(++zeros <= 30);
    const value = 2 ** zeros - 1 + this.read(zeros);
    requireSupported(value <= max);
    return value;
  }
  se(max) {
    const code = this.ue(max === undefined ? undefined : max * 2);
    return code % 2 ? (code + 1) / 2 : -code / 2;
  }
  more() {
    if (this.left === 0) {
      return this.offset + 1 !== this.bytes.length || this.bytes[this.offset] !== 128;
    }
    return this.offset < this.bytes.length || (this.byte & (1 << this.left) - 1) !== 1 << this.left - 1;
  }
  trailing() {
    requireSupported(this.read(1) === 1 && this.read(this.left) === 0 && this.offset === this.bytes.length);
  }
}
function skipHrd(bits) {
  const count = bits.ue(31) + 1;
  bits.read(8);
  for (let i = 0;i < count; i++) {
    bits.ue();
    bits.ue();
    bits.read(1);
  }
  bits.read(20);
}
function readVui(bits) {
  if (bits.read(1) && bits.read(8) === 255)
    bits.read(32);
  if (bits.read(1))
    bits.read(1);
  if (bits.read(1)) {
    bits.read(4);
    if (bits.read(1))
      bits.read(24);
  }
  if (bits.read(1)) {
    bits.ue(5);
    bits.ue(5);
  }
  if (bits.read(1)) {
    bits.read(32);
    bits.read(32);
    bits.read(1);
  }
  const nalHrd = bits.read(1);
  if (nalHrd)
    skipHrd(bits);
  const vclHrd = bits.read(1);
  if (vclHrd)
    skipHrd(bits);
  if (nalHrd || vclHrd)
    bits.read(1);
  bits.read(1);
  if (bits.read(1)) {
    bits.read(1);
    bits.ue(16);
    bits.ue(16);
    bits.ue(16);
    bits.ue(16);
    requireSupported(bits.ue(0) === 0);
    bits.ue(16);
  }
}
function readSps(bytes) {
  const bits = new Bits(bytes.subarray(1));
  const profile = bits.read(8);
  requireSupported((bits.read(8) & 3) === 0);
  bits.read(8);
  const id = bits.ue(31);
  if (profile === 100) {
    requireSupported(bits.ue(1) === 1);
    requireSupported(bits.ue(0) === 0 && bits.ue(0) === 0);
    requireSupported(bits.read(2) === 0);
  } else {
    requireSupported(profile === 66 || profile === 77);
  }
  const frameBits = bits.ue(12) + 4;
  const pocType = bits.ue(2);
  requireSupported(pocType !== 1);
  const pocBits = pocType === 0 ? bits.ue(12) + 4 : 0;
  bits.ue(16);
  requireSupported(bits.read(1) === 0);
  const width = bits.ue(511) + 1;
  const height = bits.ue(511) + 1;
  const pictureMbs = width * height;
  requireSupported(pictureMbs <= 65536);
  requireSupported(bits.read(1) === 1);
  bits.read(1);
  if (bits.read(1)) {
    const left = bits.ue(width * 8);
    const right = bits.ue(width * 8);
    const top = bits.ue(height * 8);
    const bottom = bits.ue(height * 8);
    requireSupported(left + right < width * 8 && top + bottom < height * 8);
  }
  if (bits.read(1))
    readVui(bits);
  bits.trailing();
  return { id, bytes, frameBits, pocBits, pictureMbs };
}
function readPps(bytes) {
  const bits = new Bits(bytes.subarray(1));
  const id = bits.ue(255);
  const spsID = bits.ue(31);
  bits.read(1);
  const bottomPoc = !!bits.read(1);
  requireSupported(bits.ue(0) === 0);
  bits.ue(31);
  bits.ue(31);
  bits.read(1);
  requireSupported(bits.read(2) <= 2);
  bits.se(26);
  bits.se(26);
  bits.se(12);
  bits.read(2);
  requireSupported(bits.read(1) === 0);
  if (bits.more()) {
    bits.read(1);
    requireSupported(bits.read(1) === 0);
    bits.se(12);
  }
  bits.trailing();
  return { id, bytes, spsID, bottomPoc };
}
function samePicture(a, b) {
  return a.pps === b.pps && a.sps === b.sps && a.frame === b.frame && a.ref === b.ref && a.idr === b.idr && a.idrID === b.idrID && a.poc === b.poc && a.deltaPoc === b.deltaPoc;
}

class AnnexBJoiner {
  position = 0;
  zeros = 0;
  zeroTimes = [0, 0, 0];
  scan = Buffer.alloc(0);
  scanSize = 0;
  scanStart = -1;
  scanReceivedAtMs = 0;
  header = 0;
  type = 0;
  slice;
  au = { nals: [], size: 0, lastMb: -1 };
  sps = new Map;
  pps = new Map;
  configSize = 0;
  subscriber;
  terminal;
  get available() {
    if (this.terminal)
      return false;
    for (const pps of this.pps.values()) {
      if (this.sps.has(pps.spsID))
        return true;
    }
    return false;
  }
  arm(callbacks) {
    if (this.terminal) {
      callbacks.end(this.terminal);
      return () => {};
    }
    if (this.subscriber)
      throw new Error("Annex B stream already armed");
    const arm = { callbacks, watermark: this.position };
    this.subscriber = arm;
    return () => {
      if (this.subscriber === arm)
        this.subscriber = undefined;
    };
  }
  push(data, receivedAtMs = performance.now()) {
    if (this.terminal || !data.length)
      return;
    const base = this.position;
    this.position += data.length;
    let from = 0;
    let inheritedZeros = this.zeros;
    try {
      for (let i = 0;i < data.length; i++) {
        const byte = data[i];
        if (byte === 0) {
          this.zeroTimes[this.zeros % 3] = receivedAtMs;
          requireSupported(++this.zeros <= MAX_CONFIG);
          continue;
        }
        if (byte === 1 && this.zeros >= 2) {
          const stop2 = i - this.zeros;
          if (stop2 > from)
            this.append(data.subarray(from, stop2));
          this.finishNal();
          if (this.terminal)
            return;
          this.scanStart = base + stop2;
          this.scanReceivedAtMs = this.zeroTimes[Math.max(0, this.zeros - 3) % 3];
          this.header = this.zeros + 1;
          this.appendZeros(this.zeros);
          this.append(data.subarray(i, i + 1));
          from = i + 1;
        } else if (inheritedZeros) {
          this.appendZeros(inheritedZeros);
        }
        this.zeros = 0;
        inheritedZeros = 0;
      }
      const stop = data.length - this.zeros;
      if (stop > from)
        this.append(data.subarray(from, stop));
      this.probe(false);
    } catch (error) {
      if (!(error instanceof Unsupported || error instanceof Incomplete))
        throw error;
      this.finish("unsupported");
    }
  }
  end() {
    this.finish("eof");
  }
  reserve(extra) {
    requireSupported(this.scanStart >= 0 && this.scanSize + extra <= MAX_NAL);
    if (this.scanSize + extra > this.scan.length) {
      const next = Buffer.allocUnsafe(Math.min(MAX_NAL, Math.max(this.scanSize + extra, this.scan.length * 2, 256)));
      this.scan.copy(next, 0, 0, this.scanSize);
      this.scan = next;
    }
  }
  append(data) {
    this.reserve(data.length);
    data.copy(this.scan, this.scanSize);
    this.scanSize += data.length;
  }
  appendZeros(count) {
    this.reserve(count);
    this.scan.fill(0, this.scanSize, this.scanSize + count);
    this.scanSize += count;
  }
  readSlice(nal) {
    const bits = new Bits(this.scan.subarray(this.header + 1, Math.min(this.scanSize, this.header + 1 + MAX_SLICE_HEADER)));
    const firstMb = bits.ue(65535);
    const type = bits.ue(9) % 5;
    requireSupported(type === 0 || type === 2);
    const pps = this.pps.get(bits.ue(255));
    const sps = pps && this.sps.get(pps.spsID);
    requireSupported(pps && sps && firstMb < sps.pictureMbs);
    const frame = bits.read(sps.frameBits);
    const idr = (nal & 31) === 5;
    const ref = (nal & 96) !== 0;
    requireSupported(!idr || ref && type === 2 && frame === 0);
    const idrID = idr ? bits.ue(65535) : 0;
    const poc = bits.read(sps.pocBits);
    const deltaPoc = sps.pocBits && pps.bottomPoc ? bits.se() : 0;
    return {
      sps,
      pps,
      firstMb,
      type,
      frame,
      ref,
      idr,
      idrID,
      poc,
      deltaPoc,
      receivedAtMs: this.scanReceivedAtMs
    };
  }
  probe(complete) {
    if (this.type || this.scanStart < 0)
      return;
    if (this.scanSize <= this.header) {
      requireSupported(!complete);
      return;
    }
    const nal = this.scan[this.header];
    const type = nal & 31;
    requireSupported(!(nal & 128));
    switch (type) {
      case 1:
      case 5: {
        let slice;
        try {
          slice = this.readSlice(nal);
        } catch (error) {
          if (error instanceof Incomplete && !complete && this.scanSize - this.header - 1 < MAX_SLICE_HEADER)
            return;
          throw error;
        }
        if (!this.au.first || !samePicture(this.au.first, slice)) {
          requireSupported(slice.firstMb === 0);
          if (this.au.first)
            this.emit();
        } else {
          requireSupported(slice.firstMb > this.au.lastMb && slice.type === this.au.first.type);
        }
        if (this.terminal)
          return;
        const joined = this.subscriber?.joined;
        if (joined && (joined.sps !== slice.sps || joined.pps !== slice.pps)) {
          this.finish("configuration-changed");
          return;
        }
        this.slice = slice;
        break;
      }
      case 6:
      case 7:
      case 8:
      case 9:
        requireSupported(!!(nal & 96) === (type === 7 || type === 8));
        if (this.au.first)
          this.emit();
        break;
      case 12:
        requireSupported(!(nal & 96));
        break;
      default:
        throw new Unsupported;
    }
    this.type = type;
  }
  cache(map, config, joined) {
    if (joined && !joined.bytes.equals(config.bytes)) {
      this.finish("configuration-changed");
      return;
    }
    const previous = map.get(config.id);
    if (previous?.bytes.equals(config.bytes))
      return;
    const size = this.configSize + config.bytes.length - (previous?.bytes.length ?? 0);
    requireSupported((previous || this.sps.size + this.pps.size < MAX_CONFIG_COUNT) && size <= MAX_CONFIG_TOTAL);
    this.configSize = size;
    map.set(config.id, config);
  }
  finishNal() {
    if (this.scanStart < 0)
      return;
    this.probe(true);
    if (this.terminal)
      return;
    requireSupported(this.scanSize > this.header + 1 && this.au.nals.length < MAX_UNIT_NALS && this.au.size + this.scanSize <= MAX_UNIT);
    const bytes = Buffer.from(this.scan.subarray(0, this.scanSize));
    const payload = bytes.subarray(this.header);
    const type = this.type;
    if (type === 7 || type === 8) {
      requireSupported(payload.length <= MAX_CONFIG);
      const joined = this.subscriber?.joined;
      if (type === 7)
        this.cache(this.sps, readSps(Buffer.from(payload)), joined?.sps);
      else
        this.cache(this.pps, readPps(Buffer.from(payload)), joined?.pps);
      if (this.terminal)
        return;
    } else if (type === 9) {
      requireSupported(payload.length === 2 && (payload[1] & 31) === 16 && this.au.nals.every((nal) => nal.type === 7 || nal.type === 8));
    }
    if (this.slice) {
      this.au.first ??= this.slice;
      this.au.lastMb = this.slice.firstMb;
    }
    this.au.nals.push({ bytes, type, start: this.scanStart });
    this.au.size += bytes.length;
    this.scanSize = this.type = 0;
    this.slice = undefined;
  }
  emit() {
    const previous = this.au;
    this.au = { nals: [], size: 0, lastMb: -1 };
    const arm = this.subscriber;
    const picture = previous.first;
    if (!arm || !picture)
      return;
    if (arm.joined) {
      arm.callbacks.unit(Buffer.concat(previous.nals.map((nal) => nal.bytes), previous.size), picture.receivedAtMs);
      return;
    }
    const original = previous.nals.filter((nal) => nal.type !== 7 && nal.type !== 8);
    if (!picture.idr || original.some((nal) => nal.start < arm.watermark))
      return;
    const aud = original[0]?.type === 9 ? original.shift() : undefined;
    const config = [START_CODE, picture.sps.bytes, START_CODE, picture.pps.bytes];
    arm.joined = picture;
    arm.callbacks.unit(Buffer.concat([
      ...aud ? [aud.bytes] : [],
      ...config,
      ...original.map((nal) => nal.bytes)
    ]), picture.receivedAtMs);
  }
  finish(reason) {
    if (this.terminal)
      return;
    this.terminal = reason;
    const arm = this.subscriber;
    this.subscriber = undefined;
    this.scan = Buffer.alloc(0);
    this.au = { nals: [], size: 0, lastMb: -1 };
    this.sps.clear();
    this.pps.clear();
    this.slice = undefined;
    arm?.callbacks.end(reason);
  }
}

// service/layout.ts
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

// service/recording.ts
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { linkSync } from "node:fs";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
var FPS = 5;
var FRAME_LIMIT = 32 * 1024 * 1024;
var DURATION_LIMIT = 10 * 60 * 1000;
var IO_TIMEOUT = 5000;
var FINALIZE_TIMEOUT = 1e4;
var KILL_TIMEOUT = 1000;
var RAW_PENDING_BYTES = 16 * 1024 * 1024;
var RAW_PENDING_UNITS = 256;
var IVF_PACKET_HEADER_BYTES = 12;
var IVF_HEADER = Buffer.alloc(32);
IVF_HEADER.write("DKIF", 0, "ascii");
IVF_HEADER.writeUInt16LE(IVF_HEADER.length, 6);
IVF_HEADER.write("H264", 8, "ascii");
IVF_HEADER.writeUInt32LE(1e6, 16);
IVF_HEADER.writeUInt32LE(1, 20);

class H264RecordingError extends Error {
}
function defer() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function bounded(promise, ms, message, signal) {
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
    if (signal?.aborted)
      abort();
    promise.then((value) => {
      cleanup();
      resolve(value);
    }, (error) => {
      cleanup();
      reject(error);
    });
  });
}
function detail(error) {
  return error instanceof Error ? error.message : String(error);
}
function ffmpeg(args, env, captureOutput = false) {
  const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", ...args], {
    env,
    stdio: ["pipe", captureOutput ? "pipe" : "ignore", "pipe"]
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-2048);
  });
  child.stdin.on("error", () => {});
  const launched = defer();
  child.once("spawn", () => launched.resolve(undefined));
  child.on("error", (error) => {
    launched.reject(new Error(`Could not start FFmpeg. Make sure ffmpeg is installed and on the service PATH (${detail(error)}).`));
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  return {
    child,
    input: child.stdin,
    launched: launched.promise,
    closed,
    error: (message) => new Error(stderr.trim() ? `${message}: ${stderr.trim()}` : message)
  };
}
async function terminate(process2) {
  process2.input.destroy();
  process2.child.kill("SIGTERM");
  try {
    await bounded(process2.closed, KILL_TIMEOUT, "FFmpeg did not stop.");
  } catch {
    process2.child.kill("SIGKILL");
    await bounded(process2.closed, KILL_TIMEOUT, "Could not reap FFmpeg.").catch(() => {});
  }
}
function writeFrame(input, data, signal) {
  const write = new Promise((resolve, reject) => {
    input.write(data, (error) => error ? reject(error) : resolve());
  });
  return bounded(write, IO_TIMEOUT, "FFmpeg stopped accepting recording frames.", signal);
}
async function jpegFromPng(frame, env, signal) {
  const process2 = ffmpeg([
    "-xerror",
    "-f",
    "png_pipe",
    "-threads",
    "1",
    "-i",
    "pipe:0",
    "-frames:v",
    "1",
    "-threads",
    "1",
    "-c:v",
    "mjpeg",
    "-f",
    "image2pipe",
    "pipe:1"
  ], env, true);
  const output = [];
  let size = 0;
  let tooLarge = false;
  let completed = false;
  const abort = () => {
    process2.input.destroy();
    process2.child.kill("SIGKILL");
  };
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted)
    abort();
  process2.child.stdout.on("data", (chunk) => {
    if (tooLarge)
      return;
    size += chunk.length;
    if (size > FRAME_LIMIT) {
      tooLarge = true;
      abort();
    } else {
      output.push(chunk);
    }
  });
  try {
    await process2.launched;
    process2.input.end(frame.data);
    const code = await bounded(process2.closed, IO_TIMEOUT, "FFmpeg timed out converting a PNG frame.");
    completed = true;
    if (signal.aborted)
      throw new Error("Recording stopped during PNG conversion.");
    if (tooLarge)
      throw new Error("Converted recording frame exceeded the size limit.");
    if (code !== 0 || size === 0)
      throw process2.error("FFmpeg could not convert a PNG recording frame");
    return Buffer.concat(output, size);
  } finally {
    signal.removeEventListener("abort", abort);
    if (!completed)
      await terminate(process2);
  }
}
function valid(frame, pngOnly) {
  return frame.data.length > 0 && frame.data.length <= FRAME_LIMIT && Number.isSafeInteger(frame.width) && frame.width > 0 && Number.isSafeInteger(frame.height) && frame.height > 0 && (frame.mime === "image/png" || !pngOnly && frame.mime === "image/jpeg");
}
function dimensions({ width, height }) {
  const portrait = height > width;
  const ratio = Math.min(1, (portrait ? 1080 : 1920) / width, (portrait ? 1920 : 1080) / height);
  const even = (n) => Math.max(2, 2 * Math.floor(n * ratio / 2));
  return [even(width), even(height)];
}
function startMirrorRecording(initial, { directory, env, pngOnly }) {
  const ready = defer();
  const stopping = defer();
  const conversionAbort = new AbortController;
  const cancellation = new AbortController;
  ready.promise.catch(() => {});
  let latest = initial;
  let stopped = false;
  let published = false;
  let failure;
  function stop(error) {
    failure ??= error;
    if (stopped)
      return;
    stopped = true;
    latest = undefined;
    conversionAbort.abort();
    stopping.resolve(undefined);
  }
  const done = (async () => {
    let temporary;
    let encoder;
    let encoderClosed = false;
    let expectedEof = false;
    let sampleTimer;
    let limitTimer;
    try {
      if (!valid(initial, pngOnly))
        throw new Error("The first mirror frame is not suitable for recording.");
      const [width, height] = dimensions(initial);
      const initialData = !pngOnly && initial.mime === "image/png" ? await jpegFromPng(initial, env, cancellation.signal) : initial.data;
      cancellation.signal.throwIfAborted();
      await mkdir(directory, { recursive: true, mode: 448 });
      cancellation.signal.throwIfAborted();
      temporary = await mkdtemp(join(directory, ".android-mirror-"));
      cancellation.signal.throwIfAborted();
      const partial = join(temporary, "video.mp4");
      await (await open(partial, "wx", 384)).close();
      cancellation.signal.throwIfAborted();
      const process2 = encoder = ffmpeg([
        "-y",
        "-xerror",
        "-abort_on",
        "empty_output",
        "-filter_threads",
        "1",
        "-f",
        pngOnly ? "png_pipe" : "image2pipe",
        ...pngOnly ? [] : ["-c:v", "mjpeg"],
        "-framerate",
        String(FPS),
        "-threads",
        "1",
        "-i",
        "pipe:0",
        "-vf",
        `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-threads",
        "2",
        "-pix_fmt",
        "yuv420p",
        "-maxrate",
        "4M",
        "-bufsize",
        "8M",
        "-f",
        "mp4",
        partial
      ], env);
      process2.closed.then(() => {
        encoderClosed = true;
        if (!expectedEof)
          stop(process2.error("FFmpeg exited before the recording was finalized"));
      });
      await process2.launched;
      cancellation.signal.throwIfAborted();
      await writeFrame(process2.input, initialData, cancellation.signal).catch(() => {
        cancellation.signal.throwIfAborted();
        throw process2.error("FFmpeg did not accept the first recording frame");
      });
      if (failure)
        throw failure;
      ready.resolve(undefined);
      let prepared = { seq: initial.seq, data: initialData };
      let converting;
      let writing;
      if (!stopped) {
        sampleTimer = setInterval(() => {
          const frame = latest;
          if (stopped || !frame)
            return;
          if (frame.seq > prepared.seq) {
            if (pngOnly || frame.mime === "image/jpeg") {
              prepared = { seq: frame.seq, data: frame.data };
            } else if (!converting) {
              converting = jpegFromPng(frame, env, conversionAbort.signal).then((data) => {
                if (!stopped && frame.seq > prepared.seq)
                  prepared = { seq: frame.seq, data };
              }).catch((error) => {
                if (!stopped)
                  stop(new Error(detail(error)));
              }).finally(() => {
                converting = undefined;
              });
            }
          }
          if (writing)
            return;
          writing = writeFrame(process2.input, prepared.data, cancellation.signal).catch((error) => {
            stop(process2.error(`FFmpeg stopped accepting recording frames (${detail(error)})`));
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
      if (failure)
        throw failure;
      expectedEof = true;
      process2.input.end();
      if (await bounded(process2.closed, FINALIZE_TIMEOUT, "FFmpeg timed out finalizing the recording.", cancellation.signal) !== 0) {
        throw process2.error("FFmpeg could not finalize the recording");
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
      if (encoder && !encoderClosed)
        await terminate(encoder);
      if (temporary)
        await rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
  })();
  return {
    ready: ready.promise,
    offer(frame) {
      if (!stopped && latest && frame.seq > latest.seq && valid(frame, pngOnly))
        latest = frame;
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
    done
  };
}
function startH264Recording({ directory, env }) {
  const ready = defer();
  ready.promise.catch(() => {});
  const abort = new AbortController;
  const { signal } = abort;
  const pending = [];
  let pendingBytes = IVF_HEADER.length;
  let firstReceivedAtMs;
  let lastReceivedAtMs;
  let lastPtsUs = -1;
  let wake;
  let ending = false;
  let settled = false;
  let limitTimer;
  function stop() {
    ending = true;
    clearTimeout(limitTimer);
    wake?.();
  }
  function fail(message) {
    if (settled || signal.aborted)
      return;
    abort.abort(new H264RecordingError(message));
    pending.length = 0;
    stop();
  }
  async function waitForUnit() {
    if (ending || pending.length)
      return;
    await new Promise((resolve) => {
      wake = resolve;
    });
    wake = undefined;
  }
  const done = (async () => {
    let temporary;
    let encoder;
    let closed = false;
    let expectedEof = false;
    let path;
    let message = "Could not save the original Android video.";
    try {
      await waitForUnit();
      signal.throwIfAborted();
      if (!pending.length)
        throw new H264RecordingError("No complete Android video frame was received.");
      await mkdir(directory, { recursive: true, mode: 448 });
      signal.throwIfAborted();
      temporary = await mkdtemp(join(directory, ".android-mirror-"));
      signal.throwIfAborted();
      const partial = join(temporary, "video.mp4");
      await (await open(partial, "wx", 384)).close();
      signal.throwIfAborted();
      const process2 = encoder = ffmpeg([
        "-y",
        "-xerror",
        "-abort_on",
        "empty_output",
        "-probesize",
        "32",
        "-analyzeduration",
        "1",
        "-fpsprobesize",
        "0",
        "-f",
        "ivf",
        "-i",
        "pipe:0",
        "-an",
        "-c:v",
        "copy",
        "-tag:v",
        "avc1",
        "-f",
        "mp4",
        partial
      ], env);
      process2.closed.then(() => {
        closed = true;
        if (!expectedEof)
          fail("FFmpeg exited before the original Android video was finalized.");
      });
      process2.input.once("error", () => fail("FFmpeg stopped accepting the original Android video."));
      await bounded(process2.launched, IO_TIMEOUT, "FFmpeg did not start in time.", signal).catch(() => {
        signal.throwIfAborted();
        throw new H264RecordingError("Could not start FFmpeg for the original Android video. Make sure ffmpeg is installed.");
      });
      async function write(data) {
        signal.throwIfAborted();
        await writeFrame(process2.input, data, signal).catch(() => {
          signal.throwIfAborted();
          throw new H264RecordingError("FFmpeg stopped accepting the original Android video.");
        });
        signal.throwIfAborted();
      }
      await write(IVF_HEADER);
      for (;; ) {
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
      process2.input.end();
      const timeout = "FFmpeg timed out finalizing the original Android video.";
      const status = await bounded(process2.closed, FINALIZE_TIMEOUT, timeout, signal).catch(() => {
        signal.throwIfAborted();
        throw new H264RecordingError(timeout);
      });
      signal.throwIfAborted();
      if (status !== 0)
        throw new H264RecordingError("FFmpeg could not finalize the original Android video.");
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const destination = join(directory, `android-mirror-${timestamp}-${randomUUID()}.mp4`);
      linkSync(partial, destination);
      path = destination;
      settled = true;
    } catch (error) {
      if (error instanceof H264RecordingError)
        message = error.message;
      ready.reject(new Error(message));
    } finally {
      stop();
      pending.length = 0;
      if (encoder && !closed)
        await terminate(encoder).catch(() => {});
      if (temporary)
        await rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
    settled = true;
    return path ? { path } : { message };
  })();
  return {
    ready: ready.promise,
    offerUnit(data, receivedAtMs) {
      if (ending)
        return;
      const packetBytes = IVF_PACKET_HEADER_BYTES + data.length;
      if (!data.length || pendingBytes + packetBytes > RAW_PENDING_BYTES || pending.length >= RAW_PENDING_UNITS) {
        fail("The original Android video exceeded the recording buffer limit.");
        return;
      }
      if (!Number.isFinite(receivedAtMs) || receivedAtMs < 0 || lastReceivedAtMs !== undefined && receivedAtMs < lastReceivedAtMs) {
        fail("The original Android video has an invalid arrival timestamp.");
        return;
      }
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
    done
  };
}

// service/controller.ts
var MAX_FRAME = 8000000;
var MAX_SCREENSHOT = 64000000;
var CLEAR_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQUFAAAADEAGEplfmwAAAAAElFTkSuQmCC", "base64");
var SNAPSHOT_DELAY_MS = 25;
var SNAPSHOT_FALLBACK_MS = 1500;
var CAPTURE_DEADLINE_MS = 12000;
var VIDEO_STALL_MS = 8000;
var VIDEO_DRAIN_MS = 750;
var VIDEO_TERM_MS = 500;
var RAW_JOIN_MS = 12000;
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
var adbSelection = (serial, transportID) => transportID ? ["-t", transportID] : ["-s", serial];
var dpadKeys = {
  "dpad-up": "KEYCODE_DPAD_UP",
  "dpad-down": "KEYCODE_DPAD_DOWN",
  "dpad-left": "KEYCODE_DPAD_LEFT",
  "dpad-right": "KEYCODE_DPAD_RIGHT",
  "dpad-center": "KEYCODE_DPAD_CENTER"
};
function isDpadAction(action) {
  return typeof action === "string" && Object.hasOwn(dpadKeys, action);
}
var arrowKeys = new Map([
  ["ArrowUp", dpadKeys["dpad-up"]],
  ["ArrowDown", dpadKeys["dpad-down"]],
  ["ArrowLeft", dpadKeys["dpad-left"]],
  ["ArrowRight", dpadKeys["dpad-right"]]
]);
var recordingFailed = { message: "Could not record the Android mirror." };
var recordingUnavailable = { status: 409, message: "The mirror frame, device or viewer changed, or recording is already in use." };
function matchingTransport({ serial, transportID }, records) {
  if (!/^[1-9][0-9]{0,18}(?![\s\S])/.test(transportID))
    return;
  const matching = records.filter((device2) => device2.serial === serial);
  if (matching.length !== 1)
    return;
  const [device] = matching;
  const field = `transport_id:${transportID}`;
  if (device.transportID === transportID && device.fields.includes(field) && device.fields.filter((value) => value.startsWith("transport_id:")).length === 1 && !records.some((other) => other !== device && other.fields.includes(field)))
    return device;
}
function sameGeometry(a, b) {
  return a.width === b.width && a.height === b.height && a.inputWidth === b.inputWidth && a.inputHeight === b.inputHeight;
}
function displaySize(stdout) {
  const size = [...stdout.matchAll(/(?:Physical|Override) size:\s*(\d+)x(\d+)/g)].at(-1);
  const width = Number(size?.[1]), height = Number(size?.[2]);
  if (!(width > 0 && width <= 16384 && height > 0 && height <= 16384))
    throw new Error("size");
  return { width, height };
}
async function awaitAvdDisplay({ serial, transportID }, blocked) {
  for (let attempt = 0;attempt < 3; attempt++) {
    if (blocked())
      return false;
    try {
      const records = await adbInventory(AbortSignal.timeout(600));
      if (blocked())
        return false;
      const device = simulatorTransport(records, serial);
      if (!device || device.transportID !== transportID || isStandaloneSimulator(device.fields) || device.fields.filter((field) => field.startsWith("transport_id:")).length !== 1)
        return false;
      const stdout = await new Promise((resolve, reject) => {
        execFile2("adb", ["-t", transportID, "shell", "wm", "size"], { timeout: 600, env: childEnvironment() }, (error, output) => error ? reject(error) : resolve(output));
      });
      if (blocked())
        return false;
      displaySize(stdout);
      return true;
    } catch {
      if (blocked())
        return false;
      if (attempt < 2)
        await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }
  throw new Error("The virtual device's screen size is not ready yet. Try mirroring again.");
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
function pngSize(data, max = MAX_FRAME) {
  if (data.length < 45 || data.length > max || !data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || data.readUInt32BE(8) !== 13 || data.toString("ascii", 12, 16) !== "IHDR")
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
function pngContent(data) {
  const hash = createHash("sha256").update(data.subarray(16, 24));
  for (let offset = 8;offset + 12 <= data.length; ) {
    const length = data.readUInt32BE(offset);
    if (data.toString("ascii", offset + 4, offset + 8) === "IDAT") {
      hash.update(data.subarray(offset + 8, offset + 8 + length));
    }
    offset += length + 12;
  }
  return hash.digest("hex");
}

class Controller {
  emit;
  onTargetLost;
  state = {
    devices: [],
    selectedSerial: null,
    status: "idle",
    message: null,
    source: null,
    screenPower: false,
    gestureMode: "buffered"
  };
  frame = null;
  sequence = 1;
  clearSeq = this.sequence;
  frames = new Map;
  generation = 0;
  mirrorIntent = 0;
  owned = null;
  ownedMirror = null;
  gesture = null;
  target = null;
  selectedTransport = null;
  onFirstFrame;
  videoAttempt = null;
  videoRetryTimer = null;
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
  streamEpoch = 0;
  restartStream = null;
  rotationKind = null;
  originalCapture = null;
  recordingStart;
  recording = null;
  recordingCleanup = new Set;
  nativeRecordingCleanup;
  constructor(emit, onTargetLost = () => {}) {
    this.emit = emit;
    this.onTargetLost = onTargetLost;
  }
  run(args, scan = false, executable = "adb", maxBuffer = 1024 * 1024) {
    const commands = scan ? this.scans : this.commands;
    return new Promise((resolve, reject) => {
      const child = execFile2(executable, args, { timeout: 5000, maxBuffer, env: childEnvironment() }, (error, stdout) => {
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
    const { selectedSerial, source, gestureMode, rotation, screenPower, frozen, recording, recordingMode, recordingStartID } = this.state;
    try {
      this.emit({ selectedSerial, status, message, source, gestureMode, rotation, screenPower, frozen, recording, recordingMode, recordingStartID });
    } catch {}
  }
  probeMotion(selection, owned) {
    const args = [...selection, "shell", "input", ...owned ? ["motionevent"] : []];
    return new Promise((resolve, reject) => {
      const child = execFile2("adb", args, { timeout: 5000, maxBuffer: 1024 * 1024, env: childEnvironment(), signal: owned?.signal }, (error, stdout, stderr) => {
        this.commands.delete(child);
        if (owned) {
          if (error && !error.killed && !error.signal && stdout === "") {
            if (error.code === 1 && stderr === `missing action
`)
              return resolve(true);
            if (error.code === 127 && stderr === `input motionevent is not supported
`)
              return resolve(false);
          }
          return reject(error ?? new Error("Unrecognized simulator motion probe response"));
        }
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
  clear(cancelInput = true, transportChanged = false) {
    this.clearPresentationControls();
    this.endOriginalCapture();
    this.generation++;
    this.streamEpoch++;
    this.restartStream = null;
    this.rotationKind = null;
    this.state.rotation = false;
    this.state.screenPower = false;
    this.target = null;
    this.selectedTransport = null;
    this.onFirstFrame = undefined;
    this.onTargetLost(transportChanged);
    this.wheelSupported = null;
    this.motionSupport = null;
    this.state.gestureMode = "buffered";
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
    this.stopVideo();
    for (const child of this.commands)
      child.kill();
    this.commands.clear();
    this.clearInput(cancelInput);
    this.ownedMirror = null;
    for (const wake of this.waiters)
      wake();
  }
  publish(data, mime, size) {
    if (this.state.frozen)
      return;
    this.frame = { data, mime, seq: ++this.sequence, ...size };
    const frames = this.recording ?? this.recordingStart?.candidate;
    if (frames?.mode === "frames" && !frames.finish)
      frames.job.offer(this.frame);
    let { width: inputWidth, height: inputHeight } = this.display;
    if (size.width > size.height !== inputWidth > inputHeight)
      [inputWidth, inputHeight] = [inputHeight, inputWidth];
    this.frames.set(this.frame.seq, { ...size, inputWidth, inputHeight });
    while (this.frames.size > 128)
      this.frames.delete(this.frames.keys().next().value);
    if (this.startupTimer)
      clearTimeout(this.startupTimer);
    this.startupTimer = null;
    const source = mime === "image/jpeg" ? "video" : "snapshots";
    const sourceChanged = this.state.source !== source;
    this.state.source = source;
    if (this.state.status !== "live") {
      this.target = randomUUID2();
      const onFirstFrame = this.onFirstFrame;
      this.onFirstFrame = undefined;
      const serial = this.state.selectedSerial;
      const transportID = this.selectedTransport;
      if (serial && transportID)
        onFirstFrame?.({ target: this.target, serial, transportID });
      this.transition("live", null);
      const active = this.activeTarget();
      if (active)
        this.probeRotation(active);
    } else if (sourceChanged) {
      this.transition(this.state.status, this.state.message);
    }
    for (const wake of this.waiters)
      wake();
  }
  screenshot(selector, device, maxBuffer = MAX_FRAME) {
    return new Promise((resolve, reject) => {
      const child = execFile2("adb", [selector, device, "exec-out", "screencap", "-p"], { timeout: 5000, maxBuffer, encoding: "buffer", env: childEnvironment() }, (error, stdout) => {
        this.commands.delete(child);
        if (error)
          reject(error);
        else
          resolve(stdout);
      });
      this.commands.add(child);
    });
  }
  activeTarget() {
    const serial = this.state.selectedSerial;
    const transportID = this.selectedTransport;
    return this.state.status === "live" && serial && this.target && transportID ? { target: this.target, serial, transportID } : null;
  }
  async listDevices() {
    return parseMirrorDevices(await this.run(["devices", "-l"], true));
  }
  mirrorRevision() {
    return this.state.status === "live" || this.state.status === "starting" ? null : this.mirrorIntent;
  }
  noteMirrorIntent() {
    this.mirrorIntent++;
    if (this.recordingStart)
      this.cancelRecordingStart(this.recordingStart, true);
  }
  owns(serial) {
    return this.owned?.serial === serial;
  }
  attachOwned(pinned, revision, display, data, onFirstFrame) {
    if (pinned.signal.aborted || this.mirrorRevision() !== revision || !pngSize(data))
      return false;
    this.owned = pinned;
    this.startOwnedMirror(pinned, display, data, onFirstFrame);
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
    const valid2 = await confirmSimulator(pinned, pinned.signal);
    if (generation !== this.generation || this.ownedMirror !== pinned)
      return false;
    if (valid2)
      return true;
    this.loseOwnedMirror();
    return false;
  }
  loseOwnedMirror() {
    this.clear(false, true);
    this.state.selectedSerial = null;
    this.transition("error", "The simulator ADB transport changed or disconnected.");
  }
  startOwnedMirror(pinned, display, data, onFirstFrame) {
    this.clear();
    const generation = this.generation;
    this.ownedMirror = pinned;
    this.state.selectedSerial = pinned.serial;
    this.selectedTransport = pinned.transportID;
    this.onFirstFrame = onFirstFrame;
    this.display = display;
    this.transition("starting", null);
    this.publish(data, "image/png", pngSize(data));
    const startSnapshots = () => {
      const epoch = this.streamEpoch;
      const current = () => generation === this.generation && epoch === this.streamEpoch;
      const snapshot = async () => {
        if (!current())
          return;
        try {
          if (!await this.verifyOwned(pinned) || !current())
            return;
          const frame = await this.screenshot("-t", pinned.transportID);
          if (!current() || !await this.verifyOwned(pinned) || !current())
            return;
          const size = pngSize(frame);
          if (!size)
            throw new Error("Invalid PNG");
          this.publish(frame, "image/png", size);
        } catch {
          if (current())
            this.loseOwnedMirror();
        }
        if (current())
          this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
      };
      this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
    };
    this.restartStream = startSnapshots;
    startSnapshots();
  }
  verifyRecords(active, records, generation) {
    if (generation !== this.generation || this.ownedMirror || this.state.status !== "live" && this.state.status !== "starting" || this.state.selectedSerial !== active.serial || this.selectedTransport !== active.transportID)
      return false;
    if (matchingTransport(active, records))
      return true;
    this.clear(false, true);
    this.state.selectedSerial = null;
    this.transition("error", "The device ADB transport changed or disconnected. Select the device again to restart mirroring.");
    return false;
  }
  async verifyTransport(active) {
    if (this.activeTarget()?.target !== active.target)
      return false;
    if (this.ownedMirror)
      return await this.verifyOwned(this.ownedMirror) && this.activeTarget()?.target === active.target;
    const generation = this.generation;
    const records = await this.listDevices();
    return this.activeTarget()?.target === active.target && this.verifyRecords(active, records, generation);
  }
  async rotationValue(active, kind) {
    const prefix = ["-t", active.transportID, "shell"];
    if (kind === "simulator") {
      const output2 = await this.run([...prefix, "settings", "get", "system", "user_rotation"]);
      return /^[0-3]\n?$/.test(output2) ? Number(output2.trim()) : null;
    }
    if (kind === "physical") {
      const output2 = await this.run([...prefix, "cmd", "window", "user-rotation"]);
      if (!/^lock [0-3]\n?$/.test(output2))
        return null;
    }
    const output = await this.run([...prefix, "dumpsys", "window", "displays"], false, "adb", 1024 * 1024);
    const blocks = output.split(/(?=^\s*Display:\s*mDisplayId=\d+\b)/m);
    const primary = blocks.filter((block) => /^\s*Display:\s*mDisplayId=0\b/m.test(block));
    if (primary.length !== 1 || primary[0].length > 65536)
      return null;
    const matches = [...primary[0].matchAll(/\bmRotation=([0-3])\b/g)];
    return matches.length === 1 ? Number(matches[0][1]) : null;
  }
  async probeRotation(active) {
    try {
      if (!await this.verifyTransport(active))
        return;
      const records = await this.listDevices();
      const matches = records.filter((record) => record.serial === active.serial && record.transportID === active.transportID);
      if (matches.length !== 1)
        return;
      const simulator = isStandaloneSimulator(matches[0].fields);
      const kind = this.ownedMirror ? "simulator" : simulator ? null : /^emulator-[0-9]+$/.test(active.serial) ? "avd" : "physical";
      if (!kind || await this.rotationValue(active, kind) === null || !await this.verifyTransport(active))
        return;
      if (this.activeTarget()?.target !== active.target)
        return;
      this.rotationKind = kind;
      this.state.rotation = true;
      this.transition(this.state.status, this.state.message);
    } catch {}
  }
  pauseCapture() {
    if (this.recordingStart)
      this.cancelRecordingStart(this.recordingStart, true);
    this.endOriginalCapture();
    this.streamEpoch++;
    if (this.snapshotTimer)
      clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    if (this.startupTimer)
      clearTimeout(this.startupTimer);
    this.startupTimer = null;
    this.stopVideo();
    this.clearInput();
    this.frames.clear();
    this.frame = null;
    this.clearSeq = ++this.sequence;
    for (const wake of this.waiters)
      wake();
  }
  async rotate(action, serial, viewer) {
    const active = this.activeTarget();
    const generation = this.generation;
    const kind = this.rotationKind;
    const revision = this.controlRevision;
    const current = () => this.activeTarget()?.target === active?.target && this.controlRevision === revision && (this.controllerViewer === null || this.controllerViewer === viewer);
    if (!active || active.serial !== serial || !kind || !this.state.rotation || !current()) {
      return { status: 409, message: "Rotation is not available for this device." };
    }
    let before;
    let value;
    try {
      if (!await this.verifyTransport(active) || !current())
        return { status: 409, message: "The device or viewer changed." };
      value = await this.rotationValue(active, kind);
      const png = await this.screenshot("-t", active.transportID, MAX_SCREENSHOT);
      const size = pngSize(png, MAX_SCREENSHOT);
      if (value === null || !size || size.width === size.height) {
        if (value === null && this.activeTarget()?.target === active.target) {
          this.rotationKind = null;
          this.state.rotation = false;
          this.transition(this.state.status, this.state.message);
        }
        return { status: 409, message: "Rotation is unavailable or the display orientation cannot be confirmed." };
      }
      before = size;
      if (!await this.verifyTransport(active) || !current())
        return { status: 409, message: "The device or viewer changed." };
    } catch {
      return { status: 502, message: "Could not inspect the device rotation." };
    }
    this.pauseCapture();
    await this.waitForCancellation();
    let success = false;
    let latest = null;
    try {
      if (!await this.verifyTransport(active) || !current())
        throw new Error("changed");
      if (kind === "physical" && await this.rotationValue(active, kind) === null)
        throw new Error("unlocked");
      if (!await this.verifyTransport(active) || !current())
        throw new Error("changed");
      const next = String((value + (action === "rotate-right" ? 1 : 3)) % 4);
      await this.run(["-t", active.transportID, "shell", ...kind === "simulator" ? ["settings", "put", "system", "user_rotation", next] : ["cmd", "window", "user-rotation", "lock", next]]);
      const deadline = Date.now() + 2500;
      for (let attempt = 0;attempt < 15 && Date.now() < deadline; attempt++) {
        if (!await this.verifyTransport(active) || !current())
          break;
        const png = await this.screenshot("-t", active.transportID, MAX_SCREENSHOT);
        const size = pngSize(png, MAX_SCREENSHOT);
        if (size) {
          latest = png;
          if (size.width === before.height && size.height === before.width) {
            success = true;
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } catch {}
    let verified = false;
    if (this.activeTarget()?.target === active.target) {
      try {
        if (!latest && await this.verifyTransport(active))
          latest = await this.screenshot("-t", active.transportID, MAX_SCREENSHOT);
        verified = await this.verifyTransport(active) && current();
        if (latest && verified) {
          const size = pngSize(latest, MAX_SCREENSHOT);
          if (size && this.activeTarget()?.target === active.target) {
            this.publish(latest, "image/png", size);
          }
        }
      } catch {}
      if (this.activeTarget()?.target === active.target)
        this.restartStream?.();
    }
    if (generation === this.generation && !this.target && this.state.selectedSerial === serial && this.state.status === "live") {
      this.clear(false);
      this.state.selectedSerial = null;
      this.transition("error", "The device ADB transport changed or disconnected.");
    }
    return success && verified ? { status: 200 } : { status: 502, message: "Rotation could not be confirmed; the app or device may disallow it." };
  }
  async mirrorScreenshot(serial) {
    if (this.state.frozen)
      return { status: 409, message: "Resume the mirror before taking a screenshot." };
    const active = this.activeTarget();
    if (!active || active.serial !== serial)
      return { status: 409, message: "The selected device is no longer available." };
    try {
      if (!await this.verifyTransport(active))
        return { status: 409, message: "The selected device transport changed." };
      const data = await this.screenshot("-t", active.transportID, MAX_SCREENSHOT);
      if (!await this.verifyTransport(active))
        return { status: 409, message: "The selected device transport changed." };
      if (!pngSize(data, MAX_SCREENSHOT))
        return { status: 502, message: "Device returned an invalid PNG screenshot." };
      return { status: 200, data };
    } catch {
      return { status: 502, message: "Could not capture the device screenshot or verify its transport." };
    }
  }
  hasManualControl() {
    return !!this.state.frozen || this.controllerViewer !== null || this.pending !== null;
  }
  dockFrame(serial, context, allowHeld = false) {
    return !!context.viewer && (this.controllerViewer === null || this.controllerViewer === context.viewer) && !!this.target && this.state.status === "live" && this.state.selectedSerial === serial && (this.state.frozen ? allowHeld && context.seq === this.frame?.seq : this.frames.has(context.seq));
  }
  ownedDockFrame(pinned, context) {
    const { target, controlRevision, streamEpoch, mirrorIntent } = this;
    const current = () => this.owned === pinned && this.ownedMirror === pinned && !pinned.signal.aborted && this.target === target && this.selectedTransport === pinned.transportID && this.controlRevision === controlRevision && this.streamEpoch === streamEpoch && this.mirrorIntent === mirrorIntent && this.dockFrame(pinned.serial, context);
    return current() ? current : null;
  }
  setGestureMode(serial, mode, context) {
    if (!this.dockFrame(serial, context))
      return false;
    if (this.state.gestureMode === mode)
      return true;
    if (this.pending && this.pending.viewer !== context.viewer)
      return false;
    this.clearInput();
    this.state.gestureMode = mode;
    this.transition(this.state.status, this.state.message);
    return true;
  }
  freeze(serial, frozen, context) {
    if (!this.dockFrame(serial, context, !frozen))
      return false;
    if (frozen && (this.recordingStart || this.recording || this.drainingNative(this.activeTarget())))
      return false;
    if (!!this.state.frozen === frozen)
      return true;
    this.state.frozen = frozen;
    if (frozen) {
      this.clearInput();
      this.frames.clear();
    }
    this.transition(this.state.status, this.state.message);
    return true;
  }
  clearPresentationControls() {
    this.state.frozen = false;
    if (this.recordingStart)
      this.cancelRecordingStart(this.recordingStart, false);
    if (this.recording)
      this.finishRecording(this.recording);
  }
  endOriginalCapture() {
    const capture = this.originalCapture;
    this.originalCapture = null;
    capture?.end();
  }
  clearRecordingMode() {
    this.state.recording = false;
    delete this.state.recordingMode;
    delete this.state.recordingStartID;
  }
  finishRecording(recording, discard = false) {
    this.clearRecordingMode();
    if (recording.mode === "stream")
      recording.detach();
    return recording.finish ??= (discard ? recording.job.cancel() : recording.job.finish()).then((result) => ("path" in result) ? result : recordingFailed, () => recordingFailed);
  }
  discardRecordingCandidate(start) {
    const candidate = start.candidate;
    delete start.candidate;
    if (!candidate)
      return;
    if (candidate.mode === "stream")
      candidate.detach();
    const cleanup = candidate.job.cancel().catch(() => recordingFailed);
    if (candidate.mode === "simulator") {
      this.nativeRecordingCleanup = { active: start.active, done: cleanup };
      cleanup.then(() => {
        if (this.nativeRecordingCleanup?.done === cleanup)
          this.nativeRecordingCleanup = undefined;
      });
    }
    this.recordingCleanup.add(cleanup);
    cleanup.then(() => this.recordingCleanup.delete(cleanup));
  }
  cancelRecordingStart(start, announce) {
    if (this.recordingStart !== start)
      return;
    this.recordingStart = undefined;
    start.dispose();
    start.abort.abort();
    this.discardRecordingCandidate(start);
    if (this.state.recordingStartID === start.id) {
      this.clearRecordingMode();
      if (announce)
        this.transition(this.state.status, this.state.message);
    }
  }
  recordingStartCurrent(start) {
    const active = this.activeTarget();
    return this.recordingStart === start && !start.signal.aborted && !start.abort.signal.aborted && start.permitted() && active?.target === start.active.target && active.serial === start.active.serial && active.transportID === start.active.transportID && this.generation === start.generation && this.streamEpoch === start.epoch && this.controlRevision === start.revision && (!start.native || !!this.ownedMirror && this.dockFrame(active.serial, start.context)) && (this.controllerViewer === null || this.controllerViewer === start.context.viewer);
  }
  recordingOptions() {
    return { directory: join2(homedir(), "Downloads"), env: childEnvironment() };
  }
  async waitForOriginal(start, capture) {
    const { signal } = start.abort;
    return new Promise((resolve) => {
      let detach = () => {};
      let provisional;
      let timer;
      const ready = (joined) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", unavailable);
        resolve(joined);
      };
      const unavailable = () => {
        detach();
        if (provisional && start.candidate === provisional)
          this.discardRecordingCandidate(start);
        ready(false);
      };
      timer = setTimeout(() => {
        if (!provisional)
          unavailable();
      }, RAW_JOIN_MS);
      signal.addEventListener("abort", unavailable, { once: true });
      detach = capture.arm({
        unit: (data, receivedAtMs) => {
          if (!provisional) {
            if (!this.recordingStartCurrent(start))
              return unavailable();
            clearTimeout(timer);
            const job = startH264Recording(this.recordingOptions());
            provisional = start.candidate = { mode: "stream", job, detach: () => detach() };
            job.ready.then(() => ready(true), unavailable);
            job.done.then(() => {
              if (start.candidate === provisional)
                unavailable();
            }, unavailable);
          }
          if (provisional.mode === "stream")
            provisional.job.offerUnit(data, receivedAtMs);
        },
        end: (reason) => {
          if (provisional && this.recording === provisional) {
            if (!provisional.finish) {
              this.finishRecording(provisional, reason === "unsupported");
              this.transition(this.state.status, this.state.message);
            }
          } else
            unavailable();
        }
      });
      if (signal.aborted || !capture.available)
        unavailable();
    });
  }
  async prepareRecording(start) {
    const capture = this.originalCapture;
    if (capture)
      start.capture = capture;
    try {
      if (!await this.verifyTransport(start.active) || !this.recordingStartCurrent(start))
        return recordingUnavailable;
      if (start.native) {
        const job2 = start.native(start.active, () => this.recordingStartCurrent(start));
        if (!job2)
          return recordingUnavailable;
        start.candidate = { mode: "simulator", job: job2 };
        this.state.recordingMode = "simulator";
        this.state.recordingStartID = start.id;
        this.transition(this.state.status, this.state.message);
        const result = await job2.ready;
        if (!this.recordingStartCurrent(start))
          return recordingUnavailable;
        if ("message" in result)
          return result;
        if (!await this.verifyTransport(start.active) || !this.recordingStartCurrent(start))
          return recordingUnavailable;
        return { acknowledge: () => this.acknowledgeRecording(start) };
      }
      if (capture?.available && capture === this.originalCapture) {
        const joining = this.waitForOriginal(start, capture);
        this.state.recordingMode = "waiting";
        this.state.recordingStartID = start.id;
        this.transition(this.state.status, this.state.message);
        if (await joining && this.recordingStartCurrent(start)) {
          if (!await this.verifyTransport(start.active) || !this.recordingStartCurrent(start))
            return recordingUnavailable;
          if (start.candidate?.mode === "stream" && capture === this.originalCapture) {
            return { acknowledge: () => this.acknowledgeRecording(start) };
          }
        }
      }
      delete start.capture;
      if (!this.recordingStartCurrent(start) || !this.frame)
        return recordingUnavailable;
      this.discardRecordingCandidate(start);
      const job = startMirrorRecording(this.frame, { ...this.recordingOptions(), pngOnly: !!this.ownedMirror });
      start.candidate = { mode: "frames", job };
      try {
        await job.ready;
      } catch (error) {
        if (!this.recordingStartCurrent(start))
          return recordingUnavailable;
        const missingEncoder = error instanceof Error && error.message.includes("Could not start FFmpeg. Make sure ffmpeg is installed and on the service PATH (");
        return { status: 502, message: missingEncoder ? "Could not start FFmpeg. Install it on the OpenChamber host and make sure it is on PATH." : recordingFailed.message };
      }
      if (!this.recordingStartCurrent(start) || !await this.verifyTransport(start.active) || !this.recordingStartCurrent(start))
        return recordingUnavailable;
      return { acknowledge: () => this.acknowledgeRecording(start) };
    } catch {
      return this.recordingStartCurrent(start) ? { status: 502, ...recordingFailed } : recordingUnavailable;
    }
  }
  acknowledgeRecording(start) {
    const recording = start.candidate;
    if (!recording || !this.recordingStartCurrent(start)) {
      this.cancelRecordingStart(start, true);
      return recordingUnavailable;
    }
    this.recordingStart = undefined;
    delete start.candidate;
    start.dispose();
    this.recording = recording;
    this.state.recording = true;
    this.state.recordingMode = recording.mode;
    delete this.state.recordingStartID;
    this.transition(this.state.status, this.state.message);
    const settled = (result) => {
      if (this.recording !== recording)
        return;
      this.recording = null;
      const wasActive = !!this.state.recording;
      this.clearRecordingMode();
      if (this.activeTarget()?.target !== start.active.target || recording.manual)
        return;
      if (recording.mode === "stream") {
        recording.detach();
        this.transition(this.state.status, "path" in result ? `Recording saved: ${result.path}` : "Could not save the original Android video.");
      } else if (recording.mode === "simulator" && wasActive) {
        this.transition(this.state.status, "path" in result ? `Recording saved: ${result.path}` : result.message);
      } else if (wasActive) {
        this.transition(this.state.status, "message" in result ? "Could not save the recording. Check FFmpeg with libx264 and access to Downloads." : this.state.message);
      }
    };
    recording.job.done.then(settled, () => settled(recordingFailed));
    if (recording.mode === "simulator")
      recording.job.acknowledge();
    return { status: 200 };
  }
  drainingNative(active) {
    const draining = this.nativeRecordingCleanup?.active;
    return !!active && draining?.serial === active.serial && draining.transportID === active.transportID;
  }
  beginRecording(serial, context, signal, permitted, native) {
    const active = this.activeTarget();
    if (!active || !permitted() || signal.aborted || !this.dockFrame(serial, context, true))
      return recordingUnavailable;
    if (this.state.frozen)
      return { status: 409, message: "Resume the mirror before recording." };
    if (this.recording || this.recordingStart || this.drainingNative(active) || native && !this.ownedMirror)
      return recordingUnavailable;
    const canceled = () => this.cancelRecordingStart(start, true);
    const start = {
      id: randomUUID2(),
      active,
      context,
      signal,
      permitted,
      abort: new AbortController,
      native,
      revision: this.controlRevision,
      generation: this.generation,
      epoch: this.streamEpoch,
      dispose: () => signal.removeEventListener("abort", canceled)
    };
    this.recordingStart = start;
    signal.addEventListener("abort", canceled, { once: true });
    const ready = this.prepareRecording(start).then((result) => {
      if (!("acknowledge" in result))
        this.cancelRecordingStart(start, true);
      return result;
    });
    return { ready };
  }
  cancelRecording(serial, startID, context) {
    const start = this.recordingStart;
    if (!start || start.id !== startID || this.state.recordingStartID !== startID || start.context.viewer !== context.viewer || !this.recordingStartCurrent(start) || !this.dockFrame(serial, context, true))
      return false;
    this.cancelRecordingStart(start, true);
    return true;
  }
  endRecording(serial, context) {
    const recording = this.recording;
    if (!recording || !this.state.recording || !this.dockFrame(serial, context, true))
      return null;
    recording.manual = true;
    const finished = this.finishRecording(recording);
    this.transition(this.state.status, this.state.message);
    return { finished };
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
  stopSelectedTransport(serial, transportID) {
    if (this.state.selectedSerial === serial && this.selectedTransport === transportID)
      this.stop();
  }
  async shutdown() {
    const video = this.videoAttempt;
    this.stop();
    for (const child of this.scans)
      child.kill();
    this.scans.clear();
    await Promise.allSettled([...this.cancellations, ...this.recordingCleanup, this.recording?.finish, video?.terminated]);
  }
  async scanRecords() {
    const generation = this.generation;
    const serial = this.state.selectedSerial;
    const transportID = this.selectedTransport;
    try {
      const records = await this.listDevices();
      this.state.devices = records.map(({ serial: serial2, label, transportID: transportID2 }) => ({ serial: serial2, label, transportID: transportID2 }));
      if (generation !== this.generation)
        return records;
      if (serial && transportID && !this.ownedMirror) {
        this.verifyRecords({ serial, transportID }, records, generation);
      } else if (this.state.selectedSerial && !this.state.devices.some((d) => d.serial === this.state.selectedSerial)) {
        this.clear(!this.ownedMirror, !!this.ownedMirror);
        this.state.selectedSerial = null;
        this.transition("error", "The device is disconnected or not authorized.");
      } else if (this.ownedMirror) {
        const matching = records.filter((record) => record.serial === serial);
        if (matching.length !== 1 || matching[0].transportID !== transportID)
          this.loseOwnedMirror();
      }
      return records;
    } catch {
      this.state.devices = [];
      if (generation === this.generation) {
        this.clear(!this.ownedMirror, !!this.ownedMirror);
        this.state.selectedSerial = null;
        this.transition("error", "Could not list ADB devices.");
      }
      return null;
    }
  }
  async scan() {
    return await this.scanRecords() !== null;
  }
  stopVideo() {
    if (this.videoRetryTimer)
      clearTimeout(this.videoRetryTimer);
    this.videoRetryTimer = null;
    this.videoAttempt?.stop();
  }
  startMirrorVideo(generation, pinned, selection, origin) {
    const epoch = this.streamEpoch;
    const current = () => generation === this.generation && epoch === this.streamEpoch;
    let jpegVersion = 0;
    let lastJpeg = null;
    let lastUsable = performance.now();
    let failures = 0;
    let missingFFmpeg = false;
    let retryDelay = 1000;
    let watchdog = null;
    const verify = async () => {
      const records = await this.listDevices();
      return current() && pinned !== null && this.verifyRecords(pinned, records, generation);
    };
    const retry = () => {
      if (!pinned || !current() || this.videoRetryTimer)
        return;
      this.videoRetryTimer = setTimeout(async () => {
        this.videoRetryTimer = null;
        if (!current())
          return;
        try {
          if (await verify())
            openVideo(true);
        } catch {
          retry();
        }
      }, retryDelay);
      retryDelay = Math.min(30000, retryDelay * 2);
    };
    const openVideo = (checkFirstBytes) => {
      if (!current() || this.videoAttempt)
        return;
      const original = pinned ? new AnnexBJoiner : null;
      this.originalCapture = original;
      const endOriginal = () => {
        if (original && this.originalCapture === original)
          this.endOriginalCapture();
      };
      const env = childEnvironment();
      const adb = spawn2("adb", [...selection, "exec-out", "screenrecord", "--output-format=h264", "-"], { stdio: ["ignore", "pipe", "ignore"], env });
      const ffmpeg2 = spawn2("ffmpeg", [
        "-loglevel",
        "error",
        "-f",
        "h264",
        "-i",
        "pipe:0",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "pipe:1"
      ], { stdio: ["pipe", "pipe", "ignore"], env });
      const raw = adb.stdout;
      const input = ffmpeg2.stdin;
      let phase = "running";
      let verified = !checkFirstBytes;
      let timer;
      let firstJpegTimer;
      const unreaped = new Set([adb, ffmpeg2]);
      let reaped;
      let terminated;
      const attempt = {
        stop: () => stop(),
        closed: new Promise((resolve) => {
          reaped = resolve;
        }),
        terminated: new Promise((resolve) => {
          terminated = resolve;
        })
      };
      this.videoAttempt = attempt;
      const active = () => current() && this.videoAttempt === attempt;
      const stop = () => {
        if (phase === "stopping" || !unreaped.size)
          return;
        phase = "stopping";
        clearTimeout(timer);
        clearTimeout(firstJpegTimer);
        endOriginal();
        raw.unpipe(input);
        raw.destroy();
        input.destroy();
        ffmpeg2.stdout.destroy();
        for (const child of unreaped)
          child.kill("SIGTERM");
        timer = setTimeout(() => {
          for (const child of unreaped)
            child.kill("SIGKILL");
          terminated();
        }, VIDEO_TERM_MS);
      };
      const onClosed = (child, code) => {
        if (!unreaped.delete(child))
          return;
        if (!unreaped.size) {
          clearTimeout(timer);
          clearTimeout(firstJpegTimer);
          endOriginal();
          if (this.videoAttempt === attempt)
            this.videoAttempt = null;
          reaped();
          terminated();
          if (current()) {
            watchdog = null;
            retry();
          }
        } else if (phase !== "draining" || code !== 0)
          stop();
      };
      adb.once("close", (code) => onClosed(adb, code));
      ffmpeg2.once("close", (code) => onClosed(ffmpeg2, code));
      adb.on("error", stop);
      ffmpeg2.on("error", (error) => {
        if (active() && error.code === "ENOENT")
          missingFFmpeg = true;
        stop();
      });
      raw.on("error", stop);
      input.on("error", stop);
      ffmpeg2.stdout.on("error", stop);
      raw.once("end", () => {
        if (phase !== "running")
          return;
        if (!verified)
          return stop();
        phase = "draining";
        clearTimeout(firstJpegTimer);
        endOriginal();
        timer = setTimeout(stop, VIDEO_DRAIN_MS);
      });
      const recordingOriginal = () => original !== null && (this.recordingStart?.capture === original || this.recording?.mode === "stream" && !this.recording.finish);
      const firstJpegTimedOut = () => {
        if (!active() || phase !== "running")
          return;
        if (recordingOriginal())
          firstJpegTimer = setTimeout(firstJpegTimedOut, 1000);
        else
          stop();
      };
      if (pinned)
        firstJpegTimer = setTimeout(firstJpegTimedOut, VIDEO_STALL_MS);
      let attemptJpeg = null;
      let streak = 0;
      let baseline;
      let snapshotsAdvanced = false;
      watchdog = (data, now) => {
        if (!pinned || phase !== "running" || attemptJpeg === null)
          return;
        if (!snapshotsAdvanced) {
          const content = pngContent(data);
          baseline ??= content;
          snapshotsAdvanced = baseline !== content;
        }
        if (now - attemptJpeg >= VIDEO_STALL_MS && snapshotsAdvanced && !recordingOriginal())
          stop();
      };
      let buffer = Buffer.alloc(0);
      const soi = Buffer.from([255, 216]), eoi = Buffer.from([255, 217]);
      ffmpeg2.stdout.on("data", (chunk) => {
        if (!active() || !verified || phase === "stopping")
          return;
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length) {
          const start = buffer.indexOf(soi);
          if (start < 0) {
            buffer = buffer.subarray(Math.max(0, buffer.length - 1));
            break;
          }
          if (start)
            buffer = buffer.subarray(start);
          const end = buffer.indexOf(eoi, 2);
          if (end < 0) {
            if (buffer.length > MAX_FRAME)
              stop();
            break;
          }
          const data = buffer.subarray(0, end + 2);
          buffer = buffer.subarray(end + 2);
          if (data.length > MAX_FRAME) {
            stop();
            break;
          }
          const size = jpegSize(data);
          if (!size)
            continue;
          if (attemptJpeg === null)
            clearTimeout(firstJpegTimer);
          const now = performance.now();
          if (attemptJpeg === null || now - attemptJpeg >= SNAPSHOT_FALLBACK_MS)
            streak = now;
          if (now - streak >= VIDEO_STALL_MS)
            retryDelay = 1000;
          attemptJpeg = lastJpeg = lastUsable = now;
          failures = 0;
          baseline = undefined;
          snapshotsAdvanced = false;
          jpegVersion++;
          this.publish(data, "image/jpeg", size);
        }
      });
      const connect = () => {
        raw.pipe(input);
        if (original)
          raw.on("data", (chunk) => {
            if (active() && this.originalCapture === original)
              original.push(chunk);
          });
      };
      if (!checkFirstBytes)
        connect();
      else
        raw.once("readable", async () => {
          if (!active() || phase !== "running")
            return;
          if (!raw.readableLength) {
            raw.resume();
            return;
          }
          try {
            if (!await verify() || !active() || phase !== "running")
              return;
            verified = true;
            connect();
          } catch {
            stop();
          }
        });
    };
    const publishSnapshot = async (data, size, version, observe) => {
      if (!current() || version !== jpegVersion)
        return;
      if (pinned) {
        const records = await this.listDevices();
        if (!current() || version !== jpegVersion || !this.verifyRecords(pinned, records, generation))
          return;
      }
      lastUsable = performance.now();
      failures = 0;
      this.publish(data, "image/png", size);
      if (current() && observe === watchdog)
        observe?.(data, lastUsable);
    };
    const snapshot = async () => {
      if (!current())
        return;
      if (lastJpeg === null || performance.now() - lastJpeg >= SNAPSHOT_FALLBACK_MS) {
        const version = jpegVersion;
        const observe = watchdog;
        try {
          const data = await this.screenshot(...selection);
          if (!current() || version !== jpegVersion)
            return;
          const size = pngSize(data);
          if (!size)
            throw new Error("invalid PNG");
          await publishSnapshot(data, size, version, observe);
        } catch {
          if (!current())
            return;
          if (version === jpegVersion && ++failures >= 3 && performance.now() - lastUsable >= CAPTURE_DEADLINE_MS && this.state.status === "live") {
            this.clear();
            this.transition("error", "Screen capture failed. Check the device connection.");
          }
        } finally {
          if (current())
            this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
        }
      } else {
        this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
      }
    };
    if (!this.frame) {
      this.startupTimer = setTimeout(() => {
        if (!current() || this.state.status === "live")
          return;
        this.clear();
        const hint = missingFFmpeg ? "FFmpeg not found. Install FFmpeg and add it to PATH." : "Check ADB and FFmpeg.";
        this.transition("error", `No first frame after 12 seconds. ${hint}`);
      }, CAPTURE_DEADLINE_MS);
    }
    const previous = this.videoAttempt;
    const reopen = async () => {
      if (!current())
        return;
      try {
        if (!pinned || await verify())
          openVideo(!!pinned);
      } catch {
        retry();
      }
    };
    if (previous)
      previous.closed.then(reopen);
    else if (origin === "resume")
      reopen();
    else
      openVideo(false);
    snapshot();
  }
  async select(serial, expectedTransportID, onFirstFrame, blocked = () => false) {
    if (blocked())
      return 409;
    const records = await this.scanRecords();
    if (!records)
      return 500;
    if (blocked())
      return 409;
    if (this.owned?.serial === serial) {
      const pinned = this.owned;
      if (expectedTransportID !== pinned.transportID)
        return 409;
      try {
        const frame = await probeSimulator(pinned, pinned.signal);
        if (this.owned !== pinned || blocked())
          return 409;
        this.startOwnedMirror(pinned, frame.display, frame.data, onFirstFrame);
        return 200;
      } catch {
        return 409;
      }
    }
    const selected = records.filter((device) => device.serial === serial);
    if (!selected.length) {
      if (expectedTransportID !== null)
        return 409;
      this.transition(this.state.status, "The device was not found or is not authorized.");
      return 400;
    }
    const transportID = selected[0].transportID;
    if (transportID ? !matchingTransport({ serial, transportID }, records) : selected.length !== 1 || selected[0].fields.some((field) => field.startsWith("transport_id:"))) {
      this.transition(this.state.status, "Could not uniquely identify the selected device's ADB transport.");
      return 409;
    }
    if (transportID !== expectedTransportID)
      return 409;
    this.clear();
    await this.waitForCancellation();
    const generation = this.generation;
    this.state.selectedSerial = serial;
    this.selectedTransport = transportID;
    const fields = selected[0].fields;
    this.state.screenPower = !!transportID && !isStandaloneSimulator(fields) && !fields.includes("device:simulator") && !fields.includes("model:Compose_Preview_Simulator");
    const selection = adbSelection(serial, this.selectedTransport);
    this.onFirstFrame = onFirstFrame;
    this.transition("starting", null);
    try {
      const stdout = await this.run([...selection, "shell", "wm", "size"]);
      if (generation !== this.generation)
        return 409;
      const pinned = transportID ? { serial, transportID } : null;
      if (pinned) {
        const current = await this.listDevices();
        if (!this.verifyRecords(pinned, current, generation))
          return 409;
      }
      this.display = displaySize(stdout);
      this.restartStream = () => this.startMirrorVideo(generation, pinned, selection, "resume");
      this.startMirrorVideo(generation, pinned, selection, "initial");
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
  clearInput(cancel = true) {
    const touch = this.pending;
    const buffered = this.gesture !== null;
    this.pending = null;
    this.gesture = null;
    if (!cancel || buffered || !touch)
      return;
    const cancellation = this.cancelTouch(touch);
    this.cancellations.add(cancellation);
    cancellation.finally(() => this.cancellations.delete(cancellation));
  }
  async cancelTouch({ owned, pinned, selection, x, y }) {
    if (owned && (!await confirmSimulator(owned, owned.signal).catch(() => false) || this.owned !== owned || owned.signal.aborted))
      return;
    if (pinned) {
      const records = await adbInventory(AbortSignal.timeout(600)).catch(() => null);
      if (!records || matchingTransport(pinned, records)?.status !== "device")
        return;
    }
    await new Promise((resolve) => {
      execFile2("adb", [...selection, "shell", "input", "motionevent", "CANCEL", String(x), String(y)], { timeout: 2000, env: childEnvironment(), signal: owned?.signal }, () => resolve());
    });
  }
  async waitForCancellation() {
    await Promise.allSettled(this.cancellations);
  }
  control(controller, viewer) {
    const owner = controller === "user" ? viewer ?? "" : null;
    if (this.pending && this.pending.viewer !== owner)
      this.clearInput();
    const changed = this.controllerViewer !== owner;
    if (changed)
      this.controlRevision++;
    this.controllerViewer = owner;
    if (changed && this.recordingStart)
      this.cancelRecordingStart(this.recordingStart, true);
  }
  async navigation(action, serial, viewer, seq) {
    if (this.state.status !== "live" || this.state.selectedSerial !== serial) {
      return { status: 409, message: "The selected device is no longer available." };
    }
    if (this.state.frozen)
      return { status: 409, message: "Resume the mirror before sending input." };
    if (action === "screen-power" && this.state.screenPower !== true) {
      return { status: 409, message: "Screen power is unavailable for the selected device." };
    }
    if (this.controllerViewer !== null && this.controllerViewer !== viewer) {
      return { status: 409, message: "Another viewer controls the device." };
    }
    if (action === "rotate-left" || action === "rotate-right")
      return this.rotate(action, serial, viewer);
    if (action === "screen-power" || isDpadAction(action)) {
      const active2 = this.activeTarget();
      if (!active2 || active2.serial !== serial)
        return { status: 409, message: "The selected device is no longer available." };
      const revision2 = this.controlRevision;
      const current2 = () => !this.state.frozen && this.controlRevision === revision2 && (this.controllerViewer === null || this.controllerViewer === viewer) && (action === "screen-power" ? this.state.screenPower === true : seq !== undefined && this.dockFrame(serial, { viewer, seq }));
      const changed = { status: 409, message: "The selected device, viewer or frame changed." };
      try {
        if (!current2() || !await this.verifyTransport(active2) || !current2())
          return changed;
        await this.run([
          "-t",
          active2.transportID,
          "shell",
          "input",
          "keyevent",
          action === "screen-power" ? "KEYCODE_POWER" : dpadKeys[action]
        ]);
        return { status: 200 };
      } catch {
        return { status: 500, message: "Could not send the navigation action to the device." };
      }
    }
    const keys = {
      back: "KEYCODE_BACK",
      home: "KEYCODE_HOME",
      recents: "KEYCODE_APP_SWITCH",
      "volume-down": "KEYCODE_VOLUME_DOWN",
      "volume-up": "KEYCODE_VOLUME_UP"
    };
    const active = this.activeTarget();
    if (this.selectedTransport && !active)
      return { status: 409 };
    const generation = this.generation;
    const epoch = this.streamEpoch;
    const revision = this.controlRevision;
    const current = () => generation === this.generation && epoch === this.streamEpoch && this.controlRevision === revision && !this.state.frozen && (this.controllerViewer === null || this.controllerViewer === viewer);
    const selection = adbSelection(serial, this.selectedTransport);
    try {
      if (active && (!await this.verifyTransport(active) || !current()))
        return { status: 409 };
      await this.run([...selection, "shell", "input", "keyevent", keys[action]]);
      return { status: 200 };
    } catch {
      return { status: 500, message: "Could not send the navigation action to the device." };
    }
  }
  async input(events, seq, viewer) {
    const frame = this.frames.get(seq);
    const serial = this.state.selectedSerial;
    if (this.state.frozen || !frame || !serial || this.state.status !== "live") {
      if (this.pending?.viewer === viewer)
        this.clearInput();
      return 409;
    }
    if (this.controllerViewer !== null && this.controllerViewer !== viewer)
      return 409;
    const generation = this.generation;
    const epoch = this.streamEpoch;
    const current = () => generation === this.generation && epoch === this.streamEpoch && !this.state.frozen;
    const revision = this.controlRevision;
    const contextCurrent = () => current() && this.state.status === "live" && this.state.selectedSerial === serial && this.controlRevision === revision && (this.controllerViewer === null || this.controllerViewer === viewer);
    const owned = this.ownedMirror;
    const active = this.activeTarget();
    if (this.selectedTransport && !active)
      return 409;
    const pinned = owned ? null : active;
    const selection = adbSelection(serial, this.selectedTransport);
    const coordinates = (x, y) => ({
      x: Math.max(0, Math.min(frame.inputWidth - 1, Math.round(x * frame.inputWidth / frame.width))),
      y: Math.max(0, Math.min(frame.inputHeight - 1, Math.round(y * frame.inputHeight / frame.height)))
    });
    for (let i = 0;i < events.length; i++) {
      let event = events[i];
      if (event.type === "key" || event.type === "text") {
        if (event.type === "key" && (event.action !== "down" || event.modifiers.ctrl || event.modifiers.meta))
          continue;
        const arrow = event.type === "key" ? arrowKeys.get(event.key) : undefined;
        const keycode = event.type === "key" && event.key === "Backspace" ? "KEYCODE_DEL" : event.type === "key" && event.key === "Enter" ? "KEYCODE_ENTER" : arrow;
        const text = event.type === "text" ? event.text : event.key;
        if (event.type === "key" && !keycode && [...keySegmenter.segment(text)].length !== 1)
          continue;
        if (!keycode && !transportableText(text))
          return 422;
        if (event.type === "key" && !keycode && /\p{Cc}/u.test(text))
          continue;
        if (!viewer || this.controllerViewer !== viewer || !active || !contextCurrent())
          return 409;
        try {
          if (!await this.verifyTransport(active) || !contextCurrent() || this.controllerViewer !== viewer)
            return 409;
          await this.run(["-t", active.transportID, "shell", "input", ...keycode ? ["keyevent", keycode] : ["text", shellWord(text)]]);
          if (!contextCurrent() || this.controllerViewer !== viewer || this.activeTarget()?.target !== active.target)
            return 409;
        } catch {
          return contextCurrent() ? 500 : 409;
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
            const api = (await this.run([...selection, "shell", "getprop", "ro.build.version.sdk"])).trim();
            if (!(pinned ? contextCurrent() : current()))
              return 409;
            if (!/^\d+$/.test(api))
              return 500;
            this.wheelSupported = Number(api) >= 35;
          }
          if (!this.wheelSupported)
            continue;
          const { x: x2, y: y2 } = coordinates(event.x, event.y);
          const amount = -Math.sign(delta) * Math.min(3, Math.max(0.1, Math.abs(delta) / 100));
          if (pinned && (!contextCurrent() || this.pending || !await this.verifyTransport(pinned) || !contextCurrent() || this.pending))
            return 409;
          await this.run([...selection, "shell", "input", "mouse", "scroll", String(x2), String(y2), "--axis", `VSCROLL,${amount}`]);
          if (!current())
            return 409;
        } catch {
          return (pinned ? contextCurrent() : current()) ? 500 : 409;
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
      let buffered = this.state.gestureMode === "buffered" || this.gesture !== null;
      if (event.action === "down" && !buffered) {
        const stillCurrent = () => contextCurrent() && !this.pending;
        if (owned && !this.motionSupport) {
          try {
            if (!await this.verifyOwned(owned) || owned.signal.aborted || !stillCurrent())
              return 409;
          } catch {
            return current() ? 500 : 409;
          }
        }
        const support = this.motionSupport ??= this.probeMotion(selection, owned);
        try {
          buffered = !await support;
        } catch {
          if (this.motionSupport === support)
            this.motionSupport = null;
          return current() ? 500 : 409;
        }
        if (!stillCurrent())
          return 409;
      }
      if (buffered) {
        if (event.action === "down")
          this.gesture = { x, y, started: Date.now() };
        if (event.action !== "up") {
          this.pending = { selection, viewer, width: frame.width, height: frame.height, x, y };
          continue;
        }
        const previous2 = this.pending;
        const start = this.gesture;
        if (!start)
          continue;
        const duration = String(Math.min(500, Math.max(50, Date.now() - start.started)));
        const args = Math.hypot(x - start.x, y - start.y) < 8 ? ["tap", String(x), String(y)] : ["swipe", String(start.x), String(start.y), String(x), String(y), duration];
        const stillCurrent = () => contextCurrent() && this.pending === previous2 && this.gesture === start;
        try {
          if (active && (!stillCurrent() || !await this.verifyTransport(active) || !stillCurrent()))
            return 409;
          this.clearInput();
          await this.run([...selection, "shell", "input", ...args]);
        } catch {
          if (stillCurrent())
            this.clearInput();
          return (active ? contextCurrent() : current()) ? 500 : 409;
        }
        continue;
      }
      const previous = this.pending;
      let touch;
      try {
        if (owned && (!await this.verifyOwned(owned) || owned.signal.aborted))
          return 409;
        const stillCurrent = () => contextCurrent() && this.pending === previous;
        if (!stillCurrent())
          return 409;
        if (pinned && (!await this.verifyTransport(pinned) || !stillCurrent()))
          return 409;
        touch = {
          selection,
          viewer,
          width: frame.width,
          height: frame.height,
          x,
          y,
          owned: owned ?? undefined,
          pinned: pinned ?? undefined
        };
        this.pending = touch;
        await this.run([
          ...selection,
          "shell",
          "input",
          "motionevent",
          event.action.toUpperCase(),
          String(x),
          String(y)
        ]);
        if (!contextCurrent() || this.pending !== touch)
          return 409;
        if (event.action === "up")
          this.pending = null;
      } catch {
        if (!contextCurrent())
          return 409;
        if (this.pending === (touch ?? previous))
          this.clearInput();
        return 500;
      }
    }
    return 200;
  }
}
function simulatorAdb(pinned, args, signal, maxBuffer = MAX_FRAME) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    execFile2("adb", ["-t", pinned.transportID, ...args], { timeout: 5000, maxBuffer, encoding: "buffer", env: childEnvironment(), signal }, (error, output) => error ? reject(error) : resolve(output));
  });
}
async function confirmSimulator(pinned, signal) {
  const device = simulatorTransport(await adbInventory(signal), pinned.serial);
  return device?.transportID === pinned.transportID && isStandaloneSimulator(device.fields);
}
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
import { closeSync, fchmodSync, fstatSync, linkSync as linkSync2, lstatSync, mkdirSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { join as join3 } from "node:path";
var validSession = (id) => typeof id === "string" && /^ses[A-Za-z0-9_-]{1,128}(?![\s\S])/.test(id);

class Grants {
  port;
  directory;
  grant;
  constructor(port, kind = "mirror") {
    this.port = port;
    this.directory = join3(homedir2(), kind === "launch" ? ".openchamber-android-devices-launch" : ".openchamber-android-devices");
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
    const temporary = join3(this.directory, `.${randomBytes(16).toString("hex")}.tmp`);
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
      linkSync2(temporary, join3(this.directory, `${sessionID}.json`));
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
      const path = join3(this.directory, `${grant.sessionID}.json`);
      const stat = lstatSync(path);
      if (stat.isFile() && stat.dev === grant.dev && stat.ino === grant.ino)
        unlinkSync(path);
    } catch {}
    return grant.sessionID;
  }
}

// service/simulator.ts
import { spawn as spawn3 } from "node:child_process";
import { randomUUID as randomUUID5 } from "node:crypto";
import { accessSync, constants as constants3, statSync } from "node:fs";
import { homedir as homedir3 } from "node:os";
import { delimiter, isAbsolute, join as join5 } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

// service/apk.ts
import { constants } from "node:fs";
import { lstat, mkdtemp as mkdtemp2, open as open2, realpath, rm as rm2, stat } from "node:fs/promises";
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
    source = await open2(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await source.stat();
    if (!info.isFile() || info.size === 0 || info.size > MAX_APK_SIZE) {
      throw new Error("APK must be a nonempty regular file no larger than 1 GiB.");
    }
    directory = await mkdtemp2(path.join(tmpdir(), "android-devices-apk-"));
    const stagedPath = path.join(directory, "app.apk");
    destination = await open2(stagedPath, "wx", 384);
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
      await rm2(ownedDirectory, { recursive: true, force: true });
    } };
  } catch (error) {
    await destination?.close().catch(() => {});
    await source?.close().catch(() => {});
    if (directory)
      await rm2(directory, { recursive: true, force: true }).catch(() => {});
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

// service/simulator-control.ts
import { randomUUID as randomUUID3 } from "node:crypto";
var MAX_LINE_BYTES = 1024 * 1024;
var MAX_PENDING = 16;
var REQUEST_TIMEOUT_MS = 2000;

class SimulatorControlRejected extends Error {
  constructor() {
    super("Android Simulator control request failed.");
  }
}

class SimulatorControl {
  stdout;
  stdin;
  signal;
  onClosed;
  prefix = `android-devices-${randomUUID3()}`;
  sequence = 0;
  pending = new Map;
  recordObservers = new Set;
  line = Buffer.allocUnsafe(MAX_LINE_BYTES);
  length = 0;
  discard;
  closed = false;
  constructor(stdout, stdin, signal, discardPartialLine = false, onClosed = () => {}) {
    this.stdout = stdout;
    this.stdin = stdin;
    this.signal = signal;
    this.onClosed = onClosed;
    this.discard = discardPartialLine;
    stdout.on("data", this.read);
    stdout.once("end", this.close);
    stdout.once("close", this.close);
    stdout.once("error", this.close);
    stdin.once("finish", this.close);
    stdin.once("close", this.close);
    stdin.once("error", this.close);
    signal.addEventListener("abort", this.close, { once: true });
    if (signal.aborted || stdout.destroyed || stdout.readableEnded || !stdin.writable)
      this.close();
  }
  get available() {
    return !this.closed && this.stdin.writable;
  }
  observeScreenrecord(event, closed) {
    const observer = { event, closed };
    if (this.closed)
      closed();
    else
      this.recordObservers.add(observer);
    return () => {
      this.recordObservers.delete(observer);
    };
  }
  request(command, timeoutMs = REQUEST_TIMEOUT_MS) {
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
        this.stdin.write(`${JSON.stringify({ ...command, id })}
`, (error) => {
          if (error)
            this.close();
        });
      } catch {
        this.close();
      }
    });
  }
  close = () => {
    if (this.closed)
      return;
    this.closed = true;
    this.signal.removeEventListener("abort", this.close);
    this.stdout.off("data", this.read);
    this.stdout.resume();
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error("Android Simulator control closed."));
    }
    this.pending.clear();
    for (const observer of this.recordObservers)
      observer.closed();
    this.recordObservers.clear();
    this.onClosed();
  };
  read = (chunk) => {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const boundary = end < 0 ? chunk.length : end;
      if (!this.discard) {
        const bytes = boundary - start;
        if (this.length + bytes > MAX_LINE_BYTES)
          this.discard = true;
        else {
          chunk.copy(this.line, this.length, start, boundary);
          this.length += bytes;
        }
      }
      if (end < 0)
        return;
      if (!this.discard)
        this.receive(this.line.toString("utf8", 0, this.length));
      this.length = 0;
      this.discard = false;
      start = end + 1;
    }
  };
  receive(line) {
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      return;
    }
    if (!value || typeof value !== "object")
      return;
    if ("event" in value) {
      if (value.event === "screenrecord" && "path" in value && typeof value.path === "string" && "format" in value && value.format === "mp4" && "state" in value && (value.state === "stopped" || value.state === "failed")) {
        const event = { path: value.path, state: value.state };
        for (const observer of this.recordObservers)
          observer.event(event);
      }
      return;
    }
    if (!("id" in value) || typeof value.id !== "string" || !("ok" in value) || typeof value.ok !== "boolean")
      return;
    const pending = this.pending.get(value.id);
    if (!pending)
      return;
    this.pending.delete(value.id);
    clearTimeout(pending.timer);
    if (value.ok && "result" in value)
      pending.resolve(value.result);
    else if (!value.ok)
      pending.reject(new SimulatorControlRejected);
    else
      pending.reject(new Error("Android Simulator control returned an invalid reply."));
  }
}
function isScreenrecordStatus(result) {
  return !!result && typeof result === "object" && "state" in result && (result.state === "idle" || result.state === "recording");
}

// service/simulator-recording.ts
import { randomUUID as randomUUID4 } from "node:crypto";
import { closeSync as closeSync2, constants as constants2, fchmodSync as fchmodSync2, fstatSync as fstatSync2, linkSync as linkSync3, lstatSync as lstatSync2, openSync as openSync2, readSync } from "node:fs";
import { mkdir as mkdir2, mkdtemp as mkdtemp3, realpath as realpath2, rm as rm3 } from "node:fs/promises";
import { join as join4 } from "node:path";
var simulatorRecordingFailed = { message: "Could not save the Simulator recording. Check Simulator FFmpeg with libx264 and access to Downloads." };
var busy = { status: 409, message: "The Simulator is already recording or could not confirm that its recorder is idle." };
var notReady = { status: 502, ...simulatorRecordingFailed };
var TERMINAL_GRACE_MS = 250;
function stateIs(value, state) {
  return !!value && typeof value === "object" && "state" in value && value.state === state;
}
function matches(value, state, path2) {
  return stateIs(value, state) && !!value && typeof value === "object" && "path" in value && value.path === path2 && "format" in value && value.format === "mp4";
}
function publishMp4(file, destination) {
  const fd = openSync2(file, constants2.O_RDONLY | constants2.O_NOFOLLOW | constants2.O_NONBLOCK);
  try {
    const stats = fstatSync2(fd);
    const header = Buffer.alloc(16);
    if (!stats.isFile() || stats.size < header.length || readSync(fd, header, 0, header.length, 0) !== header.length || header.toString("ascii", 4, 8) !== "ftyp" || header.readUInt32BE(0) < 16 || header.readUInt32BE(0) > stats.size)
      throw new Error("Invalid Simulator MP4.");
    const entry = lstatSync2(file);
    if (!entry.isFile() || stats.ino !== entry.ino || stats.dev !== entry.dev)
      throw new Error("Invalid Simulator MP4.");
    fchmodSync2(fd, 384);
    linkSync3(file, destination);
  } finally {
    closeSync2(fd);
  }
}
function startSimulatorRecording(control, downloads, current, verifyBinding, disable) {
  let stage;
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
  let terminal;
  let wakeTerminal;
  let unsubscribe = () => {};
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const finish = () => {
    if (!settling) {
      settling = true;
      settle();
    }
    return done;
  };
  const invalidate = () => {
    invalid = discard = true;
    wakeTerminal?.();
    if (sent)
      disable();
    finish();
  };
  const live = () => !invalid && control.available;
  const verify = async () => live() && await verifyBinding() && live();
  const waitForTerminal = () => {
    if (terminal || discard || !live())
      return;
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        wakeTerminal = undefined;
        resolve();
      };
      const timer = setTimeout(wake, TERMINAL_GRACE_MS);
      wakeTerminal = wake;
    });
  };
  const ready = (async () => {
    try {
      if (!current() || !live())
        return notReady;
      await mkdir2(downloads, { recursive: true });
      const root = await realpath2(downloads);
      stage = await mkdtemp3(join4(root, ".android-simulator-recording-"));
      file = join4(stage, "capture.mp4");
      destination = join4(root, `android-recording-${randomUUID4()}.mp4`);
      if (!current() || !await verify() || !current())
        return notReady;
      const status = await control.request({ cmd: "screenrecord", op: "status" });
      if (!stateIs(status, "idle"))
        return busy;
      if (!current() || !live())
        return notReady;
      unsubscribe = control.observeScreenrecord((event) => {
        if (!sent || terminal || event.path !== file)
          return;
        terminal = event.state;
        wakeTerminal?.();
        if (accepted)
          finish();
      }, invalidate);
      if (!live())
        return notReady;
      sent = true;
      const started = await control.request({ cmd: "screenrecord", op: "start", path: file, format: "mp4", fps: 15, maxSeconds: 600 }, 4000);
      if (matches(started, "recording", file))
        return { status: 200 };
    } catch {}
    if (sent)
      disable();
    return notReady;
  })();
  async function settle() {
    let result = simulatorRecordingFailed;
    try {
      const started = await ready;
      if (started.status === 200 && await verify()) {
        if (!terminal) {
          const status = await control.request({ cmd: "screenrecord", op: "status" });
          idle = stateIs(status, "idle");
          if (!terminal && matches(status, "recording", file) && live()) {
            attemptedStop = true;
            try {
              const response = await control.request({ cmd: "screenrecord", op: "stop" }, 8000);
              stopSettled = matches(response, "stopped", file);
              if (stopSettled)
                terminal ??= "stopped";
            } catch (error) {
              stopSettled = error instanceof SimulatorControlRejected;
              if (stopSettled)
                await waitForTerminal();
            }
          } else if (idle) {
            await waitForTerminal();
          }
        }
        if (terminal === "stopped" && accepted && !discard && await verify() && !discard && live()) {
          publishMp4(file, destination);
          result = { path: destination };
        }
      }
    } catch {} finally {
      if (sent && (!terminal && !idle || attemptedStop && !stopSettled))
        disable();
      unsubscribe();
      if (stage)
        await rm3(stage, { recursive: true, force: true }).catch(() => {});
      resolveDone(result);
    }
  }
  return {
    ready,
    done,
    finish,
    invalidate,
    acknowledge: () => {
      accepted = true;
      if (terminal)
        finish();
    },
    cancel: () => {
      discard = true;
      wakeTerminal?.();
      return finish();
    }
  };
}

// service/simulator.ts
function androidSimulator() {
  for (const directory of [...(process.env.PATH ?? "").split(delimiter), join5(homedir3(), ".local", "bin")]) {
    if (!isAbsolute(directory))
      continue;
    const executable = join5(directory, "android-simulator");
    try {
      if (!statSync(executable).isFile())
        continue;
      accessSync(executable, constants3.X_OK);
      return executable;
    } catch {}
  }
}
var missingSimulator = "android-simulator CLI not found. Install android-simulator and add it to PATH.";
function readStartup(child, signal, formFactor, onDevice, onFailure) {
  return new Promise((resolve, reject) => {
    const stdout = child.stdout;
    let pending = "";
    let serial = null;
    let packageName = null;
    const cancel = () => finish("Simulator launch was cancelled.");
    const finish = (message) => {
      signal.removeEventListener("abort", cancel);
      stdout.off("data", data);
      if (!message && serial && (formFactor || packageName)) {
        stdout.pause();
        resolve({ serial, packageName, partialLine: pending.length !== 0 });
      } else {
        stdout.resume();
        const failure = message ?? "Android Simulator did not report a valid simulator device and installation.";
        if (!signal.aborted)
          onFailure(failure);
        reject(new Error(failure));
      }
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
          if (formFactor && (!("formFactor" in event) || event.formFactor !== formFactor)) {
            return finish("Android Simulator reported a different device form factor.");
          }
          if (!serial) {
            serial = event.serial;
            try {
              onDevice(serial);
            } catch (error) {
              return finish(error instanceof Error ? error.message : "Invalid simulator device.");
            }
          }
        } else if (formFactor) {
          continue;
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
      if (serial && (formFactor || packageName))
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
  get available() {
    return !!androidSimulator();
  }
  get formFactor() {
    return this.job?.launch.kind === "blank" ? this.job.launch.formFactor : undefined;
  }
  get blankTransportID() {
    return this.job?.launch.kind === "blank" ? this.job.pinned?.transportID : undefined;
  }
  ownerFor(active, sessionID) {
    const job = this.job;
    const pinned = job?.pinned;
    if (!job || !pinned || !this.isRunning(job, pinned) || active.serial !== pinned.serial || active.transportID !== pinned.transportID)
      return;
    return job.launch.kind === "apk" ? job.launch.sessionID : sessionID ?? undefined;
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
    return this.reserve({ kind: "apk", sessionID, directory, apkPath, allowed });
  }
  startBlank(formFactor, sessionID = null) {
    const executable = androidSimulator();
    if (!executable)
      return { status: 503, message: missingSimulator };
    return this.reserve({ kind: "blank", formFactor, executable, sessionID });
  }
  reserve(launch) {
    const revision = this.controller.mirrorRevision();
    if (this.job || revision === null)
      return { status: 409, message: "Stop mirroring or power off the owned simulator before launching." };
    const job = { runID: randomUUID5(), launch, cancel: new AbortController };
    this.job = job;
    this.update("starting", null, "Starting the simulator…");
    this.start(job, revision);
    return { status: 202 };
  }
  async start(job, revision) {
    const signal = job.cancel.signal;
    const launch = job.launch;
    const timeout = setTimeout(() => {
      this.cleanup(job, "The simulator did not produce a first frame in time.");
    }, 240000);
    const checkMirror = () => {
      signal.throwIfAborted();
      if (job.childFailed)
        throw new Error("Android Simulator exited unexpectedly.");
      if (launch.kind === "apk" && !launch.allowed()) {
        throw new Error("The chat directory or APK authorization changed during simulator startup.");
      }
      if (this.controller.mirrorRevision() !== revision)
        throw new Error("Mirroring changed during simulator startup.");
    };
    try {
      const staged = launch.kind === "apk" ? await (job.staging = stageApk(launch.directory, launch.apkPath, signal)) : undefined;
      checkMirror();
      const executable = launch.kind === "blank" ? launch.executable : androidSimulator();
      if (!executable)
        throw new Error(missingSimulator);
      let previous;
      try {
        previous = await adbInventory(signal);
      } catch {
        throw new Error("Could not list ADB devices before launch.");
      }
      checkMirror();
      job.previous = previous;
      const child = spawn3(executable, [
        ...staged ? [staged.path] : [],
        "--headless",
        "--adb",
        "--control",
        "stdio",
        "--network",
        "offline",
        ...launch.kind === "blank" ? ["--form-factor", launch.formFactor] : []
      ], {
        cwd: launch.kind === "apk" ? launch.directory : homedir3(),
        env: childEnvironment(),
        stdio: ["pipe", "pipe", "pipe"],
        detached: true
      });
      job.child = child;
      child.stdin?.on("error", () => {});
      let startup = true;
      let line = "";
      let hint;
      const javaHint = "Android Simulator requires Java 21 or newer. Install a JDK and set JAVA_HOME to its directory, then try again.";
      const prefixes = [
        ["compose-preview android-simulator: the simulator needs Java 21+", javaHint],
        ["ERROR: JAVA_HOME is set to an invalid directory: ", javaHint],
        ["ERROR: JAVA_HOME is not set and no 'java' command could be found in your PATH.", javaHint],
        ["compose-preview android-simulator: needs an Android SDK platform's android.jar", "Android Simulator requires an Android SDK platform with android.jar. Install an Android SDK platform and try again."]
      ];
      child.stderr.on("data", (chunk) => {
        if (!startup || hint)
          return;
        for (const character of chunk.toString("utf8")) {
          if (character === `
`) {
            line = "";
            continue;
          }
          if (line === "\x00")
            continue;
          line += character;
          const match = prefixes.find(([prefix]) => line === prefix);
          if (match) {
            hint = match[1];
            line = "";
            return;
          }
          if (!prefixes.some(([prefix]) => prefix.startsWith(line)))
            line = "\x00";
        }
      });
      child.stderr.on("error", () => {});
      let closeResolve;
      const closed = new Promise((resolve) => {
        closeResolve = resolve;
      });
      child.once("close", closeResolve);
      const exited = () => {
        if (job.childFailed || this.job !== job)
          return;
        job.childFailed = true;
        job.native?.invalidate();
        if (job.cleanup)
          return;
        const duringStartup = startup;
        const diagnostic = async () => {
          await Promise.race([closed, pause(200)]);
          if (job.startupError)
            return job.startupError;
          if (duringStartup && child.exitCode === 1 && hint)
            return hint;
          const detail2 = child.signalCode ? ` (signal ${child.signalCode})` : child.exitCode !== null ? ` (exit code ${child.exitCode})` : "";
          return `Android Simulator exited unexpectedly${detail2}.`;
        };
        this.cleanup(job, diagnostic());
      };
      child.on("error", exited);
      child.on("exit", exited);
      child.stdout.on("error", exited);
      child.stdout.on("end", exited);
      child.stdout.on("close", exited);
      const { serial, packageName, partialLine } = await readStartup(child, signal, launch.kind === "blank" ? launch.formFactor : undefined, (deviceSerial) => {
        if (job.childFailed)
          return;
        checkMirror();
        if (previous.some((record) => record.serial === deviceSerial)) {
          throw new Error("The reported simulator serial was already present in ADB.");
        }
        job.serial = deviceSerial;
        if (launch.kind === "apk")
          this.update("starting", deviceSerial, "Waiting for Android Simulator to install the APK…");
      }, (message) => {
        job.startupError = message;
      });
      job.control = new SimulatorControl(child.stdout, child.stdin, signal, partialLine, () => this.disableNative(job));
      child.stdout.resume();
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
      if (launch.kind === "apk") {
        if (!packageName)
          throw new Error("Android Simulator did not report a valid installed package.");
        await this.startLauncher(pinned, packageName, checkMirror);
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
        if (!this.controller.attachOwned(pinned, revision, frame.display, frame.data, (active) => {
          if (launch.sessionID && this.job === job && !job.cleanup && !signal.aborted && active.serial === pinned.serial && active.transportID === pinned.transportID) {
            this.onFirstFrame(launch.sessionID, active);
          }
        }))
          throw new Error("Mirroring changed during simulator startup.");
        this.update("running", serial);
        startup = false;
        line = "";
        hint = undefined;
        this.probeControls(job, pinned);
        break;
      }
    } catch (error) {
      if (!signal.aborted)
        await this.cleanup(job, error instanceof Error ? error.message : "Could not start the simulator.");
    } finally {
      clearTimeout(timeout);
    }
  }
  async startLauncher(pinned, packageName, checkMirror) {
    const { signal } = pinned;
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
  }
  isRunning(job, pinned) {
    return this.job === job && !job.cleanup && !pinned.signal.aborted && !job.childFailed && job.pinned === pinned && this.state.status === "running" && this.state.serial === pinned.serial;
  }
  disableNative(job) {
    job.nativeDisabled = true;
    if (this.job !== job || !this.state.nativeRecording)
      return;
    delete this.state.nativeRecording;
    this.emit();
  }
  bindingLost(serial) {
    const job = this.job;
    if (job && serial && job.pinned?.serial === serial) {
      job.native?.invalidate();
      this.disableNative(job);
    }
  }
  canRecordNatively(active) {
    const job = this.job;
    const pinned = job?.pinned;
    return !!active && !!job && !!pinned && !!job.control?.available && this.state.nativeRecording === true && active.serial === pinned.serial && active.transportID === pinned.transportID && this.isRunning(job, pinned);
  }
  beginNativeRecording(active, current) {
    const job = this.job;
    const pinned = job?.pinned;
    const control = job?.control;
    if (!job || !pinned || !control || job.native || !current() || !this.canRecordNatively(active))
      return;
    const sameRun = () => this.job === job && !job.childFailed && !pinned.signal.aborted && job.pinned === pinned;
    const verify = async () => sameRun() && await confirmSimulator(pinned, AbortSignal.any([pinned.signal, AbortSignal.timeout(1500)])) && sameRun();
    const native = job.native = startSimulatorRecording(control, join5(homedir3(), "Downloads"), () => current() && this.isRunning(job, pinned), verify, () => this.disableNative(job));
    native.done.then(() => {
      if (job.native === native)
        job.native = undefined;
    });
    return native;
  }
  async showTapsValue(pinned) {
    const value = (await simulatorAdb(pinned, ["shell", "settings", "get", "system", "show_touches"], pinned.signal, 1024)).toString("utf8").trim();
    if (value === "1")
      return true;
    if (value === "0" || value === "null")
      return false;
    throw new Error("Android Simulator did not return a valid Show taps setting.");
  }
  async probeControls(job, pinned) {
    try {
      const status = await job.control?.request({ cmd: "screenrecord", op: "status" });
      if (!isScreenrecordStatus(status) || !this.isRunning(job, pinned))
        return;
      job.supportsScreenrecord = true;
      if (!await confirmSimulator(pinned, pinned.signal) || !this.isRunning(job, pinned))
        return;
      if (job.control?.available && !job.nativeDisabled) {
        this.state = { ...this.state, nativeRecording: true };
        this.emit();
      }
      const enabled = await this.showTapsValue(pinned);
      if (!await confirmSimulator(pinned, pinned.signal) || !this.isRunning(job, pinned))
        return;
      this.state = { ...this.state, showTaps: enabled };
      this.emit();
    } catch {}
  }
  async setShowTaps(serial, enabled, context, permitted) {
    const unavailable = { status: 409, message: "Show taps is unavailable, or the mirror frame, device or viewer changed." };
    const job = this.job;
    const pinned = job?.pinned;
    if (!job || !pinned || serial !== pinned.serial || !job.supportsScreenrecord || this.state.showTaps === undefined) {
      return unavailable;
    }
    const dockCurrent = this.controller.ownedDockFrame(pinned, context);
    const current = () => permitted() && this.isRunning(job, pinned) && dockCurrent?.();
    const verify = async () => current() && await confirmSimulator(pinned, pinned.signal) && current();
    try {
      if (!await verify() || !current())
        return unavailable;
      await simulatorAdb(pinned, ["shell", "settings", "put", "system", "show_touches", enabled ? "1" : "0"], pinned.signal, 1024);
      if (!await verify() || !current())
        return unavailable;
      const confirmed = await this.showTapsValue(pinned);
      if (!await verify() || !current())
        return unavailable;
      this.state = { ...this.state, showTaps: confirmed };
      this.emit();
      if (confirmed === enabled)
        return { status: 200 };
    } catch {
      if (!current())
        return unavailable;
    }
    return { status: 502, message: "Could not confirm the simulator Show taps setting." };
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
      if (job.pinned)
        this.controller.detachOwned(job.pinned);
      this.update("stopping", job.serial ?? null);
      const native = job.native;
      const drained = !native || await waitForRecorder(native, 12000);
      if (!drained)
        native?.invalidate();
      const message = error instanceof Promise ? await error : error;
      job.cancel.abort();
      if (native && !drained)
        await waitForRecorder(native, 500);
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
      this.update(closed && !message ? "idle" : "error", closed ? null : job.serial ?? null, closed ? message : "Could not confirm the simulator process stopped.");
    });
    return job.cleanup;
  }
}
async function waitForRecorder(native, deadline) {
  const timer = new AbortController;
  try {
    return await Promise.race([
      native.done.then(() => true),
      pause(deadline, false, { signal: timer.signal })
    ]);
  } finally {
    timer.abort();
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
import { execFile as execFile4, spawn as spawn4 } from "node:child_process";
import { randomUUID as randomUUID6 } from "node:crypto";
import { homedir as homedir5 } from "node:os";
import { join as join8 } from "node:path";
import { setTimeout as pause2 } from "node:timers/promises";

// service/avd-console.ts
import { constants as constants4 } from "node:fs";
import { open as open3 } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir as homedir4 } from "node:os";
import { join as join6 } from "node:path";
var MAX_RESPONSE_BYTES = 4096;
var MAX_TOKEN_BYTES = 256;
var unavailable = () => new Error("Could not verify the local emulator console.");
function supportsExternalAvdStop() {
  return (process.platform === "darwin" || process.platform === "linux") && ["ADB_SERVER_SOCKET", "ANDROID_ADB_SERVER_ADDRESS", "ANDROID_ADB_SERVER_PORT", "ADB_SERVER_PORT", "ADB_SERVER_HOST"].every((key) => process.env[key] === undefined);
}
function consolePort(serial) {
  if (typeof serial !== "string" || !/^emulator-[0-9]{4}(?![\s\S])/.test(serial))
    return null;
  const port = Number(serial.slice("emulator-".length));
  return port >= 5554 && port <= 5584 && port % 2 === 0 ? port : null;
}
async function authToken() {
  const file = await open3(join6(homedir4(), ".emulator_console_auth_token"), constants4.O_RDONLY | constants4.O_NOFOLLOW | constants4.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile())
      throw unavailable();
    const bytes = Buffer.alloc(MAX_TOKEN_BYTES + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
      if (!bytesRead)
        break;
      size += bytesRead;
    }
    const token = bytes.subarray(0, size).toString("utf8");
    if (size > MAX_TOKEN_BYTES || !/^[!-~]+(?:\r?\n)?(?![\s\S])/.test(token))
      throw unavailable();
    return token.replace(/\r?\n$/, "");
  } finally {
    await file.close();
  }
}
var banner = (lines) => lines.length === 5 && lines[0] === "Android Console: Authentication required" && lines[1] === "Android Console: type 'auth <auth_token>' to authenticate" && lines[2] === "Android Console: you can find your <auth_token> in " && /^'[^'\r\n]+'$/.test(lines[3]) && lines[4] === "OK";
var helpLine = "Android Console: type 'help' for a list of commands";
var authenticated = (lines) => lines.length === 2 && lines[0] === helpLine && lines[1] === "OK";

class AvdConsole {
  socket;
  waiter;
  incoming = Buffer.alloc(0);
  received = 0;
  closed = false;
  constructor(socket) {
    this.socket = socket;
    socket.on("data", (data) => this.receive(data));
    socket.on("error", () => this.close());
    socket.on("end", () => this.close());
    socket.on("close", () => this.close());
  }
  get isOpen() {
    return !this.closed && !this.socket.destroyed && !this.socket.readableEnded && this.socket.writable;
  }
  close() {
    if (this.closed)
      return;
    this.closed = true;
    this.waiter?.fail();
    this.socket.destroy();
  }
  receive(data) {
    const waiter = this.waiter;
    this.received += data.length;
    if (!waiter || this.received > MAX_RESPONSE_BYTES)
      return this.close();
    this.incoming = Buffer.concat([this.incoming, data]);
    let newline;
    while ((newline = this.incoming.indexOf(10)) !== -1) {
      const line = this.incoming.subarray(0, newline).toString("utf8").replace(/\r$/, "");
      this.incoming = this.incoming.subarray(newline + 1);
      waiter.lines.push(line);
      if (/^KO(?:$|:)/.test(line))
        return this.close();
      if (/^OK(?:$|:)/.test(line)) {
        if (!waiter.accepts(waiter.lines) || !waiter.terminal && this.incoming.length)
          return this.close();
        waiter.finish();
        return;
      }
    }
  }
  expectReply(accepts, signal, write, terminal = false) {
    return new Promise((resolve, reject) => {
      if (signal.aborted || !this.isOpen || this.waiter)
        return reject(unavailable());
      const settle = (settled) => {
        this.waiter = undefined;
        signal.removeEventListener("abort", cancel);
        settled();
      };
      const cancel = () => this.close();
      this.waiter = {
        lines: [],
        accepts,
        terminal,
        finish: () => settle(resolve),
        fail: () => settle(() => reject(unavailable()))
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        write?.();
      } catch {
        this.close();
      }
    });
  }
  static async prepare(port, name, signal, verify, allowed) {
    let peer;
    try {
      const token = await authToken();
      await verify();
      if (signal.aborted || !allowed())
        throw unavailable();
      peer = new AvdConsole(createConnection({ host: "127.0.0.1", port, family: 4 }));
      const console2 = peer;
      await console2.expectReply(banner, signal);
      await console2.expectReply((lines) => lines.length === 2 && lines[0] === name && lines[1] === "OK", signal, () => console2.socket.write(`avd name
`));
      await console2.expectReply(authenticated, signal, () => {
        if (!allowed())
          throw unavailable();
        console2.socket.write(`auth ${token}
`);
      });
      if (!console2.isOpen || signal.aborted || !allowed())
        throw unavailable();
      return console2;
    } catch {
      peer?.close();
      throw unavailable();
    }
  }
  async kill(signal, allowed) {
    let dispatched = false;
    try {
      await this.expectReply((lines) => lines.length === 1 && lines[0] === "OK: killing emulator, bye bye", signal, () => {
        if (signal.aborted || !this.isOpen || !allowed())
          throw unavailable();
        dispatched = true;
        this.socket.write(`kill
`);
      }, true);
    } catch {
      if (dispatched)
        throw new Error("The emulator stop outcome is unknown. Check its status before trying again.");
      throw unavailable();
    }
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
    const matches2 = [];
    for (const candidate of candidates) {
      const name = singleLine(await adb(["-t", candidate.transportID, "shell", "getprop", "ro.boot.qemu.avd_name"], signal));
      if (name === avd)
        matches2.push({ avd, serial: candidate.serial, transportID: candidate.transportID });
    }
    if (matches2.length !== 1)
      throw new Error;
    return matches2[0];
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

// service/avd-start-report.ts
import { lstatSync as lstatSync3, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir as tmpdir2 } from "node:os";
import { isAbsolute as isAbsolute2, join as join7 } from "node:path";
var REPORT_SECONDS = 5;
var REPORT_DEADLINE_MS = 90000;
var MAX_SOCKET_BYTES = 100;
async function prepareAvdStartReport(signal) {
  if (signal.aborted)
    return;
  let directory;
  try {
    directory = mkdtempSync(join7(tmpdir2(), "oc-a-"));
  } catch {
    return;
  }
  const path2 = join7(directory, "r");
  const server = createServer();
  let client;
  let serial;
  let closed = false;
  let listened;
  const listening = new Promise((resolve) => {
    listened = resolve;
  });
  let settle;
  const settled = new Promise((resolve) => {
    settle = resolve;
  });
  const close = () => {
    if (closed)
      return;
    closed = true;
    signal.removeEventListener("abort", close);
    clearTimeout(timer);
    client?.destroy();
    server.close();
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {}
    listened(false);
    settle();
  };
  const timer = setTimeout(close, REPORT_DEADLINE_MS);
  timer.unref();
  signal.addEventListener("abort", close, { once: true });
  server.on("error", close);
  server.on("connection", (socket) => {
    if (closed || client) {
      socket.destroy();
      return;
    }
    client = socket;
    let text = "";
    socket.on("error", close);
    socket.on("close", close);
    socket.on("data", (chunk) => {
      if (text.length + chunk.length > 4) {
        close();
        return;
      }
      text += chunk.toString("latin1");
    });
    socket.once("end", () => {
      const port = /^[0-9]{4}(?![\s\S])/.test(text) ? Number(text) : 0;
      if (port >= 5554 && port <= 5682 && port % 2 === 0)
        serial = `emulator-${port}`;
      close();
    });
  });
  try {
    const mode = lstatSync3(directory).mode & 511;
    if (mode !== 448 || !isAbsolute2(path2) || path2.includes(",") || Buffer.byteLength(path2) > MAX_SOCKET_BYTES) {
      close();
      return;
    }
    server.listen(path2, () => {
      if (closed)
        server.close();
      else
        listened(true);
    });
    if (!await listening || closed)
      return;
  } catch {
    close();
    return;
  }
  return {
    argument: `unix:${path2},max=${REPORT_SECONDS}`,
    get serial() {
      return serial;
    },
    get available() {
      return !closed && server.listening && !client;
    },
    settled,
    close
  };
}

// service/avds.ts
var CONFIRMATION_MS = 15000;
var PREPARE_MS = 5000;
var REPORT_GRACE_MS = 400;
var externalChanged = () => new Error("The external virtual device or confirmation changed. Refresh its status.");
async function connectedAvds(names, signal) {
  const result = new Map;
  try {
    const records = await adbInventory(signal);
    const externalStop = supportsExternalAvdStop();
    const candidates = records.filter((record) => /^emulator-[0-9]+$/.test(record.serial) && record.fields.filter((field) => field.startsWith("transport_id:")).length === 1 && simulatorTransport(records, record.serial) === record && !isStandaloneSimulator(record.fields));
    const found = await Promise.all(candidates.map(async ({ serial, transportID, fields }) => {
      if (!transportID)
        return null;
      try {
        const output = await new Promise((resolve, reject) => {
          execFile4("adb", ["-t", transportID, "shell", "getprop", "ro.boot.qemu.avd_name"], { env: childEnvironment(), timeout: 5000, maxBuffer: 4096, signal }, (error, stdout) => error ? reject(error) : resolve(stdout));
        });
        const match = output.match(/^([^\r\n]+)(?:\r?\n)?(?![\s\S])/);
        if (!match || !names.has(match[1]))
          return null;
        const externalStopTransportID = externalStop && consolePort(serial) && validAvdName(match[1]) && transportID && records.filter((other) => other.fields.includes(`transport_id:${transportID}`)).length === 1 && !fields.some((field) => field.startsWith("usb:") || field === "model:Compose_Preview_Simulator" || field === "device:simulator") ? transportID : undefined;
        return { name: match[1], serial, transportID, externalStopTransportID };
      } catch {
        return null;
      }
    }));
    for (const item of found) {
      if (item)
        result.set(item.name, [...result.get(item.name) ?? [], item]);
    }
  } catch {}
  return result;
}

class Avds {
  emit;
  owned = new Map;
  starting = new Set;
  closed = false;
  reportAbort = new AbortController;
  message;
  external;
  constructor(emit) {
    this.emit = emit;
  }
  changed() {
    try {
      this.emit();
    } catch {}
  }
  async discover(signal) {
    const env = childEnvironment();
    const candidates = [...new Set([
      "emulator",
      ...[env.ANDROID_HOME, env.ANDROID_SDK_ROOT, join8(homedir5(), "Library", "Android", "sdk")].filter((root) => !!root).map((root) => join8(root, "emulator", "emulator"))
    ])];
    for (const executable of candidates) {
      try {
        const output = await new Promise((resolve, reject) => {
          execFile4(executable, ["-list-avds"], { env, timeout: 5000, maxBuffer: 1024 * 1024, signal }, (error, stdout) => {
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
  async list(signal) {
    let names = [];
    let message = this.message;
    try {
      names = (await this.discover(signal)).names;
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not list Android virtual devices.";
    }
    const all = new Set([...names, ...this.owned.keys()]);
    const connected = await connectedAvds(all, signal);
    return { devices: [...all].map((name) => {
      const run = this.owned.get(name);
      const devices = connected.get(name);
      const device = devices?.length === 1 ? devices[0] : undefined;
      const externalStopTransportID = !run && !this.closed && !this.starting.has(name) && device?.externalStopTransportID;
      return {
        name,
        runID: run?.runID ?? null,
        status: run?.status ?? "idle",
        serial: device?.serial ?? null,
        transportID: device?.transportID ?? null,
        ...externalStopTransportID ? { externalStopTransportID } : {}
      };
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
    const devices = (await connectedAvds(new Set([run.name]))).get(run.name);
    if (!this.isRunning(runID, run.name) || devices?.length !== 1)
      return null;
    const { serial, transportID } = devices[0];
    return { name: run.name, serial, transportID };
  }
  async waitForLaunchReport(runID, name) {
    const run = this.owned.get(name);
    if (!this.isRunning(runID, name) || !run?.grant || !run.report)
      return;
    const timer = new AbortController;
    try {
      await Promise.race([run.report.settled, pause2(REPORT_GRACE_MS, undefined, { signal: timer.signal })]);
    } finally {
      timer.abort();
    }
  }
  takeLaunchChat(runID, device) {
    if (!this.isRunning(runID, device.name))
      return;
    const run = this.owned.get(device.name);
    const grant = run.grant;
    if (!grant)
      return;
    delete run.grant;
    if (run.report?.serial !== device.serial || grant.baseline.some((record) => record.serial === device.serial || record.transportID === device.transportID || record.fields.includes(`transport_id:${device.transportID}`)))
      return;
    return grant.sessionID;
  }
  closeLaunchReport(run) {
    run.report?.close();
    delete run.report;
    delete run.grant;
  }
  externalAllowed(slot) {
    const name = slot.target.avd;
    return this.external === slot && !this.closed && !slot.abort.signal.aborted && performance.now() < slot.deadline && supportsExternalAvdStop() && !this.owned.has(name) && !this.starting.has(name);
  }
  releaseExternal(slot) {
    if (this.external === slot)
      this.external = undefined;
    clearTimeout(slot.timer);
    slot.abort.abort();
    slot.console?.close();
  }
  scheduleExpiry(slot, ms) {
    clearTimeout(slot.timer);
    slot.deadline = performance.now() + ms;
    slot.timer = setTimeout(() => this.releaseExternal(slot), ms);
    slot.timer.unref();
  }
  async verifyExternal(target, signal) {
    const current = await resolveInstallTarget(target.avd, signal);
    if (current.avd !== target.avd || current.serial !== target.serial || current.transportID !== target.transportID) {
      throw externalChanged();
    }
  }
  async prepareExternalStop(target, signal, allowed) {
    const port = consolePort(target.serial);
    if (!port || !validAvdName(target.avd) || !/^[1-9][0-9]{0,18}(?![\s\S])/.test(target.transportID) || !supportsExternalAvdStop() || !allowed() || signal.aborted)
      throw externalChanged();
    if (this.external?.confirmationID && !this.external.console?.isOpen)
      this.releaseExternal(this.external);
    if (this.external)
      throw new Error("An external virtual device stop is already pending.");
    const slot = { target, abort: new AbortController, deadline: 0 };
    this.external = slot;
    this.scheduleExpiry(slot, PREPARE_MS);
    const operationSignal = AbortSignal.any([signal, slot.abort.signal]);
    const permitted = () => !operationSignal.aborted && allowed() && this.externalAllowed(slot);
    try {
      if (!permitted())
        throw externalChanged();
      slot.console = await AvdConsole.prepare(port, target.avd, operationSignal, () => this.verifyExternal(target, operationSignal), permitted);
      if (!permitted() || !slot.console.isOpen)
        throw externalChanged();
      const confirmationID = slot.confirmationID = randomUUID6();
      this.scheduleExpiry(slot, CONFIRMATION_MS);
      return { confirmationID, expiresInMs: CONFIRMATION_MS };
    } catch (error) {
      this.releaseExternal(slot);
      throw error;
    }
  }
  async stopExternal(confirmationID, signal, allowed) {
    const slot = this.external;
    if (!slot || slot.confirmationID !== confirmationID || !slot.console)
      throw externalChanged();
    slot.confirmationID = undefined;
    const operationSignal = AbortSignal.any([signal, slot.abort.signal]);
    const permitted = () => !operationSignal.aborted && allowed() && this.externalAllowed(slot);
    try {
      if (!permitted() || !slot.console.isOpen)
        throw externalChanged();
      await this.verifyExternal(slot.target, operationSignal);
      await slot.console.kill(operationSignal, permitted);
      this.changed();
      return slot.target;
    } finally {
      this.releaseExternal(slot);
    }
  }
  async start(name, sessionID = null) {
    if (this.closed)
      throw new Error("Android Devices is shutting down.");
    if (this.starting.has(name) || this.owned.has(name))
      throw new Error("This virtual device is already running or starting in Android Devices.");
    this.starting.add(name);
    let report;
    let retained = false;
    try {
      const { executable, names } = await this.discover();
      if (this.closed)
        throw new Error("Android Devices is shutting down.");
      if (!names.includes(name))
        throw new Error("Virtual device not found. Refresh the list.");
      let grant;
      if (sessionID && supportsExternalAvdStop()) {
        report = await prepareAvdStartReport(this.reportAbort.signal);
        if (report) {
          try {
            const signal = AbortSignal.any([this.reportAbort.signal, AbortSignal.timeout(600)]);
            grant = { sessionID, baseline: await adbInventory(signal) };
          } catch {
            report.close();
          }
        }
      }
      if (this.closed)
        throw new Error("Android Devices is shutting down.");
      const listener = grant && report?.available ? report : undefined;
      const child = spawn4(executable, ["-avd", name, "-no-window", ...listener ? ["-report-console", listener.argument] : []], { env: childEnvironment(), stdio: "ignore" });
      const run = { name, runID: randomUUID6(), child, status: "running", grant: listener ? grant : undefined, report: listener };
      retained = !!listener;
      this.owned.set(name, run);
      child.once("exit", (code, signal) => {
        this.closeLaunchReport(run);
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
        this.closeLaunchReport(run);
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
      if (!retained)
        report?.close();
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
    this.closeLaunchReport(run);
    this.changed();
  }
  async shutdown() {
    this.closed = true;
    this.reportAbort.abort();
    if (this.external)
      this.releaseExternal(this.external);
    const runs = [...this.owned.values()];
    for (const run of runs)
      this.closeLaunchReport(run);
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
  if (transportChanged)
    simulator.bindingLost(controller.state.selectedSerial);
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
function dockFrame(req) {
  const viewer = req.headers["x-surface-viewer"];
  const sequence = req.headers["x-surface-frame-seq"];
  if (typeof viewer !== "string" || !/^[^\s,]+$/.test(viewer) || typeof sequence !== "string" || !/^[1-9]\d*$/.test(sequence))
    return null;
  const seq = Number(sequence);
  return Number.isSafeInteger(seq) ? { viewer, seq } : null;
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
    if (typeof directory !== "string" || !isAbsolute3(directory))
      return null;
    const root = realpathSync(directory);
    return statSync2(root).isDirectory() ? root : null;
  } catch {
    return null;
  }
}
var simulatorState = () => ({
  runID: simulator.runID,
  available: simulator.available,
  formFactor: simulator.formFactor,
  transportID: simulator.blankTransportID,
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
    return send(res, 401, url.pathname === "/agent-access" || url.pathname.startsWith("/avds") || url.pathname === "/mirror/freeze" || url.pathname === "/mirror/recording" || url.pathname === "/mirror/gesture-mode" || url.pathname === "/mirror/show-taps" ? { message: "Unauthorized." } : { error: "unauthorized" });
  }
  if (key === "GET /avds")
    return send(res, 200, await avds.list());
  if (key === "POST /avds/prepare-stop" || key === "POST /avds/stop-external") {
    const value = await json(req);
    const prepare = key === "POST /avds/prepare-stop";
    const { name, serial: serial2, transportID, confirmationID } = value ?? {};
    const valid2 = prepare ? value && Object.keys(value).length === 3 && validAvdName(name) && typeof serial2 === "string" && consolePort(serial2) !== null && typeof transportID === "string" && /^[1-9][0-9]{0,18}(?![\s\S])/.test(transportID) : value && Object.keys(value).length === 1 && typeof confirmationID === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/.test(confirmationID);
    if (!valid2)
      return send(res, 400, { message: "Invalid external virtual device stop request." });
    if (shuttingDown)
      return send(res, 503, { message: "Android Devices is shutting down." });
    const cancel = new AbortController;
    const onClose = () => cancel.abort();
    res.once("close", onClose);
    const signal = AbortSignal.any([cancel.signal, shutdownSignal.signal]);
    const allowed = () => !signal.aborted && !shuttingDown && !aborted(req, res);
    try {
      if (prepare) {
        const confirmation = await avds.prepareExternalStop({ avd: name, serial: serial2, transportID }, signal, allowed);
        if (allowed())
          send(res, 200, confirmation);
      } else {
        const target = await avds.stopExternal(confirmationID, signal, allowed);
        controller.stopSelectedTransport(target.serial, target.transportID);
        if (allowed())
          send(res, 200, { ok: true });
      }
    } catch (error) {
      if (allowed())
        send(res, 409, { message: error instanceof Error ? error.message : "Could not stop the external virtual device." });
    } finally {
      res.off("close", onClose);
    }
    return;
  }
  if (key === "POST /avds/start" || key === "POST /avds/stop") {
    const value = await json(req);
    const field = key === "POST /avds/start" ? "name" : "runID";
    const sessionID = value?.sessionID;
    if (!value || typeof value[field] !== "string" || !value[field] || Object.keys(value).some((property) => property !== field && !(field === "name" && property === "sessionID")) || sessionID != null && !validSession(sessionID)) {
      return send(res, 400, { message: "Invalid virtual device request." });
    }
    if (shuttingDown)
      return send(res, 503, { message: "Android Devices is shutting down." });
    try {
      if (field === "name") {
        const runID = await avds.start(value.name, sessionID ?? null);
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
    if (!value || Object.keys(value).length !== 1 || typeof value.runID !== "string" || !value.runID) {
      return send(res, 400, { message: "Invalid virtual device mirroring request." });
    }
    const { runID } = value;
    const revision = controller.mirrorRevision();
    const unavailable2 = () => send(res, 409, { message: "The virtual device or mirroring is no longer available." });
    if (shuttingDown || revision === null || mirrorRequests || simulator.state.status === "starting")
      return unavailable2();
    const device = await avds.ready(runID);
    if (aborted(req, res))
      return;
    if (!device)
      return unavailable2();
    const { transportID } = device;
    const waitingBlocked = () => shuttingDown || aborted(req, res) || !avds.isRunning(runID, device.name) || controller.mirrorRevision() !== revision || mirrorRequests > 0 || simulator.state.status === "starting" || controller.owns(device.serial) || simulator.blocksSelection(device.serial);
    let ready;
    try {
      ready = await awaitAvdDisplay(device, waitingBlocked);
    } catch (error) {
      if (aborted(req, res))
        return;
      if (waitingBlocked())
        return unavailable2();
      return send(res, 503, { message: error instanceof Error ? error.message : "Virtual device screen is not ready." });
    }
    if (!ready || waitingBlocked())
      return unavailable2();
    await avds.waitForLaunchReport(runID, device.name);
    if (aborted(req, res))
      return;
    if (waitingBlocked())
      return unavailable2();
    return serial(async () => {
      const blocked = () => shuttingDown || aborted(req, res) || !avds.isRunning(runID, device.name) || controller.mirrorRevision() !== revision || mirrorRequests > 1 || simulator.state.status === "starting" || controller.owns(device.serial) || simulator.blocksSelection(device.serial);
      if (blocked() || mirrorRequests)
        return unavailable2();
      mirrorRequests++;
      try {
        let current;
        try {
          current = simulatorTransport(await adbInventory(AbortSignal.timeout(600)), device.serial);
        } catch {
          return unavailable2();
        }
        if (blocked() || !current || current.transportID !== transportID || isStandaloneSimulator(current.fields))
          return unavailable2();
        const launchChat = avds.takeLaunchChat(runID, device);
        const status = await controller.select(device.serial, transportID, launchChat ? (active) => {
          if (shuttingDown || !avds.isRunning(runID, device.name) || active.serial !== device.serial || active.transportID !== transportID)
            return;
          publishAccess(launchChat, active.target);
          emitAccessChanged(launchChat);
        } : undefined, blocked);
        if (aborted(req, res))
          return;
        return status === 200 ? send(res, 200, controller.state) : status === 409 || status === 400 ? unavailable2() : send(res, status, controller.state);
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
  if (key === "POST /simulator/start") {
    const value = await json(req);
    const formFactor = value?.formFactor;
    const sessionID = value?.sessionID;
    if (!value || Object.keys(value).some((property) => property !== "formFactor" && property !== "sessionID") || sessionID != null && !validSession(sessionID) || formFactor !== "phone" && formFactor !== "wear" && formFactor !== "tv") {
      return send(res, 400, { message: "Invalid Simulator form factor." });
    }
    const unavailable2 = () => shuttingDown || mirrorRequests > 0 || !!activeInstall;
    const busy2 = () => send(res, 409, { message: "Wait for the current mirroring or APK operation to finish." });
    if (aborted(req, res))
      return;
    if (unavailable2())
      return busy2();
    return serial(() => {
      if (aborted(req, res))
        return;
      if (unavailable2())
        return busy2();
      const result = simulator.startBlank(formFactor, sessionID ?? null);
      return send(res, result.status, result.status === 202 ? simulatorState() : { message: result.message });
    });
  }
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
    const transportID = value && typeof value === "object" && "transportID" in value ? value.transportID : undefined;
    if (transportID !== null && (typeof transportID !== "string" || !/^[1-9][0-9]{0,18}(?![\s\S])/.test(transportID))) {
      return send(res, 400, { ...controller.state, message: "Invalid device ADB transport ID." });
    }
    const sessionID = value && typeof value === "object" && "sessionID" in value ? value.sessionID : null;
    if (sessionID !== null && !validSession(sessionID)) {
      return send(res, 400, { ...controller.state, message: "Invalid chat ID." });
    }
    return manualMirror(async () => {
      if (aborted(req, res))
        return;
      const status = await controller.select(selected, transportID, (active) => {
        const { target } = active;
        if (controller.owns(selected)) {
          const owner = simulator.ownerFor(active, sessionID);
          if (owner) {
            publishAccess(owner, target);
            emitAccessChanged(owner);
          }
        } else if (sessionID !== null)
          publishAccess(sessionID, target);
      }, () => simulator.blocksSelection(selected));
      if (!aborted(req, res))
        send(res, status, status === 409 ? { ...controller.state, message: "The selected device or its ADB transport changed. Refresh the device list and try again." } : controller.state);
    });
  }
  if (key === "POST /stop") {
    return manualMirror(() => {
      controller.stop();
      send(res, 200, controller.state);
    });
  }
  if (key === "POST /mirror/freeze" || key === "POST /mirror/recording" || key === "POST /mirror/gesture-mode" || key === "POST /mirror/show-taps") {
    const value = await json(req);
    const context = dockFrame(req);
    const target = value?.serial;
    const canceling = key === "POST /mirror/recording" && value?.action === "cancel";
    if (!value || Object.keys(value).length !== (canceling ? 3 : 2) || typeof target !== "string" || !target || !context) {
      return send(res, 400, { message: "Invalid mirror request or missing viewer frame." });
    }
    const permitted = () => !shuttingDown && !aborted(req, res) && mirrorRequests === 0;
    const changed = { message: "The mirror frame, device or viewer changed." };
    if (key === "POST /mirror/show-taps") {
      const { enabled } = value;
      if (typeof enabled !== "boolean")
        return send(res, 400, { message: "Invalid Show taps request." });
      return serial(async () => {
        if (aborted(req, res))
          return;
        const result = await simulator.setShowTaps(target, enabled, context, permitted);
        if (!aborted(req, res))
          return send(res, result.status, "message" in result ? { message: result.message } : { ok: true });
      });
    }
    if (key === "POST /mirror/gesture-mode") {
      const mode = value.mode;
      if (mode !== "buffered" && mode !== "live")
        return send(res, 400, { message: "Invalid gesture mode." });
      return serial(() => {
        if (aborted(req, res))
          return;
        if (!permitted() || !controller.setGestureMode(target, mode, context))
          return send(res, 409, changed);
        return send(res, 200, controller.state);
      });
    }
    if (key === "POST /mirror/freeze") {
      const frozen = value.frozen;
      if (typeof frozen !== "boolean")
        return send(res, 400, { message: "Invalid freeze request." });
      return serial(() => {
        if (aborted(req, res))
          return;
        if (!permitted() || !controller.freeze(target, frozen, context))
          return send(res, 409, changed);
        if (frozen)
          writeEpoch++;
        return send(res, 200, controller.state);
      });
    }
    if (value.action === "start") {
      const cancel = new AbortController;
      const onClose = () => cancel.abort();
      res.once("close", onClose);
      const signal = AbortSignal.any([cancel.signal, shutdownSignal.signal]);
      try {
        const starting = await serial(() => controller.beginRecording(target, context, signal, permitted, simulator.canRecordNatively(controller.activeTarget()) ? (active, current) => simulator.beginNativeRecording(active, current) : undefined));
        const prepared = "ready" in starting ? await starting.ready : starting;
        const result = "acknowledge" in prepared ? prepared.acknowledge() : prepared;
        if (!aborted(req, res))
          return send(res, result.status, "message" in result ? { message: result.message } : { ok: true });
        return;
      } finally {
        res.off("close", onClose);
      }
    }
    if (canceling) {
      if (typeof value.startID !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/.test(value.startID)) {
        return send(res, 400, { message: "Invalid recording start identifier." });
      }
      const startID = value.startID;
      return serial(() => {
        if (aborted(req, res))
          return;
        return permitted() && controller.cancelRecording(target, startID, context) ? send(res, 200, { ok: true }) : send(res, 409, changed);
      });
    }
    if (value.action === "stop") {
      const stopping = await serial(() => permitted() ? controller.endRecording(target, context) : null);
      if (aborted(req, res))
        return;
      if (!stopping)
        return send(res, 409, changed);
      const result = await stopping.finished;
      if (!aborted(req, res))
        return send(res, "path" in result ? 200 : 502, result);
      return;
    }
    return send(res, 400, { message: "Invalid recording action." });
  }
  if (key === "POST /mirror/screenshot") {
    const value = await json(req);
    if (!value || Object.keys(value).length !== 1 || typeof value.serial !== "string" || !value.serial) {
      return send(res, 400, { message: "Invalid screenshot request." });
    }
    const target = value.serial;
    return serial(async () => {
      const result = await controller.mirrorScreenshot(target);
      if (!result.data)
        return send(res, result.status, { message: result.message ?? "Could not capture the device screenshot." });
      const path2 = join9(homedir6(), "Downloads", `android-screenshot-${randomUUID7()}.png`);
      try {
        await writeFile(path2, result.data, { flag: "wx", mode: 384 });
        return send(res, 200, { path: path2 });
      } catch {
        return send(res, 500, { message: "Could not save the screenshot to Downloads." });
      }
    });
  }
  if (key === "POST /navigation") {
    let value;
    try {
      value = JSON.parse(await body(req));
    } catch {
      return send(res, 400, { ...controller.state, message: "Invalid navigation request." });
    }
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key2) => key2 !== "action" && key2 !== "serial") || !("action" in value) || !("serial" in value) || value.action !== "back" && value.action !== "home" && value.action !== "recents" && value.action !== "volume-down" && value.action !== "volume-up" && value.action !== "screen-power" && value.action !== "rotate-left" && value.action !== "rotate-right" && !isDpadAction(value.action) || typeof value.serial !== "string" || !value.serial) {
      return send(res, 400, { ...controller.state, message: "Invalid navigation request." });
    }
    const { action: action2, serial: target } = value;
    const dpad = isDpadAction(action2);
    const context = dpad ? dockFrame(req) : null;
    if (dpad && !context)
      return send(res, 400, { message: "Missing or invalid viewer frame." });
    const viewer = context?.viewer ?? String(req.headers["x-surface-viewer"] ?? "");
    return serial(async () => {
      if (dpad && aborted(req, res))
        return;
      if (dpad && (shuttingDown || mirrorRequests))
        return send(res, 409, { message: "The mirror changed." });
      const result = await controller.navigation(action2, target, viewer, context?.seq);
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
  const stoppingSimulator = simulator.stop();
  await activeInstall?.catch(() => {});
  await avds.shutdown();
  await stoppingSimulator;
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
