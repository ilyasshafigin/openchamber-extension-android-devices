import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";

const MAX_FRAME = 8_000_000;
const CLEAR_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQUFAAAADEAGEplfmwAAAAAElFTkSuQmCC", "base64");
const SNAPSHOT_DELAY_MS = 100;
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

export type Device = { serial: string; label: string };
type DeviceRecord = Device & { transportID: string | null };
export type Quality = 1 | 2 | 3;
export type State = {
  devices: Device[];
  selectedSerial: string | null;
  status: "idle" | "starting" | "live" | "error";
  message: string | null;
  quality: Quality;
  source: "video" | "snapshots" | null;
};
type Frame = { data: Buffer; mime: "image/jpeg" | "image/png"; seq: number; width: number; height: number };
type Point = { serial: string; x: number; y: number; width: number; height: number; viewer: string };
type Navigation = "back" | "home" | "recents" | "volume-down" | "volume-up";
export type DisplayGeometry = { width: number; height: number; inputWidth: number; inputHeight: number };
export type MirrorTransport = { serial: string; transportID: string };
export type OwnedTransport = MirrorTransport & { signal: AbortSignal };
export type ActiveTarget = MirrorTransport & { target: string };
export function sameGeometry(a: DisplayGeometry, b: DisplayGeometry) {
  return a.width === b.width && a.height === b.height && a.inputWidth === b.inputWidth && a.inputHeight === b.inputHeight;
}
export type AgentWrite =
  | { action: "back"; target: string }
  | { action: "tap-element"; target: string; by: "text" | "resource-id"; value: string }
  | { action: "tap"; target: string; width: number; height: number; x: number; y: number }
  | { action: "swipe"; target: string; width: number; height: number; x1: number; y1: number;
    x2: number; y2: number; durationMs: number };

function elementPoint(layout: unknown, input: Extract<AgentWrite, { action: "tap-element" }>, geometry: DisplayGeometry) {
  const invalid = { status: 502, message: "Android CLI did not return a valid flat layout." };
  const unavailable = { status: 422, message: "The matching element cannot be tapped." };
  if (!Array.isArray(layout)) return invalid;
  const matches: Record<string, unknown>[] = [];
  for (const item of layout) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return invalid;
    const node = item as Record<string, unknown>;
    if (("children" in node && (!Array.isArray(node.children) || node.children.length !== 0)) ||
        ["hidden", "off-screen"].some((key) => key in node && typeof node[key] !== "boolean") ||
        ["text", "resource-id"].some((key) => key in node && typeof node[key] !== "string")) return invalid;
    if (node.hidden !== true && node["off-screen"] !== true && node[input.by] === input.value) matches.push(node);
  }
  if (!matches.length) return { status: 422, message: "No visible element matches the selector." };
  if (matches.length !== 1) return { status: 422, message: "More than one visible element matches the selector." };
  const { interactions, bounds } = matches[0];
  if (interactions !== undefined &&
      (!Array.isArray(interactions) || interactions.some((item) => typeof item !== "string"))) return invalid;
  if (!interactions?.includes("CLICKABLE")) return unavailable;
  const rect = typeof bounds === "string" && /^\[(\d+),(\d+)\]\[(\d+),(\d+)\](?![\s\S])/.exec(bounds);
  if (!rect) return unavailable;
  const [left, top, right, bottom] = rect.slice(1).map(Number);
  if (left >= right || top >= bottom || right > geometry.inputWidth || bottom > geometry.inputHeight) return unavailable;
  return { point: [String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2))] };
}

