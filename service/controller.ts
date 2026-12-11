import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { adbInventory, childEnvironment, isStandaloneSimulator, parseMirrorDevices, simulatorTransport, type MirrorDeviceRecord } from "./adb-inventory";
import { AnnexBJoiner } from "./h264";
import { elementPoint, simulatorLayout } from "./layout";
import { startH264Recording, startMirrorRecording, type H264RecordingJob, type RecordingJob, type RecordingResult } from "./recording";
import type { SimulatorRecording } from "./simulator-recording";

const MAX_FRAME = 8_000_000;
const MAX_SCREENSHOT = 64_000_000;
const CLEAR_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQUFAAAADEAGEplfmwAAAAAElFTkSuQmCC", "base64");
const SNAPSHOT_DELAY_MS = 25;
const SNAPSHOT_FALLBACK_MS = 1500;
const CAPTURE_DEADLINE_MS = 12_000;
const VIDEO_STALL_MS = 8_000;
const VIDEO_DRAIN_MS = 750;
const VIDEO_TERM_MS = 500;
const RAW_JOIN_MS = 12_000;
const MAX_INPUT_BYTES = 16_000;
const keySegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function transportableText(text: string) {
  return Buffer.byteLength(text, "utf8") <= MAX_INPUT_BYTES && !text.includes("\0") &&
    !text.includes("%s") && [...text].every((char) => {
      const code = char.codePointAt(0)!;
      return code < 0xd800 || code > 0xdfff;
    });
}

function shellWord(text: string) {
  return `'${text.replace(/'/g, "'\\''")}'`;
}

export type Device = { serial: string; label: string; transportID: string | null };
type GestureMode = "buffered" | "live";
export type State = {
  devices: Device[];
  selectedSerial: string | null;
  status: "idle" | "starting" | "live" | "error";
  message: string | null;
  source: "video" | "snapshots" | null;
  gestureMode: GestureMode;
  rotation?: boolean;
  screenPower?: boolean;
  frozen?: boolean;
  recording?: boolean;
  recordingMode?: "waiting" | "stream" | "frames" | "simulator";
  recordingStartID?: string;
};
type Frame = { data: Buffer; mime: "image/jpeg" | "image/png"; seq: number; width: number; height: number };
type AdbSelection = ["-s" | "-t", string];
const adbSelection = (serial: string, transportID: string | null): AdbSelection =>
  transportID ? ["-t", transportID] : ["-s", serial];
type Point = { selection: AdbSelection; x: number; y: number; width: number; height: number; viewer: string;
  owned?: OwnedTransport; pinned?: MirrorTransport };
const dpadKeys = {
  "dpad-up": "KEYCODE_DPAD_UP", "dpad-down": "KEYCODE_DPAD_DOWN", "dpad-left": "KEYCODE_DPAD_LEFT",
  "dpad-right": "KEYCODE_DPAD_RIGHT", "dpad-center": "KEYCODE_DPAD_CENTER",
} as const;
export function isDpadAction(action: unknown): action is keyof typeof dpadKeys {
  return typeof action === "string" && Object.hasOwn(dpadKeys, action);
}
const arrowKeys = new Map([
  ["ArrowUp", dpadKeys["dpad-up"]], ["ArrowDown", dpadKeys["dpad-down"]],
  ["ArrowLeft", dpadKeys["dpad-left"]], ["ArrowRight", dpadKeys["dpad-right"]],
]);
type Navigation = "back" | "home" | "recents" | "volume-down" | "volume-up" | "screen-power" |
  "rotate-left" | "rotate-right" | keyof typeof dpadKeys;
type DockFrame = { viewer: string; seq: number };
type Recording = ({ mode: "frames"; job: RecordingJob } | { mode: "stream"; job: H264RecordingJob; detach: () => void } |
  { mode: "simulator"; job: SimulatorRecording }) & {
  finish?: Promise<RecordingResult>;
  manual?: boolean;
};
type NativeRecorder = (active: ActiveTarget, current: () => boolean) => SimulatorRecording | undefined;
type RecordingStart = {
  id: string;
  active: ActiveTarget;
  context: DockFrame;
  revision: number;
  generation: number;
  epoch: number;
  permitted: () => boolean;
  signal: AbortSignal;
  abort: AbortController;
  native?: NativeRecorder;
  candidate?: Recording;
  capture?: AnnexBJoiner;
  dispose: () => void;
};
const recordingFailed = { message: "Could not record the Android mirror." };
const recordingUnavailable = { status: 409, message: "The mirror frame, device or viewer changed, or recording is already in use." };
type RecordingStartResult = { status: 200 } | { status: number; message: string };
export type DisplayGeometry = { width: number; height: number; inputWidth: number; inputHeight: number };
export type MirrorTransport = { serial: string; transportID: string };
export type OwnedTransport = MirrorTransport & { signal: AbortSignal };
export type ActiveTarget = MirrorTransport & { target: string };
function matchingTransport<T extends { serial: string; fields: string[]; transportID?: string | null }>(
  { serial, transportID }: MirrorTransport, records: readonly T[],
): T | undefined {
  if (!/^[1-9][0-9]{0,18}(?![\s\S])/.test(transportID)) return;
  const matching = records.filter((device) => device.serial === serial);
  if (matching.length !== 1) return;
  const [device] = matching;
  const field = `transport_id:${transportID}`;
  if (device.transportID === transportID && device.fields.includes(field) &&
      device.fields.filter((value) => value.startsWith("transport_id:")).length === 1 &&
      !records.some((other) => other !== device && other.fields.includes(field))) return device;
}
export function sameGeometry(a: DisplayGeometry, b: DisplayGeometry) {
  return a.width === b.width && a.height === b.height && a.inputWidth === b.inputWidth && a.inputHeight === b.inputHeight;
}
export type AgentWrite =
  | { action: "back"; target: string }
  | { action: "tap-element"; target: string; by: "text" | "resource-id"; value: string }
  | { action: "tap"; target: string; width: number; height: number; x: number; y: number }
  | { action: "swipe"; target: string; width: number; height: number; x1: number; y1: number;
    x2: number; y2: number; durationMs: number };

function displaySize(stdout: string) {
  const size = [...stdout.matchAll(/(?:Physical|Override) size:\s*(\d+)x(\d+)/g)].at(-1);
  const width = Number(size?.[1]), height = Number(size?.[2]);
  if (!(width > 0 && width <= 16384 && height > 0 && height <= 16384)) throw new Error("size");
  return { width, height };
}

export async function awaitAvdDisplay({ serial, transportID }: MirrorTransport, blocked: () => boolean) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (blocked()) return false;
    try {
      const records = await adbInventory(AbortSignal.timeout(600));
      if (blocked()) return false;
      const device = simulatorTransport(records, serial);
      if (!device || device.transportID !== transportID || isStandaloneSimulator(device.fields) ||
        device.fields.filter((field) => field.startsWith("transport_id:")).length !== 1) return false;
      const stdout = await new Promise<string>((resolve, reject) => {
        execFile("adb", ["-t", transportID, "shell", "wm", "size"],
          { timeout: 600, env: childEnvironment() }, (error, output) => error ? reject(error) : resolve(output));
      });
      if (blocked()) return false;
      displaySize(stdout);
      return true;
    } catch {
      if (blocked()) return false;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }
  throw new Error("The virtual device's screen size is not ready yet. Try mirroring again.");
}

export function jpegSize(data: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 3 < data.length) {
    if (data[i] !== 0xff) return null;
    while (data[i] === 0xff) i++;
    const marker = data[i++];
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 1 >= data.length) return null;
    const length = data.readUInt16BE(i);
    if (length < 2 || i + length > data.length) return null;
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      if (length < 7) return null;
      const height = data.readUInt16BE(i + 3);
      const width = data.readUInt16BE(i + 5);
      return width && height ? { width, height } : null;
    }
    i += length;
  }
  return null;
}

function pngSize(data: Buffer, max = MAX_FRAME): { width: number; height: number } | null {
  if (data.length < 45 || data.length > max ||
      !data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      data.readUInt32BE(8) !== 13 || data.toString("ascii", 12, 16) !== "IHDR") return null;
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
  if (!width || !height || width > 16384 || height > 16384) return null;
  let offset = 8;
  let hasImageData = false;
  while (offset + 12 <= data.length) {
    const length = data.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > data.length) return null;
    const type = data.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT" && length > 0) hasImageData = true;
    if (type === "IEND") {
      return hasImageData && length === 0 && end === data.length ? { width, height } : null;
    }
    offset = end;
  }
  return null;
}

// Called only on a validated input PNG during fallback, not on the live JPEG path.
function pngContent(data: Buffer) {
  const hash = createHash("sha256").update(data.subarray(16, 24));
  for (let offset = 8; offset + 12 <= data.length;) {
    const length = data.readUInt32BE(offset);
    if (data.toString("ascii", offset + 4, offset + 8) === "IDAT") {
      hash.update(data.subarray(offset + 8, offset + 8 + length));
    }
    offset += length + 12;
  }
  return hash.digest("hex");
}

type VideoAttempt = {
  stop: () => void;
  closed: Promise<void>;
  terminated: Promise<void>;
};

export class Controller {
  state: State = {
    devices: [], selectedSerial: null, status: "idle", message: null, source: null, screenPower: false, gestureMode: "buffered",
  };
  frame: Frame | null = null;
  // Until the first image the host displays "Connecting…" even on an idle surface.
  private sequence = 1;
  private clearSeq = this.sequence;
  private frames = new Map<number, { width: number; height: number; inputWidth: number; inputHeight: number }>();
  private generation = 0;
  private mirrorIntent = 0;
  private owned: OwnedTransport | null = null;
  private ownedMirror: OwnedTransport | null = null;
  private gesture: { x: number; y: number; started: number } | null = null;
  private target: string | null = null;
  private selectedTransport: string | null = null;
  private onFirstFrame?: (active: ActiveTarget) => void;
  private videoAttempt: VideoAttempt | null = null;
  private videoRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private commands = new Set<ChildProcess>();
  private scans = new Set<ChildProcess>();
  private cancellations = new Set<Promise<void>>();
  private pending: Point | null = null;
  private controllerViewer: string | null = null;
  private controlRevision = 0;
  private wheelSupported: boolean | null = null;
  private motionSupport: Promise<boolean> | null = null;
  private display = { width: 0, height: 0 };
  private waiters = new Set<() => void>();
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  private streamEpoch = 0;
  private restartStream: (() => void) | null = null;
  private rotationKind: "avd" | "physical" | "simulator" | null = null;
  private originalCapture: AnnexBJoiner | null = null;
  private recordingStart?: RecordingStart;
  private recording: Recording | null = null;
  private recordingCleanup = new Set<Promise<RecordingResult>>();
  private nativeRecordingCleanup?: { active: ActiveTarget; done: Promise<RecordingResult> };

  constructor(
    private emit: (value: Omit<State, "devices">) => void,
    private onTargetLost: (transportChanged: boolean) => void = () => {},
  ) {}

  private run(args: string[], scan = false, executable = "adb", maxBuffer = 1024 * 1024): Promise<string> {
    const commands = scan ? this.scans : this.commands;
    return new Promise((resolve, reject) => {
      const child = execFile(executable, args, { timeout: 5000, maxBuffer, env: childEnvironment() }, (error, stdout) => {
        commands.delete(child);
        if (error) reject(error);
        else resolve(stdout);
      });
      commands.add(child);
    });
  }

  private transition(status: State["status"], message: string | null) {
    this.state.status = status;
    this.state.message = message;
    const { selectedSerial, source, gestureMode, rotation, screenPower, frozen, recording, recordingMode, recordingStartID } = this.state;
    try { this.emit({ selectedSerial, status, message, source, gestureMode, rotation, screenPower, frozen, recording, recordingMode, recordingStartID }); }
    catch { /* host unavailable */ }
  }

  private probeMotion(selection: AdbSelection, owned: OwnedTransport | null): Promise<boolean> {
    // The simulator has no `input` usage page. With no action, this command cannot inject a touch.
    const args = [...selection, "shell", "input", ...(owned ? ["motionevent"] : [])];
    return new Promise((resolve, reject) => {
      const child = execFile("adb", args,
        { timeout: 5000, maxBuffer: 1024 * 1024, env: childEnvironment(), signal: owned?.signal }, (error, stdout, stderr) => {
          this.commands.delete(child);
          if (owned) {
            if (error && !error.killed && !error.signal && stdout === "") {
              if (error.code === 1 && stderr === "missing action\n") return resolve(true);
              if (error.code === 127 && stderr === "input motionevent is not supported\n") return resolve(false);
            }
            return reject(error ?? new Error("Unrecognized simulator motion probe response"));
          }
          const help = `${stdout}\n${stderr}`;
          const recognized = /(?:^|\n)\s*Usage:\s*input(?:\s|$)/i.test(help) &&
            /(?:^|\n)\s*tap\s+</m.test(help) && /(?:^|\n)\s*swipe\s+</m.test(help);
          if ((error && (typeof error.code !== "number" || error.killed || error.signal)) ||
              /(?:^|\n)\s*(?:adb(?:\.exe)?:|error:\s*(?:device|no devices|closed|protocol|transport))/i.test(help) ||
              !recognized) {
            reject(error ?? new Error("Unrecognized input help"));
          } else {
            resolve(/(?:^|\n)\s*motionevent\s+</m.test(help));
          }
        });
      this.commands.add(child);
    });
  }

  private clear(cancelInput = true, transportChanged = false) {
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
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = null;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    if (this.frame) this.clearSeq = ++this.sequence;
    this.frame = null;
    this.state.source = null;
    this.frames.clear();
    this.stopVideo();
    for (const child of this.commands) child.kill();
    this.commands.clear();
    this.clearInput(cancelInput);
    this.ownedMirror = null;
    for (const wake of this.waiters) wake();
  }