function simulatorLayout(stdout: string) {
  const value: unknown = JSON.parse(stdout);
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !Array.isArray((value as Record<string, unknown>).nodes)) throw new Error("Invalid layout");
  const nodes = (value as { nodes: unknown[] }).nodes;
  if (nodes.length > 10_000) throw new Error("Invalid layout");
  return nodes.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid node");
    const node = item as Record<string, unknown>;
    if (typeof node.cls !== "string" ||
        ["text", "resourceId", "desc"].some((key) => key in node && typeof node[key] !== "string") ||
        !Array.isArray(node.bounds) || node.bounds.length !== 4 ||
        node.bounds.some((n) => !Number.isInteger(n) || n < 0 || n > 16384) ||
        ("flags" in node && (!Array.isArray(node.flags) || node.flags.some((flag) => typeof flag !== "string")))) {
      throw new Error("Invalid node");
    }
    const [left, top, right, bottom] = node.bounds as number[];
    const flags = (node.flags ?? []) as string[];
    const interactions = [
      ...(flags.includes("clickable") ? ["CLICKABLE"] : []),
      ...(flags.includes("longClickable") ? ["LONG_CLICKABLE"] : []),
      ...(flags.includes("editable") ? ["EDITABLE"] : []),
    ];
    return {
      class: node.cls,
      ...(node.text !== undefined ? { text: node.text } : {}),
      ...(node.resourceId !== undefined ? { "resource-id": node.resourceId } : {}),
      ...(node.desc !== undefined ? { "content-desc": node.desc } : {}),
      bounds: `[${left},${top}][${right},${bottom}]`,
      interactions,
      state: flags.includes("focused") ? ["FOCUSED"] : [],
    };
  });
}

function displaySize(stdout: string) {
  const size = [...stdout.matchAll(/(?:Physical|Override) size:\s*(\d+)x(\d+)/g)].at(-1);
  const width = Number(size?.[1]), height = Number(size?.[2]);
  if (!(width > 0 && width <= 16384 && height > 0 && height <= 16384)) throw new Error("size");
  return { width, height };
}

export async function awaitAvdDisplay(serial: string, blocked: () => boolean) {
  let transportID: string | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (blocked()) return null;
    try {
      const records = await adbInventory(AbortSignal.timeout(600));
      if (blocked()) return null;
      const device = simulatorTransport(records, serial);
      const nextTransportID = device?.transportID;
      if (!device || !nextTransportID || isStandaloneSimulator(device.fields) || (transportID && nextTransportID !== transportID)) return null;
      transportID = nextTransportID;
      const stdout = await new Promise<string>((resolve, reject) => {
        execFile("adb", ["-t", nextTransportID, "shell", "wm", "size"],
          { timeout: 600, env: childEnvironment() }, (error, output) => error ? reject(error) : resolve(output));
      });
      if (blocked()) return null;
      displaySize(stdout);
      return nextTransportID;
    } catch {
      if (blocked()) return null;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }
  throw new Error("The virtual device's screen size is not ready yet. Try mirroring again.");
}

function deviceRecords(stdout: string): DeviceRecord[] {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^(\S+)\s+device(?:\s+(.*))?$/);
    if (!match) return [];
    const model = isStandaloneSimulator(match[2]?.split(/\s+/) ?? []) ? "Android Simulator" :
      match[2]?.match(/(?:^|\s)model:(\S+)/)?.[1]?.replace(/_/g, " ");
    const transportID = match[2]?.match(/(?:^|\s)transport_id:([1-9][0-9]{0,18})(?=\s|$)/)?.[1] ?? null;
    return [{ serial: match[1], label: model ? `${model} (${match[1]})` : match[1], transportID }];
  });
}

export function childEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENCHAMBER|OPENCODE)_/.test(key)));
}

export async function adbInventory(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile("adb", ["devices", "-l"], { timeout: 5000, signal, env: childEnvironment() }, (error, output) =>
      error ? reject(error) : resolve(output));
  });
  return stdout.split(/\r?\n/).flatMap((line) => {
    const [serial, status, ...fields] = line.trim().split(/\s+/);
    if (!status || line === "List of devices attached" || line.startsWith("*")) return [];
    return [{
      serial, status, fields,
      transportID: fields.find((field) => /^transport_id:[1-9][0-9]{0,18}$/.test(field))?.slice(13),
    }];
  });
}

export function simulatorTransport(records: Awaited<ReturnType<typeof adbInventory>>, serial: string) {
  const matching = records.filter((record) => record.serial === serial);
  if (matching.length !== 1) return null;
  const [device] = matching;
  return device.status === "device" && device.transportID &&
    records.filter((record) => record.transportID === device.transportID).length === 1 ? device : null;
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

function pngSize(data: Buffer): { width: number; height: number } | null {
  if (data.length < 45 || data.length > MAX_FRAME ||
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

export class Controller {
  state: State = { devices: [], selectedSerial: null, status: "idle", message: null, quality: 1, source: null };
  frame: Frame | null = null;
  private sequence = 0;
  private clearSeq = 0;
  private frames = new Map<number, { width: number; height: number }>();
  private generation = 0;
  private mirrorIntent = 0;
  private owned: OwnedTransport | null = null;
  private ownedMirror: OwnedTransport | null = null;
  private gesture: { x: number; y: number; started: number } | null = null;
  private target: string | null = null;
  private selectedTransport: string | null = null;
  private onFirstFrame?: (active: ActiveTarget) => void;
  private children: ChildProcess[] = [];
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
    const { selectedSerial, quality, source } = this.state;
    try { this.emit({ selectedSerial, status, message, quality, source }); } catch { /* host unavailable */ }
  }

  private probeMotion(serial: string): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const child = execFile("adb", ["-s", serial, "shell", "input"],
        { timeout: 5000, maxBuffer: 1024 * 1024, env: childEnvironment() }, (error, stdout, stderr) => {
          this.commands.delete(child);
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

  private clear() {
    this.generation++;
    this.target = null;
    this.selectedTransport = null;
    this.onFirstFrame = undefined;
    this.onTargetLost(false);
    this.wheelSupported = null;
    this.motionSupport = null;
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = null;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    if (this.frame) this.clearSeq = ++this.sequence;
    this.frame = null;
    this.state.source = null;
    this.frames.clear();
    for (const child of this.children) child.kill();
    this.children = [];
    for (const child of this.commands) child.kill();
    this.commands.clear();
    this.clearInput();
    this.ownedMirror = null;
    for (const wake of this.waiters) wake();
  }

  private publish(data: Buffer, mime: Frame["mime"], size: { width: number; height: number }) {
    this.frame = { data, mime, seq: ++this.sequence, ...size };
    this.frames.set(this.frame.seq, size);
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
    } else if (sourceChanged) {
      this.transition(this.state.status, this.state.message);
    }
    for (const wake of this.waiters) wake();
  }

  private screenshot(selector: "-s" | "-t", device: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const child = execFile("adb", [selector, device, "exec-out", "screencap", "-p"],
        { timeout: 5000, maxBuffer: MAX_FRAME, encoding: "buffer", env: childEnvironment() }, (error, stdout) => {
          this.commands.delete(child);
          if (error) reject(error);
          else resolve(stdout);
        });
      this.commands.add(child);
    });
  }

  private resizePng(data: Buffer, size: { width: number; height: number }): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const child = execFile("ffmpeg", ["-loglevel", "error", "-f", "png_pipe", "-i", "pipe:0",
        "-vf", `scale=${size.width}:${size.height}`, "-frames:v", "1", "-c:v", "png",
        "-f", "image2pipe", "pipe:1"], { timeout: 1000, maxBuffer: MAX_FRAME, encoding: "buffer" },
      (error, stdout) => {
        this.commands.delete(child);
        if (error) reject(error);
        else resolve(stdout);
      });
      this.commands.add(child);
      child.stdin?.on("error", () => { /* reported by the process callback */ });
      child.stdin?.end(data);
    });
  }

  activeTarget() {
    const serial = this.state.selectedSerial;
    const transportID = this.selectedTransport;
    return this.state.status === "live" && serial && this.target && transportID
      ? { target: this.target, serial, transportID } : null;
  }

  private async listDevices() {
    return deviceRecords(await this.run(["devices", "-l"], true));
  }

  mirrorRevision() {
    return this.state.status === "live" || this.state.status === "starting" ? null : this.mirrorIntent;
  }

  noteMirrorIntent() {
    this.mirrorIntent++;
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
    this.startOwnedMirror(pinned, 1, display, data, onFirstFrame);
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
    this.onTargetLost(true);
    this.clear();
    this.state.selectedSerial = null;
    this.transition("error", "The simulator ADB transport changed or disconnected.");
  }

  private startOwnedMirror(
    pinned: OwnedTransport, quality: Quality, display: { width: number; height: number },
    data: Buffer, onFirstFrame?: (active: ActiveTarget) => void,
  ) {
    this.clear();
    const generation = this.generation;
    this.ownedMirror = pinned;
    this.state.selectedSerial = pinned.serial;
    this.state.quality = quality;
    this.selectedTransport = pinned.transportID;
    this.onFirstFrame = onFirstFrame;
    this.display = display;
    this.transition("starting", null);
    this.publish(data, "image/png", pngSize(data)!);
    const snapshot = async () => {
      if (generation !== this.generation) return;
      try {
        if (!await this.verifyOwned(pinned) || generation !== this.generation) return;
        const frame = await this.screenshot("-t", pinned.transportID);
        if (generation !== this.generation || !await this.verifyOwned(pinned) || generation !== this.generation) return;
        const size = pngSize(frame);
        if (!size) throw new Error("Invalid PNG");
        this.publish(frame, "image/png", size);
      } catch {
        if (generation === this.generation) this.loseOwnedMirror();
      }
      if (generation === this.generation) this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
    };
    this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
  }

  private verifyRecords(active: MirrorTransport, records: DeviceRecord[]) {
    const sameSerial = records.filter((device) => device.serial === active.serial);
    if (sameSerial.length === 1 && sameSerial[0].transportID === active.transportID) return true;
    // Пока панель ещё показывает кадры по serial, старый показ не может вновь получить допуск.
    this.target = null;
    this.selectedTransport = null;
    this.onFirstFrame = undefined;
    this.onTargetLost(true);
    return false;
  }

  async verifyTransport(active: ActiveTarget) {
    if (this.activeTarget()?.target !== active.target) return false;
    if (this.ownedMirror) return await this.verifyOwned(this.ownedMirror) && this.activeTarget()?.target === active.target;
    const records = await this.listDevices();
    return this.activeTarget()?.target === active.target && this.verifyRecords(active, records);
  }

  hasManualControl() {
    return this.controllerViewer !== null || this.pending !== null;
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

  async shutdown() {
    this.stop();
    for (const child of this.scans) child.kill();
    this.scans.clear();
    await Promise.allSettled(this.cancellations);
  }

  private async scanRecords(): Promise<DeviceRecord[] | null> {
    const generation = this.generation;
    const serial = this.state.selectedSerial;
    const transportID = this.selectedTransport;
    try {
      const records = await this.listDevices();
      this.state.devices = records.map(({ serial, label }) => ({ serial, label }));
      if (generation !== this.generation) return records;
      if (this.state.selectedSerial && !this.state.devices.some((d) => d.serial === this.state.selectedSerial)) {
        this.clear();
        this.state.selectedSerial = null;
        this.transition("error", "The device is disconnected or not authorized.");
      } else if (this.ownedMirror) {
        const matching = records.filter((record) => record.serial === serial);
        if (matching.length !== 1 || matching[0].transportID !== transportID) this.loseOwnedMirror();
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

  async scan(): Promise<boolean> {
    return (await this.scanRecords()) !== null;
  }

  async select(
    serial: string, quality: Quality, onFirstFrame?: (active: ActiveTarget) => void, blocked = () => false,
  ): Promise<number> {
    if (blocked()) return 409;
    const records = await this.scanRecords();
    if (!records) return 500;
    if (blocked()) return 409;
    if (this.owned?.serial === serial) {
      const pinned = this.owned;
      try {
        const frame = await probeSimulator(pinned, pinned.signal);
        if (this.owned !== pinned || blocked()) return 409;
        this.startOwnedMirror(pinned, quality, frame.display, frame.data, onFirstFrame);
        return 200;
      } catch { return 409; }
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
      if (generation !== this.generation) return 409;
      this.display = displaySize(stdout);
      const adb = spawn("adb", ["-s", serial, "exec-out", "screenrecord", "--output-format=h264", "-"],
        { stdio: ["ignore", "pipe", "ignore"], env: childEnvironment() });
      const filter = quality === 1 ? [] : [
        "-vf", `scale='max(2,trunc(iw/${quality}/2)*2)':'max(2,trunc(ih/${quality}/2)*2)'`,
      ];
      const ffmpeg = spawn("ffmpeg", ["-loglevel", "error", "-f", "h264", "-i", "pipe:0", ...filter,
        "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"], { stdio: ["pipe", "pipe", "ignore"], env: childEnvironment() });
      this.children = [adb, ffmpeg];
      let buffer = Buffer.alloc(0);
      let videoAlive = true;
      let lastJpeg = 0;
      let jpegVersion = 0;
      let failures = 0;
      let resizeFailed = false;
      let videoError = "Screen mirroring stopped. Check ADB and FFmpeg.";
      const failVideo = (message = videoError) => {
        if (generation !== this.generation) return;
        if (!videoAlive) return;
        videoAlive = false;
        videoError = message;
        for (const child of this.children) child.kill();
        this.children = [];
      };
      const snapshot = async () => {
        if (generation !== this.generation) return;
        if (!lastJpeg || Date.now() - lastJpeg >= 1500) {
          const version = jpegVersion;
          try {
            const data = await this.screenshot("-s", serial);
            if (generation !== this.generation) return;
            const size = pngSize(data);
            if (!size) throw new Error("invalid PNG");
            failures = 0;
            const logicalSize = quality === 1 ? size : {
              width: Math.max(2, Math.floor(size.width / quality / 2) * 2),
              height: Math.max(2, Math.floor(size.height / quality / 2) * 2),
            };
            let output = data;
            if (version === jpegVersion && !resizeFailed && quality !== 1 &&
                logicalSize.width <= size.width && logicalSize.height <= size.height &&
                (logicalSize.width < size.width || logicalSize.height < size.height)) {
              try {
                const resized = await this.resizePng(data, logicalSize);
                const resizedSize = pngSize(resized);
                if (!resizedSize || resizedSize.width !== logicalSize.width || resizedSize.height !== logicalSize.height) {
                  throw new Error("invalid resized PNG");
                }
                if (resized.length < data.length) output = resized;
              } catch {
                if (generation !== this.generation) return;
                resizeFailed = true;
              }
            }
            if (generation !== this.generation) return;
            if (version === jpegVersion) this.publish(output, "image/png", logicalSize);
          } catch {
            if (generation !== this.generation) return;
            failures++;
            if (!videoAlive && this.frame && failures >= 3) {
              this.clear();
              this.transition("error", "Screen capture failed. Check the device connection.");
              return;
            }
          }
        }
        if (generation === this.generation) this.snapshotTimer = setTimeout(snapshot, SNAPSHOT_DELAY_MS);
      };
      this.startupTimer = setTimeout(() => {
        if (generation !== this.generation) return;
        this.clear();
        this.transition("error", `No first frame after 12 seconds. ${videoAlive ? "Check ADB and FFmpeg." : videoError}`);
      }, 12_000);
      adb.on("error", () => failVideo());
      ffmpeg.on("error", (error: NodeJS.ErrnoException) => failVideo(error.code === "ENOENT"
        ? "FFmpeg not found. Install FFmpeg and add it to PATH."
        : "Could not start FFmpeg."));
      adb.on("close", () => failVideo());
      ffmpeg.on("close", () => failVideo());
      ffmpeg.stdin?.on("error", () => failVideo());
      adb.stdout?.pipe(ffmpeg.stdin!);
      void snapshot();
      ffmpeg.stdout?.on("data", (chunk: Buffer) => {
        if (generation !== this.generation || !videoAlive) return;
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length) {
          const start = buffer.indexOf(Buffer.from([0xff, 0xd8]));
          if (start < 0) { buffer = buffer.subarray(Math.max(0, buffer.length - 1)); break; }
          if (start) buffer = buffer.subarray(start);
          const end = buffer.indexOf(Buffer.from([0xff, 0xd9]), 2);
          if (end < 0) {
            if (buffer.length > MAX_FRAME) failVideo();
            break;
          }
          const data = buffer.subarray(0, end + 2);
          buffer = buffer.subarray(end + 2);
          const size = data.length <= MAX_FRAME ? jpegSize(data) : null;
          if (!size) continue;
          jpegVersion++;
          lastJpeg = Date.now();
          this.publish(data, "image/jpeg", size);
        }
      });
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

  clearInput() {
    const touch = this.pending;
    const buffered = this.gesture !== null;
    this.pending = null;
    this.gesture = null;
    if (this.ownedMirror || buffered) return;
    if (!touch) return;
    const cancel = new Promise<void>((resolve) => {
      execFile("adb", ["-s", touch.serial, "shell", "input", "motionevent", "CANCEL", String(touch.x), String(touch.y)],
         { timeout: 2000, env: childEnvironment() }, () => resolve());
    });
    this.cancellations.add(cancel);
    void cancel.finally(() => this.cancellations.delete(cancel));
  }

  async waitForCancellation() {
    await Promise.allSettled(this.cancellations);
  }

  control(controller: "none" | "agent" | "user", viewer?: string) {
    const owner = controller === "user" ? (viewer ?? "") : null;
    if (this.pending && this.pending.viewer !== owner) this.clearInput();
    if (this.controllerViewer !== owner) this.controlRevision++;
    this.controllerViewer = owner;
  }

  async navigation(action: Navigation, serial: string, viewer: string): Promise<{ status: number; message?: string }> {
    if (this.state.status !== "live" || this.state.selectedSerial !== serial) {
      return { status: 409, message: "The selected device is no longer available." };
    }
    if (this.controllerViewer !== null && this.controllerViewer !== viewer) {
      return { status: 409, message: "Another viewer controls the device." };
    }
    const keys = {
      back: "KEYCODE_BACK", home: "KEYCODE_HOME", recents: "KEYCODE_APP_SWITCH",
      "volume-down": "KEYCODE_VOLUME_DOWN", "volume-up": "KEYCODE_VOLUME_UP",
    } as const;
    const owned = this.ownedMirror;
    const generation = this.generation;
    try {
      if (owned && (!await this.verifyOwned(owned) || generation !== this.generation)) return { status: 409 };
      await this.run([owned ? "-t" : "-s", owned?.transportID ?? serial, "shell", "input", "keyevent", keys[action]]);
      return { status: 200 };
    } catch {
      return { status: 500, message: "Could not send the navigation action to the device." };
    }
  }

  async input(events: import("@openchamber/sdk").SurfaceInputEvent[], seq: number, viewer: string): Promise<number> {
    const frame = this.frames.get(seq);
    const serial = this.state.selectedSerial;
    if (!frame || !serial || this.state.status !== "live") {
      if (this.pending?.viewer === viewer) this.clearInput();
      return 409;
    }
    if (this.controllerViewer !== null && this.controllerViewer !== viewer) return 409;
    const generation = this.generation;
    const owned = this.ownedMirror;
    const coordinates = (x: number, y: number) => {
      let { width, height } = this.display;
      if ((frame.width > frame.height) !== (width > height)) [width, height] = [height, width];
      return {
        x: Math.max(0, Math.min(width - 1, Math.round(x * width / frame.width))),
        y: Math.max(0, Math.min(height - 1, Math.round(y * height / frame.height))),
      };
    };
    for (let i = 0; i < events.length; i++) {
      let event = events[i];
      if (event.type === "key" || event.type === "text") {
        if (event.type === "key" && (event.action !== "down" || event.modifiers.ctrl || event.modifiers.meta)) continue;
        const keycode = event.type === "key" && event.key === "Backspace" ? "KEYCODE_DEL" :
          event.type === "key" && event.key === "Enter" ? "KEYCODE_ENTER" : undefined;
        const text = event.type === "text" ? event.text : event.key;
        if (event.type === "key" && !keycode && [...keySegmenter.segment(text)].length !== 1) continue;
        if (!keycode && !transportableText(text)) return 422;
        if (event.type === "key" && !keycode && /\p{Cc}/u.test(text)) continue;
        const active = this.activeTarget();
        if (!viewer || this.controllerViewer !== viewer || !active || generation !== this.generation) return 409;
        try {
          if (owned && (!await this.verifyOwned(owned) || generation !== this.generation)) return 409;
          await this.run(["-t", active.transportID, "shell", "input", ...(keycode
            ? ["keyevent", keycode] : ["text", shellWord(text)])]);
          if (generation !== this.generation || this.controllerViewer !== viewer ||
              this.activeTarget()?.target !== active.target) return 409;
        } catch { return generation === this.generation ? 500 : 409; }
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
            const api = (await this.run(["-s", serial, "shell", "getprop", "ro.build.version.sdk"])).trim();
            if (generation !== this.generation) return 409;
            if (!/^\d+$/.test(api)) return 500;
            this.wheelSupported = Number(api) >= 35;
          }
          if (!this.wheelSupported) continue;
          const { x, y } = coordinates(event.x, event.y);
          const amount = -Math.sign(delta) * Math.min(3, Math.max(0.1, Math.abs(delta) / 100));
          await this.run(["-s", serial, "shell", "input", "mouse", "scroll", String(x), String(y), "--axis", `VSCROLL,${amount}`]);
          if (generation !== this.generation) return 409;
        } catch { return generation === this.generation ? 500 : 409; }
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
      let buffered = !!owned;
      if (!owned && event.action === "down") {
        const controlRevision = this.controlRevision;
        const support = this.motionSupport ??= this.probeMotion(serial);
        try {
          buffered = !await support;
        } catch {
          if (this.motionSupport === support) this.motionSupport = null;
          return generation === this.generation ? 500 : 409;
        }
        if (generation !== this.generation || this.state.status !== "live" ||
            this.state.selectedSerial !== serial || (this.controllerViewer !== null && this.controllerViewer !== viewer) ||
            this.controlRevision !== controlRevision || this.pending) return 409;
      } else if (!owned) {
        buffered = this.gesture !== null;
      }
      if (buffered) {
        if (event.action === "down") this.gesture = { x, y, started: Date.now() };
        this.pending = { serial, viewer, width: frame.width, height: frame.height, x, y };
        if (event.action !== "up") continue;
        const start = this.gesture;
        this.clearInput();
        if (!start) continue;
        const duration = String(Math.min(500, Math.max(50, Date.now() - start.started)));
        const args = Math.hypot(x - start.x, y - start.y) < 8 ? ["tap", String(x), String(y)] :
          ["swipe", String(start.x), String(start.y), String(x), String(y), duration];
        try {
          if (owned && (!await this.verifyOwned(owned) || generation !== this.generation)) return 409;
          await this.run([owned ? "-t" : "-s", owned?.transportID ?? serial, "shell", "input", ...args]);
        } catch { return generation === this.generation ? 500 : 409; }
        continue;
      }
      this.pending = { serial, viewer, width: frame.width, height: frame.height, x, y };
      try {
        if (generation !== this.generation) return 409;
        await this.run(["-s", serial, "shell", "input", "motionevent", event.action.toUpperCase(), String(x), String(y)]);
        if (generation !== this.generation) return 409;
        if (event.action === "up") this.pending = null;
      } catch { this.clearInput(); return 500; }
    }
    return 200;
  }
}

export function simulatorAdb(pinned: MirrorTransport, args: string[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<Buffer>((resolve, reject) => {
    execFile("adb", ["-t", pinned.transportID, ...args],
      { timeout: 5000, maxBuffer: MAX_FRAME, encoding: "buffer", env: childEnvironment(), signal },
      (error, output) => error ? reject(error) : resolve(output));
  });
}

export async function confirmSimulator(pinned: MirrorTransport, signal?: AbortSignal) {
  const device = simulatorTransport(await adbInventory(signal), pinned.serial);
  return device?.transportID === pinned.transportID && isStandaloneSimulator(device.fields);
}

export const isStandaloneSimulator = (fields: string[]) =>
  fields.includes("model:Compose_Preview_Simulator") && fields.includes("device:simulator");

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