  private publish(data: Buffer, mime: Frame["mime"], size: { width: number; height: number }) {
    if (this.state.frozen) return;
    this.frame = { data, mime, seq: ++this.sequence, ...size };
    const frames = this.recording ?? this.recordingStart?.candidate;
    if (frames?.mode === "frames" && !frames.finish) frames.job.offer(this.frame);
    let { width: inputWidth, height: inputHeight } = this.display;
    if ((size.width > size.height) !== (inputWidth > inputHeight)) [inputWidth, inputHeight] = [inputHeight, inputWidth];
    this.frames.set(this.frame.seq, { ...size, inputWidth, inputHeight });
    while (this.frames.size > 128) this.frames.delete(this.frames.keys().next().value!);
    if (this.startupTimer) clearTimeout(this.startupTimer);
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
      if (serial && transportID) onFirstFrame?.({ target: this.target, serial, transportID });
      this.transition("live", null);
      const active = this.activeTarget();
      if (active) void this.probeRotation(active);
    } else if (sourceChanged) {
      this.transition(this.state.status, this.state.message);
    }
    for (const wake of this.waiters) wake();
  }

  private screenshot(selector: "-s" | "-t", device: string, maxBuffer = MAX_FRAME): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const child = execFile("adb", [selector, device, "exec-out", "screencap", "-p"],
        { timeout: 5000, maxBuffer, encoding: "buffer", env: childEnvironment() }, (error, stdout) => {
          this.commands.delete(child);
          if (error) reject(error);
          else resolve(stdout);
        });
      this.commands.add(child);
    });
  }

  activeTarget() {
    const serial = this.state.selectedSerial;
    const transportID = this.selectedTransport;
    return this.state.status === "live" && serial && this.target && transportID
      ? { target: this.target, serial, transportID } : null;
  }

  private async listDevices() {
    return parseMirrorDevices(await this.run(["devices", "-l"], true));
  }

  mirrorRevision() {
    return this.state.status === "live" || this.state.status === "starting" ? null : this.mirrorIntent;
  }

  noteMirrorIntent() {
    this.mirrorIntent++;
    if (this.recordingStart) this.cancelRecordingStart(this.recordingStart, true);
  }

  owns(serial: string) {
    return this.owned?.serial === serial;
  }

  attachOwned(
    pinned: OwnedTransport, revision: number, display: { width: number; height: number },
    data: Buffer, onFirstFrame: (active: ActiveTarget) => void,
  ) {
    if (pinned.signal.aborted || this.mirrorRevision() !== revision || !pngSize(data)) return false;
    this.owned = pinned;
    this.startOwnedMirror(pinned, display, data, onFirstFrame);
    return true;
  }

  detachOwned(pinned: OwnedTransport) {
    if (this.owned !== pinned) return;
    if (this.ownedMirror === pinned) this.stop();
    this.owned = null;
    this.state.devices = this.state.devices.filter(({ serial }) => serial !== pinned.serial);
  }

  private async verifyOwned(pinned: OwnedTransport) {
    const generation = this.generation;
    const valid = await confirmSimulator(pinned, pinned.signal);
    if (generation !== this.generation || this.ownedMirror !== pinned) return false;
    if (valid) return true;
    this.loseOwnedMirror();
    return false;
  }

  private loseOwnedMirror() {
    this.clear(false, true);
    this.state.selectedSerial = null;
    this.transition("error", "The simulator ADB transport changed or disconnected.");
  }

  private startOwnedMirror(
    pinned: OwnedTransport, display: { width: number; height: number },
    data: Buffer, onFirstFrame?: (active: ActiveTarget) => void,
  ) {
    this.clear();
    const generation = this.generation;
    this.ownedMirror = pinned;
    this.state.selectedSerial = pinned.serial;
    this.selectedTransport = pinned.transportID;
    this.onFirstFrame = onFirstFrame;
    this.display = display;
    this.transition("starting", null);
    this.publish(data, "image/png", pngSize(data)!);
    const startSnapshots = () => {
      const epoch = this.streamEpoch;
      const current = () => generation === this.generation && epoch === this.streamEpoch;
      const snapshot = async () => {
        if (!current()) return;
        try {
          if (!await this.verifyOwned(pinned) || !current()) return;
          const frame = await this.screenshot("-t", pinned.transportID);
          if (!current() || !await this.verifyOwned(pinned) || !current()) return;
          const size = pngSize(frame);
          if (!size) throw new Error("Invalid PNG");
          this.publish(frame, "image/png", size);
        } catch {
          if (current()) this.loseOwnedMirror();
        }
        if (current()) this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
      };
      this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
    };
    this.restartStream = startSnapshots;
    startSnapshots();
  }

  private verifyRecords(active: MirrorTransport, records: MirrorDeviceRecord[], generation: number) {
    if (generation !== this.generation || this.ownedMirror ||
        (this.state.status !== "live" && this.state.status !== "starting") ||
        this.state.selectedSerial !== active.serial || this.selectedTransport !== active.transportID) return false;
    if (matchingTransport(active, records)) return true;
    // Never let an old pinned presentation drive serial-addressed input on a replacement.
    this.clear(false, true);
    this.state.selectedSerial = null;
    this.transition("error", "The device ADB transport changed or disconnected. Select the device again to restart mirroring.");
    return false;
  }

  async verifyTransport(active: ActiveTarget) {
    if (this.activeTarget()?.target !== active.target) return false;
    if (this.ownedMirror) return await this.verifyOwned(this.ownedMirror) && this.activeTarget()?.target === active.target;
    const generation = this.generation;
    const records = await this.listDevices();
    return this.activeTarget()?.target === active.target && this.verifyRecords(active, records, generation);
  }

  private async rotationValue(active: ActiveTarget, kind: "avd" | "physical" | "simulator") {
    const prefix = ["-t", active.transportID, "shell"];
    if (kind === "simulator") {
      const output = await this.run([...prefix, "settings", "get", "system", "user_rotation"]);
      return /^[0-3]\n?$/.test(output) ? Number(output.trim()) : null;
    }
    if (kind === "physical") {
      const output = await this.run([...prefix, "cmd", "window", "user-rotation"]);
      if (!/^lock [0-3]\n?$/.test(output)) return null;
    }
    const output = await this.run([...prefix, "dumpsys", "window", "displays"], false, "adb", 1024 * 1024);
    const blocks = output.split(/(?=^\s*Display:\s*mDisplayId=\d+\b)/m);
    const primary = blocks.filter((block) => /^\s*Display:\s*mDisplayId=0\b/m.test(block));
    if (primary.length !== 1 || primary[0].length > 65536) return null;
    const matches = [...primary[0].matchAll(/\bmRotation=([0-3])\b/g)];
    return matches.length === 1 ? Number(matches[0][1]) : null;
  }

  private async probeRotation(active: ActiveTarget) {
    try {
      if (!await this.verifyTransport(active)) return;
      const records = await this.listDevices();
      const matches = records.filter((record) => record.serial === active.serial && record.transportID === active.transportID);
      if (matches.length !== 1) return;
      const simulator = isStandaloneSimulator(matches[0].fields);
      const kind = this.ownedMirror ? "simulator" : simulator ? null :
        /^emulator-[0-9]+$/.test(active.serial) ? "avd" : "physical";
      if (!kind || await this.rotationValue(active, kind) === null || !await this.verifyTransport(active)) return;
      if (this.activeTarget()?.target !== active.target) return;
      this.rotationKind = kind;
      this.state.rotation = true;
      this.transition(this.state.status, this.state.message);
    } catch { /* Unsupported or unavailable rotation remains hidden. */ }
  }

  private pauseCapture() {
    if (this.recordingStart) this.cancelRecordingStart(this.recordingStart, true);
    this.endOriginalCapture();
    this.streamEpoch++;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = null;
    this.stopVideo();
    this.clearInput();
    this.frames.clear();
    this.frame = null;
    this.clearSeq = ++this.sequence;
    for (const wake of this.waiters) wake();
  }

  private async rotate(action: "rotate-left" | "rotate-right", serial: string, viewer: string) {
    const active = this.activeTarget();
    const generation = this.generation;
    const kind = this.rotationKind;
    const revision = this.controlRevision;
    const current = () => this.activeTarget()?.target === active?.target &&
      this.controlRevision === revision && (this.controllerViewer === null || this.controllerViewer === viewer);
    if (!active || active.serial !== serial || !kind || !this.state.rotation || !current()) {
      return { status: 409, message: "Rotation is not available for this device." };
    }
    let before: { width: number; height: number };
    let value: number | null;
    try {
      if (!await this.verifyTransport(active) || !current()) return { status: 409, message: "The device or viewer changed." };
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
      if (!await this.verifyTransport(active) || !current()) return { status: 409, message: "The device or viewer changed." };
    } catch {
      return { status: 502, message: "Could not inspect the device rotation." };
    }

    this.pauseCapture();
    await this.waitForCancellation();
    let success = false;
    let latest: Buffer | null = null;
    try {
      if (!await this.verifyTransport(active) || !current()) throw new Error("changed");
      // A physical device must still be locked immediately before any write.
      if (kind === "physical" && await this.rotationValue(active, kind) === null) throw new Error("unlocked");
      if (!await this.verifyTransport(active) || !current()) throw new Error("changed");
      const next = String((value + (action === "rotate-right" ? 1 : 3)) % 4);
      await this.run(["-t", active.transportID, "shell", ...(kind === "simulator"
        ? ["settings", "put", "system", "user_rotation", next]
        : ["cmd", "window", "user-rotation", "lock", next])]);
      const deadline = Date.now() + 2500;
      for (let attempt = 0; attempt < 15 && Date.now() < deadline; attempt++) {
        if (!await this.verifyTransport(active) || !current()) break;
        const png = await this.screenshot("-t", active.transportID, MAX_SCREENSHOT);
        const size = pngSize(png, MAX_SCREENSHOT);
        if (size) {
          latest = png;
          if (size.width === before.height && size.height === before.width) { success = true; break; }
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } catch { /* The mirror is resumed below with a fresh frame when possible. */ }
    let verified = false;
    if (this.activeTarget()?.target === active.target) {
      try {
        if (!latest && await this.verifyTransport(active)) latest = await this.screenshot("-t", active.transportID, MAX_SCREENSHOT);
        verified = await this.verifyTransport(active) && current();
        if (latest && verified) {
          const size = pngSize(latest, MAX_SCREENSHOT);
          if (size && this.activeTarget()?.target === active.target) {
            this.publish(latest, "image/png", size);
          }
        }
      } catch { /* Stream restart will attempt another capture. */ }
      if (this.activeTarget()?.target === active.target) this.restartStream?.();
    }
    if (generation === this.generation && !this.target && this.state.selectedSerial === serial && this.state.status === "live") {
      this.clear(false);
      this.state.selectedSerial = null;
      this.transition("error", "The device ADB transport changed or disconnected.");
    }
    return success && verified ? { status: 200 } :
      { status: 502, message: "Rotation could not be confirmed; the app or device may disallow it." };
  }

  async mirrorScreenshot(serial: string): Promise<{ status: number; data?: Buffer; message?: string }> {
    if (this.state.frozen) return { status: 409, message: "Resume the mirror before taking a screenshot." };
    const active = this.activeTarget();
    if (!active || active.serial !== serial) return { status: 409, message: "The selected device is no longer available." };
    try {
      if (!await this.verifyTransport(active)) return { status: 409, message: "The selected device transport changed." };
      const data = await this.screenshot("-t", active.transportID, MAX_SCREENSHOT);
      if (!await this.verifyTransport(active)) return { status: 409, message: "The selected device transport changed." };
      if (!pngSize(data, MAX_SCREENSHOT)) return { status: 502, message: "Device returned an invalid PNG screenshot." };
      return { status: 200, data };
    } catch {
      return { status: 502, message: "Could not capture the device screenshot or verify its transport." };
    }
  }

  hasManualControl() {
    return !!this.state.frozen || this.controllerViewer !== null || this.pending !== null;
  }

  private dockFrame(serial: string, context: DockFrame, allowHeld = false) {
    return !!context.viewer && (this.controllerViewer === null || this.controllerViewer === context.viewer) &&
      !!this.target && this.state.status === "live" && this.state.selectedSerial === serial &&
      (this.state.frozen ? allowHeld && context.seq === this.frame?.seq : this.frames.has(context.seq));
  }

  ownedDockFrame(pinned: OwnedTransport, context: DockFrame) {
    const { target, controlRevision, streamEpoch, mirrorIntent } = this;
    const current = () => this.owned === pinned && this.ownedMirror === pinned && !pinned.signal.aborted &&
      this.target === target && this.selectedTransport === pinned.transportID && this.controlRevision === controlRevision &&
      this.streamEpoch === streamEpoch && this.mirrorIntent === mirrorIntent && this.dockFrame(pinned.serial, context);
    return current() ? current : null;
  }

  setGestureMode(serial: string, mode: GestureMode, context: DockFrame) {
    if (!this.dockFrame(serial, context)) return false;
    if (this.state.gestureMode === mode) return true;
    if (this.pending && this.pending.viewer !== context.viewer) return false;
    this.clearInput();
    this.state.gestureMode = mode;
    this.transition(this.state.status, this.state.message);
    return true;
  }

  freeze(serial: string, frozen: boolean, context: DockFrame) {
    if (!this.dockFrame(serial, context, !frozen)) return false;
    if (frozen && (this.recordingStart || this.recording || this.drainingNative(this.activeTarget()))) return false;
    if (!!this.state.frozen === frozen) return true;
    this.state.frozen = frozen;
    if (frozen) {
      this.clearInput();
      this.frames.clear();
    }
    this.transition(this.state.status, this.state.message);
    return true;
  }

  private clearPresentationControls() {
    this.state.frozen = false;
    if (this.recordingStart) this.cancelRecordingStart(this.recordingStart, false);
    if (this.recording) this.finishRecording(this.recording);
  }

  private endOriginalCapture() {
    const capture = this.originalCapture;
    this.originalCapture = null;
    capture?.end();
  }

  private clearRecordingMode() {
    this.state.recording = false;
    delete this.state.recordingMode;
    delete this.state.recordingStartID;
  }

  private finishRecording(recording: Recording, discard = false) {
    this.clearRecordingMode();
    if (recording.mode === "stream") recording.detach();
    return recording.finish ??= (discard ? recording.job.cancel() : recording.job.finish())
      .then((result) => "path" in result ? result : recordingFailed, () => recordingFailed);
  }

  private discardRecordingCandidate(start: RecordingStart) {
    const candidate = start.candidate;
    delete start.candidate;
    if (!candidate) return;
    if (candidate.mode === "stream") candidate.detach();
    const cleanup = candidate.job.cancel().catch(() => recordingFailed);
    if (candidate.mode === "simulator") {
      this.nativeRecordingCleanup = { active: start.active, done: cleanup };
      void cleanup.then(() => {
        if (this.nativeRecordingCleanup?.done === cleanup) this.nativeRecordingCleanup = undefined;
      });
    }
    this.recordingCleanup.add(cleanup);
    void cleanup.then(() => this.recordingCleanup.delete(cleanup));
  }

  private cancelRecordingStart(start: RecordingStart, announce: boolean) {
    if (this.recordingStart !== start) return;
    this.recordingStart = undefined;
    start.dispose();
    start.abort.abort();
    this.discardRecordingCandidate(start);
    if (this.state.recordingStartID === start.id) {
      this.clearRecordingMode();
      if (announce) this.transition(this.state.status, this.state.message);
    }
  }

  private recordingStartCurrent(start: RecordingStart) {
    const active = this.activeTarget();
    return this.recordingStart === start && !start.signal.aborted && !start.abort.signal.aborted && start.permitted() &&
      active?.target === start.active.target && active.serial === start.active.serial &&
      active.transportID === start.active.transportID && this.generation === start.generation &&
      this.streamEpoch === start.epoch && this.controlRevision === start.revision &&
      (!start.native || (!!this.ownedMirror && this.dockFrame(active.serial, start.context))) &&
      (this.controllerViewer === null || this.controllerViewer === start.context.viewer);
  }

  private recordingOptions() {
    return { directory: join(homedir(), "Downloads"), env: childEnvironment() };
  }

  private async waitForOriginal(start: RecordingStart, capture: AnnexBJoiner) {
    const { signal } = start.abort;
    return new Promise<boolean>((resolve) => {
      let detach = () => {};
      let provisional: Recording | undefined;
      let timer: ReturnType<typeof setTimeout>;
      const ready = (joined: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", unavailable);
        resolve(joined);
      };
      const unavailable = () => {
        detach();
        if (provisional && start.candidate === provisional) this.discardRecordingCandidate(start);
        ready(false);
      };
      timer = setTimeout(() => {
        // The join budget is for finding a complete IDR, not for mux startup.
        if (!provisional) unavailable();
      }, RAW_JOIN_MS);
      signal.addEventListener("abort", unavailable, { once: true });
      detach = capture.arm({
        unit: (data, receivedAtMs) => {
          if (!provisional) {
            if (!this.recordingStartCurrent(start)) return unavailable();
            clearTimeout(timer);
            const job = startH264Recording(this.recordingOptions());
            provisional = start.candidate = { mode: "stream", job, detach: () => detach() };
            void job.ready.then(() => ready(true), unavailable);
            void job.done.then(() => {
              if (start.candidate === provisional) unavailable();
            }, unavailable);
          }
          if (provisional.mode === "stream") provisional.job.offerUnit(data, receivedAtMs);
        },
        end: (reason) => {
          if (provisional && this.recording === provisional) {
            if (!provisional.finish) {
              this.finishRecording(provisional, reason === "unsupported");
              this.transition(this.state.status, this.state.message);
            }
          } else unavailable();
        },
      });
      if (signal.aborted || !capture.available) unavailable();
    });
  }

  private async prepareRecording(start: RecordingStart): Promise<RecordingStartResult | { acknowledge: () => RecordingStartResult }> {
    const capture = this.originalCapture;
    if (capture) start.capture = capture;
    try {
      if (!await this.verifyTransport(start.active) || !this.recordingStartCurrent(start)) return recordingUnavailable;
      if (start.native) {
        const job = start.native(start.active, () => this.recordingStartCurrent(start));
        if (!job) return recordingUnavailable;
        start.candidate = { mode: "simulator", job };
        this.state.recordingMode = "simulator";
        this.state.recordingStartID = start.id;
        this.transition(this.state.status, this.state.message);
        const result = await job.ready;
        if (!this.recordingStartCurrent(start)) return recordingUnavailable;
        if ("message" in result) return result;
        if (!await this.verifyTransport(start.active) || !this.recordingStartCurrent(start)) return recordingUnavailable;
        return { acknowledge: () => this.acknowledgeRecording(start) };
      }
      if (capture?.available && capture === this.originalCapture) {
        const joining = this.waitForOriginal(start, capture);
        this.state.recordingMode = "waiting";
        this.state.recordingStartID = start.id;
        this.transition(this.state.status, this.state.message);
        if (await joining && this.recordingStartCurrent(start)) {
          if (!await this.verifyTransport(start.active) || !this.recordingStartCurrent(start)) return recordingUnavailable;
          if (start.candidate?.mode === "stream" && capture === this.originalCapture) {
            return { acknowledge: () => this.acknowledgeRecording(start) };
          }
        }
      }
      delete start.capture;
      if (!this.recordingStartCurrent(start) || !this.frame) return recordingUnavailable;
      this.discardRecordingCandidate(start);
      const job = startMirrorRecording(this.frame, { ...this.recordingOptions(), pngOnly: !!this.ownedMirror });
      start.candidate = { mode: "frames", job };
      try { await job.ready; }
      catch (error) {
        if (!this.recordingStartCurrent(start)) return recordingUnavailable;
        const missingEncoder = error instanceof Error &&
          error.message.includes("Could not start FFmpeg. Make sure ffmpeg is installed and on the service PATH (");
        return { status: 502, message: missingEncoder
          ? "Could not start FFmpeg. Install it on the OpenChamber host and make sure it is on PATH."
          : recordingFailed.message };
      }
      if (!this.recordingStartCurrent(start) || !await this.verifyTransport(start.active) ||
          !this.recordingStartCurrent(start)) return recordingUnavailable;
      return { acknowledge: () => this.acknowledgeRecording(start) };
    } catch {
      return this.recordingStartCurrent(start) ? { status: 502, ...recordingFailed } : recordingUnavailable;
    }
  }

  private acknowledgeRecording(start: RecordingStart): RecordingStartResult {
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
    const settled = (result: RecordingResult) => {
      if (this.recording !== recording) return;
      this.recording = null;
      const wasActive = !!this.state.recording;
      this.clearRecordingMode();
      if (this.activeTarget()?.target !== start.active.target || recording.manual) return;
      if (recording.mode === "stream") {
        recording.detach();
        this.transition(this.state.status, "path" in result ? `Recording saved: ${result.path}` :
          "Could not save the original Android video.");
      } else if (recording.mode === "simulator" && wasActive) {
        this.transition(this.state.status, "path" in result ? `Recording saved: ${result.path}` : result.message);
      } else if (wasActive) {
        this.transition(this.state.status, "message" in result
          ? "Could not save the recording. Check FFmpeg with libx264 and access to Downloads."
          : this.state.message);
      }
    };
    void recording.job.done.then(settled, () => settled(recordingFailed));
    if (recording.mode === "simulator") recording.job.acknowledge();
    return { status: 200 };
  }

  private drainingNative(active: ActiveTarget | null) {
    const draining = this.nativeRecordingCleanup?.active;
    return !!active && draining?.serial === active.serial && draining.transportID === active.transportID;
  }

  beginRecording(serial: string, context: DockFrame, signal: AbortSignal, permitted: () => boolean, native?: NativeRecorder) {
    const active = this.activeTarget();
    if (!active || !permitted() || signal.aborted || !this.dockFrame(serial, context, true)) return recordingUnavailable;
    if (this.state.frozen) return { status: 409, message: "Resume the mirror before recording." };
    if (this.recording || this.recordingStart || this.drainingNative(active) ||
        (native && !this.ownedMirror)) return recordingUnavailable;
    const canceled = () => this.cancelRecordingStart(start, true);
    const start: RecordingStart = {
      id: randomUUID(), active, context, signal, permitted, abort: new AbortController(), native,
      revision: this.controlRevision, generation: this.generation, epoch: this.streamEpoch,
      dispose: () => signal.removeEventListener("abort", canceled),
    };
    this.recordingStart = start;
    signal.addEventListener("abort", canceled, { once: true });
    const ready = this.prepareRecording(start).then((result) => {
      if (!("acknowledge" in result)) this.cancelRecordingStart(start, true);
      return result;
    });
    return { ready };
  }

  cancelRecording(serial: string, startID: string, context: DockFrame) {
    const start = this.recordingStart;
    if (!start || start.id !== startID || this.state.recordingStartID !== startID ||
        start.context.viewer !== context.viewer || !this.recordingStartCurrent(start) ||
        !this.dockFrame(serial, context, true)) return false;
    this.cancelRecordingStart(start, true);
    return true;
  }

  endRecording(serial: string, context: DockFrame) {
    const recording = this.recording;
    if (!recording || !this.state.recording || !this.dockFrame(serial, context, true)) return null;
    recording.manual = true;
    const finished = this.finishRecording(recording);
    this.transition(this.state.status, this.state.message);
    return { finished };
  }

  async agentCapture(transportID: string) {
    const [data, display] = await Promise.all([
      this.screenshot("-t", transportID),
      this.run(["-t", transportID, "shell", "wm", "size"]).then(displaySize),
    ]);
    const size = pngSize(data);
    if (!size) throw new Error("Invalid PNG");
    const rotated = (size.width > size.height) !== (display.width > display.height);
    const geometry: DisplayGeometry = {
      ...size,
      inputWidth: rotated ? display.height : display.width,
      inputHeight: rotated ? display.width : display.height,
    };
    return { data, geometry };
  }

  async agentLayout(active: ActiveTarget, flat = false): Promise<unknown> {
    if (this.ownedMirror && this.ownedMirror.serial === active.serial &&
        this.ownedMirror.transportID === active.transportID) {
      let stdout: string;
      try {
        stdout = await this.run(["-t", active.transportID, "shell", "uiautomator", "dump"], false, "adb", 1024 * 1024);
      } catch {
        throw new Error("Simulator ADB could not read the device layout.");
      }
      try { return simulatorLayout(stdout); }
      catch { throw new Error("Simulator ADB did not return a valid flat layout."); }
    }
    if (this.owns(active.serial)) throw new Error("Simulator ADB transport is no longer active.");
    let stdout: string;
    try {
      stdout = await this.run(["layout", `--device=${active.serial}`, ...(flat ? ["--flat", "--full"] : [])],
        false, "android", 1024 * 1024);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error("Android CLI not found. Install Android CLI and add it to PATH.");
      }
      throw new Error("Could not read the device layout.");
    }
    try {
      const layout: unknown = JSON.parse(stdout);
      if (!flat && (!layout || typeof layout !== "object")) throw new Error("Invalid layout");
      return layout;
    } catch {
      throw new Error("Android CLI did not return a valid JSON layout.");
    }
  }

  async agentInput(
    input: AgentWrite, active: { target: string; serial: string; transportID: string },
    observed: DisplayGeometry | undefined, permitted: () => boolean,
  ): Promise<{ status: number; message?: string }> {
    const canWrite = () => permitted() && this.activeTarget()?.target === input.target && !this.hasManualControl();
    const denied = { status: 409, message: "The agent no longer has control of this device." };
    const stale = { status: 409, message: "The display geometry changed. Read the screen again." };
    const verify = async () => canWrite() && await this.verifyTransport(active) && canWrite();
    if (!canWrite()) return denied;
    let args: string[];
    if (input.action === "back") {
      args = ["keyevent", "KEYCODE_BACK"];
    } else {
      if (!observed || (input.action !== "tap-element" &&
          (observed.width !== input.width || observed.height !== input.height))) return stale;
      let current: DisplayGeometry;
      const captureFailed = async () => {
        try { if (!await verify()) return denied; } catch { /* unable to verify */ }
        return canWrite() ? { status: 500, message: "Could not verify the display geometry." } : denied;
      };
      const transportFailed = { status: 502, message: "Could not verify the active device transport." };
      try { ({ geometry: current } = await this.agentCapture(active.transportID)); }
      catch { return captureFailed(); }
      if (!canWrite()) return denied;
      if (!sameGeometry(current, observed)) return stale;
      if (input.action === "tap-element") {
        try { if (!await verify()) return denied; } catch { return transportFailed; }
        if (!canWrite()) return denied;
        let layout: unknown;
        let layoutError: Error | undefined;
        try { layout = await this.agentLayout(active, true); }
        catch (error) { layoutError = error instanceof Error ? error : new Error("Could not read the device layout."); }
        try { if (!await verify()) return denied; } catch { return transportFailed; }
        if (!canWrite()) return denied;
        if (layoutError) return { status: 502, message: layoutError.message };
        let after: DisplayGeometry;
        try { ({ geometry: after } = await this.agentCapture(active.transportID)); }
        catch { return captureFailed(); }
        try { if (!await verify()) return denied; } catch { return transportFailed; }
        if (!canWrite()) return denied;
        if (!sameGeometry(current, after)) return stale;
        const result = elementPoint(layout, input, after);
        if (!("point" in result)) return result;
        args = ["tap", ...result.point];
      } else {
        const point = (x: number, y: number) => [
          String(Math.round(x * (current.inputWidth - 1))), String(Math.round(y * (current.inputHeight - 1))),
        ];
        args = input.action === "tap" ? ["tap", ...point(input.x, input.y)] :
          ["swipe", ...point(input.x1, input.y1), ...point(input.x2, input.y2), String(input.durationMs)];
        try { if (!await verify()) return denied; } catch { return transportFailed; }
      }
    }
    if (!canWrite()) return denied;
    try {
      await this.run(["-t", active.transportID, "shell", "input", ...args]);
      return { status: 200 };
    } catch {
      try { if (!await verify()) return denied; } catch { /* unable to verify */ }
      return { status: 500, message: "Could not send the agent action to the device." };
    }
  }

  stop() {
    this.noteMirrorIntent();
    this.clear();
    this.state.selectedSerial = null;
    this.transition("idle", null);
  }

  stopSelectedTransport(serial: string, transportID: string) {
    if (this.state.selectedSerial === serial && this.selectedTransport === transportID) this.stop();
  }

  async shutdown() {
    const video = this.videoAttempt;
    this.stop();
    for (const child of this.scans) child.kill();
    this.scans.clear();
    await Promise.allSettled([...this.cancellations, ...this.recordingCleanup, this.recording?.finish, video?.terminated]);
  }

  private async scanRecords(): Promise<MirrorDeviceRecord[] | null> {
    const generation = this.generation;
    const serial = this.state.selectedSerial;
    const transportID = this.selectedTransport;
    try {
      const records = await this.listDevices();
      this.state.devices = records.map(({ serial, label, transportID }) => ({ serial, label, transportID }));
      if (generation !== this.generation) return records;
      if (serial && transportID && !this.ownedMirror) {
        this.verifyRecords({ serial, transportID }, records, generation);
      } else if (this.state.selectedSerial && !this.state.devices.some((d) => d.serial === this.state.selectedSerial)) {
        this.clear(!this.ownedMirror, !!this.ownedMirror);
        this.state.selectedSerial = null;
        this.transition("error", "The device is disconnected or not authorized.");
      } else if (this.ownedMirror) {
        const matching = records.filter((record) => record.serial === serial);
        if (matching.length !== 1 || matching[0].transportID !== transportID) this.loseOwnedMirror();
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

  async scan(): Promise<boolean> {
    return (await this.scanRecords()) !== null;
  }

  private stopVideo() {
    if (this.videoRetryTimer) clearTimeout(this.videoRetryTimer);
    this.videoRetryTimer = null;
    this.videoAttempt?.stop();
  }

  private startMirrorVideo(generation: number, pinned: MirrorTransport | null, selection: AdbSelection,
    origin: "initial" | "resume") {
    const epoch = this.streamEpoch;
    const current = () => generation === this.generation && epoch === this.streamEpoch;
    let jpegVersion = 0;
    let lastJpeg: number | null = null;
    let lastUsable = performance.now();
    let failures = 0;
    let missingFFmpeg = false;
    let retryDelay = 1_000;
    let watchdog: ((data: Buffer, now: number) => void) | null = null;
    const verify = async () => {
      const records = await this.listDevices();
      return current() && pinned !== null && this.verifyRecords(pinned, records, generation);
    };
    const retry = () => {
      if (!pinned || !current() || this.videoRetryTimer) return;
      this.videoRetryTimer = setTimeout(async () => {
        this.videoRetryTimer = null;
        if (!current()) return;
        try {
          if (await verify()) openVideo(true);
        } catch {
          // Inventory is temporarily unavailable; do not infer a new binding.
          retry();
        }
      }, retryDelay);
      retryDelay = Math.min(30_000, retryDelay * 2);
    };

    const openVideo = (checkFirstBytes: boolean) => {
      if (!current() || this.videoAttempt) return;
      const original = pinned ? new AnnexBJoiner() : null;
      this.originalCapture = original;
      const endOriginal = () => {
        if (original && this.originalCapture === original) this.endOriginalCapture();
      };
      const env = childEnvironment();
      const adb = spawn("adb", [...selection, "exec-out", "screenrecord", "--output-format=h264", "-"],
        { stdio: ["ignore", "pipe", "ignore"], env });
      const ffmpeg = spawn("ffmpeg", ["-loglevel", "error", "-f", "h264", "-i", "pipe:0",
        "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"], { stdio: ["pipe", "pipe", "ignore"], env });
      const raw = adb.stdout;
      const input = ffmpeg.stdin;
      let phase: "running" | "draining" | "stopping" = "running";
      let verified = !checkFirstBytes;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let firstJpegTimer: ReturnType<typeof setTimeout> | undefined;
      const unreaped = new Set([adb, ffmpeg]);
      let reaped!: () => void;
      let terminated!: () => void;
      const attempt: VideoAttempt = {
        stop: () => stop(),
        closed: new Promise((resolve) => { reaped = resolve; }),
        terminated: new Promise((resolve) => { terminated = resolve; }),
      };
      this.videoAttempt = attempt;
      const active = () => current() && this.videoAttempt === attempt;
      const stop = () => {
        if (phase === "stopping" || !unreaped.size) return;
        phase = "stopping";
        clearTimeout(timer);
        clearTimeout(firstJpegTimer);
        endOriginal();
        raw.unpipe(input);
        raw.destroy();
        input.destroy();
        ffmpeg.stdout.destroy();
        for (const child of unreaped) child.kill("SIGTERM");
        timer = setTimeout(() => {
          for (const child of unreaped) child.kill("SIGKILL");
          terminated();
        }, VIDEO_TERM_MS);
      };
      const onClosed = (child: typeof adb | typeof ffmpeg, code: number | null) => {
        if (!unreaped.delete(child)) return;
        if (!unreaped.size) {
          clearTimeout(timer);
          clearTimeout(firstJpegTimer);
          endOriginal();
          if (this.videoAttempt === attempt) this.videoAttempt = null;
          reaped();
          terminated();
          if (current()) {
            watchdog = null;
            retry();
          }
        } else if (phase !== "draining" || code !== 0) stop();
      };
      adb.once("close", (code) => onClosed(adb, code));
      ffmpeg.once("close", (code) => onClosed(ffmpeg, code));
      adb.on("error", stop);
      ffmpeg.on("error", (error: NodeJS.ErrnoException) => {
        if (active() && error.code === "ENOENT") missingFFmpeg = true;
        stop();
      });
      raw.on("error", stop);
      input.on("error", stop);
      ffmpeg.stdout.on("error", stop);
      raw.once("end", () => {
        if (phase !== "running") return;
        if (!verified) return stop();
        // EOF ends this MP4's original capture, but lets the decoder flush its last JPEGs.
        phase = "draining";
        clearTimeout(firstJpegTimer);
        endOriginal();
        timer = setTimeout(stop, VIDEO_DRAIN_MS);
      });

      const recordingOriginal = () => original !== null && (this.recordingStart?.capture === original ||
        (this.recording?.mode === "stream" && !this.recording.finish));
      const firstJpegTimedOut = () => {
        if (!active() || phase !== "running") return;
        if (recordingOriginal()) firstJpegTimer = setTimeout(firstJpegTimedOut, 1_000);
        else stop();
      };
      if (pinned) firstJpegTimer = setTimeout(firstJpegTimedOut, VIDEO_STALL_MS);
      let attemptJpeg: number | null = null;
      let streak = 0;
      let baseline: string | undefined;
      let snapshotsAdvanced = false;
      watchdog = (data, now) => {
        if (!pinned || phase !== "running" || attemptJpeg === null) return;
        if (!snapshotsAdvanced) {
          const content = pngContent(data);
          baseline ??= content;
          snapshotsAdvanced = baseline !== content;
        }
        if (now - attemptJpeg >= VIDEO_STALL_MS && snapshotsAdvanced && !recordingOriginal()) stop();
      };

      let buffer = Buffer.alloc(0);
      const soi = Buffer.from([0xff, 0xd8]), eoi = Buffer.from([0xff, 0xd9]);
      ffmpeg.stdout.on("data", (chunk: Buffer) => {
        if (!active() || !verified || phase === "stopping") return;
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length) {
          const start = buffer.indexOf(soi);
          if (start < 0) { buffer = buffer.subarray(Math.max(0, buffer.length - 1)); break; }
          if (start) buffer = buffer.subarray(start);
          const end = buffer.indexOf(eoi, 2);
          if (end < 0) {
            if (buffer.length > MAX_FRAME) stop();
            break;
          }
          const data = buffer.subarray(0, end + 2);
          buffer = buffer.subarray(end + 2);
          if (data.length > MAX_FRAME) { stop(); break; }
          const size = jpegSize(data);
          if (!size) continue;
          if (attemptJpeg === null) clearTimeout(firstJpegTimer);
          const now = performance.now();
          if (attemptJpeg === null || now - attemptJpeg >= SNAPSHOT_FALLBACK_MS) streak = now;
          if (now - streak >= VIDEO_STALL_MS) retryDelay = 1_000;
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
        if (original) raw.on("data", (chunk: Buffer) => {
          if (active() && this.originalCapture === original) original.push(chunk);
        });
      };
      if (!checkFirstBytes) connect();
      else raw.once("readable", async () => {
        if (!active() || phase !== "running") return;
        if (!raw.readableLength) { raw.resume(); return; } // Empty EOF.
        try {
          // Leave the first bytes in the Readable's bounded buffer. Do not feed
          // either the joiner or decoder until the opened transport is confirmed.
          if (!await verify() || !active() || phase !== "running") return;
          verified = true;
          connect();
        } catch { stop(); }
      });
    };

    const publishSnapshot = async (data: Buffer, size: { width: number; height: number }, version: number,
      observe: typeof watchdog) => {
      if (!current() || version !== jpegVersion) return;
      if (pinned) {
        const records = await this.listDevices();
        if (!current() || version !== jpegVersion || !this.verifyRecords(pinned, records, generation)) return;
      }
      lastUsable = performance.now();
      failures = 0;
      this.publish(data, "image/png", size);
      if (current() && observe === watchdog) observe?.(data, lastUsable);
    };
    const snapshot = async () => {
      if (!current()) return;
      if (lastJpeg === null || performance.now() - lastJpeg >= SNAPSHOT_FALLBACK_MS) {
        const version = jpegVersion;
        const observe = watchdog;
        try {
          const data = await this.screenshot(...selection);
          if (!current() || version !== jpegVersion) return;
          const size = pngSize(data);
          if (!size) throw new Error("invalid PNG");
          await publishSnapshot(data, size, version, observe);
        } catch {
          if (!current()) return;
          if (version === jpegVersion && ++failures >= 3 && performance.now() - lastUsable >= CAPTURE_DEADLINE_MS &&
              this.state.status === "live") {
            this.clear();
            this.transition("error", "Screen capture failed. Check the device connection.");
          }
        } finally {
          if (current()) this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
        }
      } else {
        this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
      }
    };
    if (!this.frame) {
      this.startupTimer = setTimeout(() => {
        if (!current() || this.state.status === "live") return;
        this.clear();
        const hint = missingFFmpeg ? "FFmpeg not found. Install FFmpeg and add it to PATH." : "Check ADB and FFmpeg.";
        this.transition("error", `No first frame after 12 seconds. ${hint}`);
      }, CAPTURE_DEADLINE_MS);
    }
    // Stop/rotation can leave a terminating pair. Never open another before it closes.
    const previous = this.videoAttempt;
    const reopen = async () => {
      if (!current()) return;
      try {
        if (!pinned || await verify()) openVideo(!!pinned);
      } catch { retry(); }
    };
    if (previous) void previous.closed.then(reopen);
    else if (origin === "resume") void reopen();
    else openVideo(false); // Initial startup just verified the transport after `wm size`.
    void snapshot();
  }

  async select(
    serial: string, expectedTransportID: string | null,
    onFirstFrame?: (active: ActiveTarget) => void, blocked = () => false,
  ): Promise<number> {
    if (blocked()) return 409;
    const records = await this.scanRecords();
    if (!records) return 500;
    if (blocked()) return 409;
    if (this.owned?.serial === serial) {
      const pinned = this.owned;
      if (expectedTransportID !== pinned.transportID) return 409;
      try {
        const frame = await probeSimulator(pinned, pinned.signal);
        if (this.owned !== pinned || blocked()) return 409;
        this.startOwnedMirror(pinned, frame.display, frame.data, onFirstFrame);
        return 200;
      } catch { return 409; }
    }
    const selected = records.filter((device) => device.serial === serial);
    if (!selected.length) {
      if (expectedTransportID !== null) return 409;
      this.transition(this.state.status, "The device was not found or is not authorized.");
      return 400;
    }
    const transportID = selected[0].transportID;
    if (transportID ? !matchingTransport({ serial, transportID }, records) :
        selected.length !== 1 || selected[0].fields.some((field) => field.startsWith("transport_id:"))) {
      this.transition(this.state.status, "Could not uniquely identify the selected device's ADB transport.");
      return 409;
    }
    if (transportID !== expectedTransportID) return 409;
    this.clear();
    await this.waitForCancellation();
    const generation = this.generation;
    this.state.selectedSerial = serial;
    this.selectedTransport = transportID;
    const fields = selected[0].fields;
    this.state.screenPower = !!transportID && !isStandaloneSimulator(fields) &&
      !fields.includes("device:simulator") && !fields.includes("model:Compose_Preview_Simulator");
    const selection = adbSelection(serial, this.selectedTransport);
    this.onFirstFrame = onFirstFrame;
    this.transition("starting", null);
    try {
      const stdout = await this.run([...selection, "shell", "wm", "size"]);
      if (generation !== this.generation) return 409;
      const pinned = transportID ? { serial, transportID } : null;
      if (pinned) {
        const current = await this.listDevices();
        if (!this.verifyRecords(pinned, current, generation)) return 409;
      }
      this.display = displaySize(stdout);
      this.restartStream = () => this.startMirrorVideo(generation, pinned, selection, "resume");
      this.startMirrorVideo(generation, pinned, selection, "initial");
      return 200;
    } catch {
      if (generation !== this.generation) return 409;
      this.clear();
      this.transition("error", "Could not read the device's screen size.");
      return 500;
    }
  }

  async nextFrame(after: number, wait: number): Promise<Frame | null> {
    const current = (): Frame | null => {
      if (this.frame) return this.frame.seq > after ? this.frame : null;
      // Холст сохраняет последний кадр при HTTP 204; заглушка не участвует во вводе.
      return this.clearSeq > after ? { data: CLEAR_PNG, mime: "image/png", seq: this.clearSeq, width: 1, height: 1 } : null;
    };
    const ready = current();
    if (ready) return ready;
    if (wait <= 0) return null;
    await new Promise<void>((resolve) => {
      const wake = () => { clearTimeout(timer); this.waiters.delete(wake); resolve(); };
      const timer = setTimeout(wake, wait);
      this.waiters.add(wake);
    });
    return current();
  }

  private clearInput(cancel = true) {
    const touch = this.pending;
    const buffered = this.gesture !== null;
    this.pending = null;
    this.gesture = null;
    if (!cancel || buffered || !touch) return;
    const cancellation = this.cancelTouch(touch);
    this.cancellations.add(cancellation);
    void cancellation.finally(() => this.cancellations.delete(cancellation));
  }

  private async cancelTouch({ owned, pinned, selection, x, y }: Point) {
    // A stream stop can clear ownedMirror while its owned simulator is still running.
    if (owned && (!await confirmSimulator(owned, owned.signal).catch(() => false) ||
        this.owned !== owned || owned.signal.aborted)) return;
    if (pinned) {
      const records = await adbInventory(AbortSignal.timeout(600)).catch(() => null);
      if (!records || matchingTransport(pinned, records)?.status !== "device") return;
    }
    await new Promise<void>((resolve) => {
      execFile("adb", [...selection, "shell", "input", "motionevent", "CANCEL", String(x), String(y)],
        { timeout: 2000, env: childEnvironment(), signal: owned?.signal }, () => resolve());
    });
  }

  async waitForCancellation() {
    await Promise.allSettled(this.cancellations);
  }

  control(controller: "none" | "agent" | "user", viewer?: string) {
    const owner = controller === "user" ? (viewer ?? "") : null;
    if (this.pending && this.pending.viewer !== owner) this.clearInput();
    const changed = this.controllerViewer !== owner;
    if (changed) this.controlRevision++;
    this.controllerViewer = owner;
    if (changed && this.recordingStart) this.cancelRecordingStart(this.recordingStart, true);
  }

  async navigation(action: Navigation, serial: string, viewer: string, seq?: number): Promise<{ status: number; message?: string }> {
    if (this.state.status !== "live" || this.state.selectedSerial !== serial) {
      return { status: 409, message: "The selected device is no longer available." };
    }
    if (this.state.frozen) return { status: 409, message: "Resume the mirror before sending input." };
    if (action === "screen-power" && this.state.screenPower !== true) {
      return { status: 409, message: "Screen power is unavailable for the selected device." };
    }
    if (this.controllerViewer !== null && this.controllerViewer !== viewer) {
      return { status: 409, message: "Another viewer controls the device." };
    }
    if (action === "rotate-left" || action === "rotate-right") return this.rotate(action, serial, viewer);
    if (action === "screen-power" || isDpadAction(action)) {
      const active = this.activeTarget();
      if (!active || active.serial !== serial) return { status: 409, message: "The selected device is no longer available." };
      const revision = this.controlRevision;
      const current = () => !this.state.frozen && this.controlRevision === revision &&
        (this.controllerViewer === null || this.controllerViewer === viewer) &&
        (action === "screen-power" ? this.state.screenPower === true :
          (seq !== undefined && this.dockFrame(serial, { viewer, seq })));
      const changed = { status: 409, message: "The selected device, viewer or frame changed." };
      try {
        if (!current() || !await this.verifyTransport(active) || !current()) return changed;
        await this.run(["-t", active.transportID, "shell", "input", "keyevent",
          action === "screen-power" ? "KEYCODE_POWER" : dpadKeys[action]]);
        return { status: 200 };
      } catch {
        return { status: 500, message: "Could not send the navigation action to the device." };
      }
    }
    const keys = {
      back: "KEYCODE_BACK", home: "KEYCODE_HOME", recents: "KEYCODE_APP_SWITCH",
      "volume-down": "KEYCODE_VOLUME_DOWN", "volume-up": "KEYCODE_VOLUME_UP",
    } as const;
    const active = this.activeTarget();
    if (this.selectedTransport && !active) return { status: 409 };
    const generation = this.generation;
    const epoch = this.streamEpoch;
    const revision = this.controlRevision;
    const current = () => generation === this.generation && epoch === this.streamEpoch && this.controlRevision === revision &&
      !this.state.frozen && (this.controllerViewer === null || this.controllerViewer === viewer);
    const selection = adbSelection(serial, this.selectedTransport);
    try {
      if (active && (!await this.verifyTransport(active) || !current())) return { status: 409 };
      await this.run([...selection, "shell", "input", "keyevent", keys[action]]);
      return { status: 200 };
    } catch {
      return { status: 500, message: "Could not send the navigation action to the device." };
    }
  }

  async input(events: import("@openchamber/sdk").SurfaceInputEvent[], seq: number, viewer: string): Promise<number> {
    const frame = this.frames.get(seq);
    const serial = this.state.selectedSerial;
    if (this.state.frozen || !frame || !serial || this.state.status !== "live") {
      if (this.pending?.viewer === viewer) this.clearInput();
      return 409;
    }
    if (this.controllerViewer !== null && this.controllerViewer !== viewer) return 409;
    const generation = this.generation;
    const epoch = this.streamEpoch;
    const current = () => generation === this.generation && epoch === this.streamEpoch && !this.state.frozen;
    const revision = this.controlRevision;
    const contextCurrent = () => current() && this.state.status === "live" && this.state.selectedSerial === serial &&
      this.controlRevision === revision && (this.controllerViewer === null || this.controllerViewer === viewer);
    const owned = this.ownedMirror;
    const active = this.activeTarget();
    if (this.selectedTransport && !active) return 409;
    const pinned = owned ? null : active;
    const selection = adbSelection(serial, this.selectedTransport);
    const coordinates = (x: number, y: number) => ({
      x: Math.max(0, Math.min(frame.inputWidth - 1, Math.round(x * frame.inputWidth / frame.width))),
      y: Math.max(0, Math.min(frame.inputHeight - 1, Math.round(y * frame.inputHeight / frame.height))),
    });
    for (let i = 0; i < events.length; i++) {
      let event = events[i];
      if (event.type === "key" || event.type === "text") {
        if (event.type === "key" && (event.action !== "down" || event.modifiers.ctrl || event.modifiers.meta)) continue;
        const arrow = event.type === "key" ? arrowKeys.get(event.key) : undefined;
        const keycode = event.type === "key" && event.key === "Backspace" ? "KEYCODE_DEL" :
          event.type === "key" && event.key === "Enter" ? "KEYCODE_ENTER" : arrow;
        const text = event.type === "text" ? event.text : event.key;
        if (event.type === "key" && !keycode && [...keySegmenter.segment(text)].length !== 1) continue;
        if (!keycode && !transportableText(text)) return 422;
        if (event.type === "key" && !keycode && /\p{Cc}/u.test(text)) continue;
        if (!viewer || this.controllerViewer !== viewer || !active || !contextCurrent()) return 409;
        try {
          if (!await this.verifyTransport(active) || !contextCurrent() || this.controllerViewer !== viewer) return 409;
          await this.run(["-t", active.transportID, "shell", "input", ...(keycode
            ? ["keyevent", keycode] : ["text", shellWord(text)])]);
          if (!contextCurrent() || this.controllerViewer !== viewer ||
              this.activeTarget()?.target !== active.target) return 409;
        } catch { return contextCurrent() ? 500 : 409; }
        continue;
      }
      if (event.type === "wheel") {
        if (owned) continue;
        let delta = event.deltaY;
        while (i + 1 < events.length) {
          const next = events[i + 1];
          if (next.type !== "wheel") break;
          delta += next.deltaY;
          event = next;
          i++;
        }
        if (this.pending || !delta) continue;
        try {
          if (this.wheelSupported === null) {
            const api = (await this.run([...selection, "shell", "getprop", "ro.build.version.sdk"])).trim();
            if (!(pinned ? contextCurrent() : current())) return 409;
            if (!/^\d+$/.test(api)) return 500;
            this.wheelSupported = Number(api) >= 35;
          }
          if (!this.wheelSupported) continue;
          const { x, y } = coordinates(event.x, event.y);
          const amount = -Math.sign(delta) * Math.min(3, Math.max(0.1, Math.abs(delta) / 100));
          if (pinned && (!contextCurrent() || this.pending || !await this.verifyTransport(pinned) ||
              !contextCurrent() || this.pending)) return 409;
          await this.run([...selection, "shell", "input", "mouse", "scroll", String(x), String(y), "--axis", `VSCROLL,${amount}`]);
          if (!current()) return 409;
        } catch { return (pinned ? contextCurrent() : current()) ? 500 : 409; }
        continue;
      }
      if (event.type !== "pointer") continue;
      if (event.action === "move") {
        while (i + 1 < events.length) {
          const next = events[i + 1];
          if (next.type !== "pointer" || next.action !== "move" || (next.buttons & 1) !== (event.buttons & 1)) break;
          event = next;
          i++;
        }
      }
      if (this.pending?.viewer === viewer && !(event.buttons & 1) &&
          (event.action === "move" || (event.action === "up" && event.button < 0))) {
        this.clearInput();
        await this.waitForCancellation();
        continue;
      }
      if (event.action === "down") {
        if (event.button !== 0 || this.pending) continue;
      } else if (!this.pending || this.pending.viewer !== viewer ||
          (event.action === "move" ? !(event.buttons & 1) : event.button !== 0)) {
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
            if (!await this.verifyOwned(owned) || owned.signal.aborted || !stillCurrent()) return 409;
          } catch { return current() ? 500 : 409; }
        }
        const support = this.motionSupport ??= this.probeMotion(selection, owned);
        try {
          buffered = !await support;
        } catch {
          if (this.motionSupport === support) this.motionSupport = null;
          return current() ? 500 : 409;
        }
        if (!stillCurrent()) return 409;
      }
      if (buffered) {
        if (event.action === "down") this.gesture = { x, y, started: Date.now() };
        if (event.action !== "up") {
          this.pending = { selection, viewer, width: frame.width, height: frame.height, x, y };
          continue;
        }
        const previous = this.pending;
        const start = this.gesture;
        if (!start) continue;
        const duration = String(Math.min(500, Math.max(50, Date.now() - start.started)));
        const args = Math.hypot(x - start.x, y - start.y) < 8 ? ["tap", String(x), String(y)] :
          ["swipe", String(start.x), String(start.y), String(x), String(y), duration];
        const stillCurrent = () => contextCurrent() && this.pending === previous && this.gesture === start;
        try {
          if (active && (!stillCurrent() || !await this.verifyTransport(active) || !stillCurrent())) return 409;
          this.clearInput();
          await this.run([...selection, "shell", "input", ...args]);
        } catch {
          if (stillCurrent()) this.clearInput();
          return (active ? contextCurrent() : current()) ? 500 : 409;
        }
        continue;
      }
      const previous = this.pending;
      let touch: Point | undefined;
      try {
        if (owned && (!await this.verifyOwned(owned) || owned.signal.aborted)) return 409;
        const stillCurrent = () => contextCurrent() && this.pending === previous;
        if (!stillCurrent()) return 409;
        if (pinned && (!await this.verifyTransport(pinned) || !stillCurrent())) return 409;
        touch = { selection, viewer, width: frame.width, height: frame.height, x, y,
          owned: owned ?? undefined, pinned: pinned ?? undefined };
        this.pending = touch;
        await this.run([...selection,
          "shell", "input", "motionevent", event.action.toUpperCase(), String(x), String(y)]);
        if (!contextCurrent() || this.pending !== touch) return 409;
        if (event.action === "up") this.pending = null;
      } catch {
        if (!contextCurrent()) return 409;
        if (this.pending === (touch ?? previous)) this.clearInput();
        return 500;
      }
    }
    return 200;
  }
}

export function simulatorAdb(pinned: MirrorTransport, args: string[], signal?: AbortSignal, maxBuffer = MAX_FRAME) {
  signal?.throwIfAborted();
  return new Promise<Buffer>((resolve, reject) => {
    execFile("adb", ["-t", pinned.transportID, ...args],
      { timeout: 5000, maxBuffer, encoding: "buffer", env: childEnvironment(), signal },
      (error, output) => error ? reject(error) : resolve(output));
  });
}

export async function confirmSimulator(pinned: MirrorTransport, signal?: AbortSignal) {
  const device = simulatorTransport(await adbInventory(signal), pinned.serial);
  return device?.transportID === pinned.transportID && isStandaloneSimulator(device.fields);
}

export async function probeSimulator(pinned: MirrorTransport, signal?: AbortSignal) {
  if (!await confirmSimulator(pinned, signal)) throw new Error("The simulator ADB transport changed.");
  const [size, data] = await Promise.all([
    simulatorAdb(pinned, ["shell", "wm", "size"], signal),
    simulatorAdb(pinned, ["exec-out", "screencap", "-p"], signal),
  ]);
  if (!pngSize(data)) throw new Error("Could not capture the first simulator frame.");
  if (!await confirmSimulator(pinned, signal)) throw new Error("The simulator ADB transport changed.");
  return { display: displaySize(size.toString()), data };
}
