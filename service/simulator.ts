import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { adbInventory, childEnvironment, isStandaloneSimulator, simulatorTransport } from "./adb-inventory";
import {
  confirmSimulator, probeSimulator, simulatorAdb,
  type ActiveTarget, type Controller, type OwnedTransport,
} from "./controller";
import { stageApk } from "./apk";
import { isScreenrecordStatus, SimulatorControl } from "./simulator-control";
import { startSimulatorRecording, type SimulatorRecording } from "./simulator-recording";

type SimulatorState = {
  status: "idle" | "starting" | "running" | "error" | "stopping";
  serial: string | null;
  message: string | null;
  showTaps?: boolean;
  nativeRecording?: true;
};
export type SimulatorFormFactor = "phone" | "wear" | "tv";
type Launch =
  | { kind: "apk"; sessionID: string; directory: string; apkPath: string; allowed: () => boolean }
  | { kind: "blank"; formFactor: SimulatorFormFactor; executable: string; sessionID: string | null };
type Job = {
  runID: string;
  launch: Launch;
  cancel: AbortController;
  staging?: ReturnType<typeof stageApk>;
  previous?: Awaited<ReturnType<typeof adbInventory>>;
  child?: ChildProcess;
  control?: SimulatorControl;
  supportsScreenrecord?: boolean;
  native?: SimulatorRecording;
  nativeDisabled?: boolean;
  childFailed?: boolean;
  startupError?: string;
  pinned?: OwnedTransport;
  serial?: string;
  cleanup?: Promise<void>;
};

function androidSimulator() {
  for (const directory of [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local", "bin")]) {
    if (!isAbsolute(directory)) continue;
    const executable = join(directory, "android-simulator");
    try {
      if (!statSync(executable).isFile()) continue;
      accessSync(executable, constants.X_OK);
      return executable;
    } catch { /* Проверяем следующий каталог. */ }
  }
}

const missingSimulator = "android-simulator CLI not found. Install android-simulator and add it to PATH.";

function readStartup(child: ChildProcess, signal: AbortSignal, formFactor: SimulatorFormFactor | undefined,
  onDevice: (serial: string) => void, onFailure: (message: string) => void) {
  return new Promise<{ serial: string; packageName: string | null; partialLine: boolean }>((resolve, reject) => {
    const stdout = child.stdout!;
    let pending = "";
    let serial: string | null = null;
    let packageName: string | null = null;
    const cancel = () => finish("Simulator launch was cancelled.");
    const finish = (message?: string) => {
      signal.removeEventListener("abort", cancel);
      stdout.off("data", data);
      if (!message && serial && (formFactor || packageName)) {
        stdout.pause();
        resolve({ serial, packageName, partialLine: pending.length !== 0 });
      } else {
        stdout.resume();
        const failure = message ?? "Android Simulator did not report a valid simulator device and installation.";
        if (!signal.aborted) onFailure(failure);
        reject(new Error(failure));
      }
    };
    const data = (chunk: Buffer) => {
      pending += chunk.toString("utf8");
      let end: number;
      while ((end = pending.indexOf("\n")) !== -1) {
        if (end > 64 * 1024) return finish("Android Simulator produced an oversized startup event.");
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        let event: unknown;
        try { event = JSON.parse(line); }
        catch { continue; } // Пропускаем диагностический вывод.
        if (!event || typeof event !== "object" || !("event" in event)) continue;
        if (event.event === "device") {
          if (!("serial" in event) || !("consolePort" in event) || !("adbPort" in event) ||
              typeof event.consolePort !== "number" || !Number.isInteger(event.consolePort) ||
              event.consolePort <= 0 || event.consolePort >= 65535 || event.adbPort !== event.consolePort + 1 ||
              event.serial !== `emulator-${event.consolePort}` || (serial && event.serial !== serial)) {
            return finish("Android Simulator did not report a valid simulator device.");
          }
          if (formFactor && (!("formFactor" in event) || event.formFactor !== formFactor)) {
            return finish("Android Simulator reported a different device form factor.");
          }
          if (!serial) {
            serial = event.serial;
            try { onDevice(serial); }
            catch (error) { return finish(error instanceof Error ? error.message : "Invalid simulator device."); }
          }
        } else if (formFactor) {
          continue; // Blank startup does not consume APK installation events.
        } else if (event.event === "installFailed") {
          return finish("Android Simulator could not install the APK.");
        } else if (event.event === "installed") {
          if (!("package" in event) || typeof event.package !== "string" || event.package.length > 255 ||
              !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+(?![\s\S])/.test(event.package) ||
              (packageName && packageName !== event.package)) {
            return finish("Android Simulator did not report a valid installed package.");
          }
          packageName = event.package;
        }
      }
      if (pending.length > 64 * 1024) return finish("Android Simulator produced an oversized startup event.");
      if (serial && (formFactor || packageName)) finish();
    };
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    stdout.on("data", data);
  });
}

export class Simulator {
  state: SimulatorState = { status: "idle", serial: null, message: null };
  private job?: Job;

  constructor(
    private readonly controller: Controller,
    private readonly emit: () => void,
    private readonly onFirstFrame: (sessionID: string, active: ActiveTarget) => void,
  ) {}

  get runID() { return this.job?.runID ?? null; }
  get available() { return !!androidSimulator(); }
  get formFactor() { return this.job?.launch.kind === "blank" ? this.job.launch.formFactor : undefined; }
  get blankTransportID() { return this.job?.launch.kind === "blank" ? this.job.pinned?.transportID : undefined; }

  ownerFor(active: ActiveTarget, sessionID: string | null) {
    const job = this.job;
    const pinned = job?.pinned;
    if (!job || !pinned || !this.isRunning(job, pinned) ||
        active.serial !== pinned.serial || active.transportID !== pinned.transportID) return;
    return job.launch.kind === "apk" ? job.launch.sessionID : sessionID ?? undefined;
  }

  private update(status: SimulatorState["status"], serial: string | null, message: string | null = null) {
    this.state = { status, serial, message };
    this.emit();
  }

  blocksSelection(serial: string) {
    const job = this.job;
    if (!job?.previous) return false;
    if (job.serial === serial) return this.state.status !== "running";
    return !job.serial && !job.previous.some((record) => record.serial === serial);
  }

  launch(sessionID: string, directory: string, apkPath: string, allowed: () => boolean) {
    return this.reserve({ kind: "apk", sessionID, directory, apkPath, allowed });
  }

  startBlank(formFactor: SimulatorFormFactor, sessionID: string | null = null) {
    const executable = androidSimulator();
    if (!executable) return { status: 503, message: missingSimulator };
    return this.reserve({ kind: "blank", formFactor, executable, sessionID });
  }

  private reserve(launch: Launch) {
    const revision = this.controller.mirrorRevision();
    if (this.job || revision === null) return { status: 409, message: "Stop mirroring or power off the owned simulator before launching." };
    const job: Job = { runID: randomUUID(), launch, cancel: new AbortController() };
    this.job = job;
    this.update("starting", null, "Starting the simulator…");
    void this.start(job, revision);
    return { status: 202 };
  }

  private async start(job: Job, revision: number) {
    const signal = job.cancel.signal;
    const launch = job.launch;
    const timeout = setTimeout(() => {
      void this.cleanup(job, "The simulator did not produce a first frame in time.");
    }, 240_000);
    const checkMirror = () => {
      signal.throwIfAborted();
      if (job.childFailed) throw new Error("Android Simulator exited unexpectedly.");
      if (launch.kind === "apk" && !launch.allowed()) {
        throw new Error("The chat directory or APK authorization changed during simulator startup.");
      }
      if (this.controller.mirrorRevision() !== revision) throw new Error("Mirroring changed during simulator startup.");
    };
    try {
      const staged = launch.kind === "apk" ? await (job.staging = stageApk(launch.directory, launch.apkPath, signal)) : undefined;
      checkMirror();
      const executable = launch.kind === "blank" ? launch.executable : androidSimulator();
      if (!executable) throw new Error(missingSimulator);
      let previous;
      try { previous = await adbInventory(signal); }
      catch { throw new Error("Could not list ADB devices before launch."); }
      checkMirror();
      job.previous = previous;
      const child = spawn(executable, [
        ...(staged ? [staged.path] : []), "--headless", "--adb", "--control", "stdio", "--network", "offline",
        ...(launch.kind === "blank" ? ["--form-factor", launch.formFactor] : []),
      ], {
        cwd: launch.kind === "apk" ? launch.directory : homedir(),
        env: childEnvironment(), stdio: ["pipe", "pipe", "pipe"], detached: true,
      });
      job.child = child;
      child.stdin?.on("error", () => {});
      let startup = true;
      let line = "";
      let hint: string | undefined;
      const javaHint = "Android Simulator requires Java 21 or newer. Install a JDK and set JAVA_HOME to its directory, then try again.";
      const prefixes = [
        ["compose-preview android-simulator: the simulator needs Java 21+", javaHint],
        ["ERROR: JAVA_HOME is set to an invalid directory: ", javaHint],
        ["ERROR: JAVA_HOME is not set and no 'java' command could be found in your PATH.", javaHint],
        ["compose-preview android-simulator: needs an Android SDK platform's android.jar", "Android Simulator requires an Android SDK platform with android.jar. Install an Android SDK platform and try again."],
      ];
      child.stderr!.on("data", (chunk: Buffer) => {
        if (!startup || hint) return;
        // Retain only a possible fixed prefix, never arbitrary stderr.
        for (const character of chunk.toString("utf8")) {
          if (character === "\n") { line = ""; continue; }
          if (line === "\0") continue;
          line += character;
          const match = prefixes.find(([prefix]) => line === prefix);
          if (match) { hint = match[1]; line = ""; return; }
          if (!prefixes.some(([prefix]) => prefix.startsWith(line))) line = "\0";
        }
      });
      child.stderr!.on("error", () => {});
      let closeResolve!: () => void;
      const closed = new Promise<void>((resolve) => { closeResolve = resolve; });
      child.once("close", closeResolve);
      const exited = () => {
        if (job.childFailed || this.job !== job) return;
        job.childFailed = true;
        job.native?.invalidate();
        if (job.cleanup) return;
        const duringStartup = startup;
        const diagnostic = async () => {
          // Give a naturally exiting child time to drain stderr; never wait indefinitely.
          await Promise.race([closed, pause(200)]);
          if (job.startupError) return job.startupError;
          if (duringStartup && child.exitCode === 1 && hint) return hint;
          const detail = child.signalCode ? ` (signal ${child.signalCode})` :
            child.exitCode !== null ? ` (exit code ${child.exitCode})` : "";
          return `Android Simulator exited unexpectedly${detail}.`;
        };
        void this.cleanup(job, diagnostic());
      };
      child.on("error", exited);
      child.on("exit", exited);
      child.stdout!.on("error", exited);
      child.stdout!.on("end", exited);
      child.stdout!.on("close", exited);
      const { serial, packageName, partialLine } = await readStartup(child, signal,
        launch.kind === "blank" ? launch.formFactor : undefined, (deviceSerial) => {
          if (job.childFailed) return; // Drain already-written startup events without attaching a failed child.
          checkMirror();
          if (previous.some((record) => record.serial === deviceSerial)) {
            throw new Error("The reported simulator serial was already present in ADB.");
          }
          job.serial = deviceSerial;
          if (launch.kind === "apk") this.update("starting", deviceSerial, "Waiting for Android Simulator to install the APK…");
        }, (message) => { job.startupError = message; });
      job.control = new SimulatorControl(child.stdout!, child.stdin!, signal, partialLine, () => this.disableNative(job));
      child.stdout!.resume();
      checkMirror();
      this.update("starting", serial, "Waiting for the simulator’s ADB transport…");
      let transportID: string;
      while (true) {
        let inventory;
        try { inventory = await adbInventory(signal); }
        catch { throw new Error("Could not list ADB devices during launch."); }
        checkMirror();
        const matching = inventory.filter((record) => record.serial === serial);
        const device = simulatorTransport(inventory, serial);
        if (matching.some((record) => record.status === "device" && record.transportID) &&
            (!device || !isStandaloneSimulator(device.fields) || previous.some((record) => record.transportID === device.transportID))) {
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
        if (!packageName) throw new Error("Android Simulator did not report a valid installed package.");
        await this.startLauncher(pinned, packageName, checkMirror);
      }
      while (true) {
        checkMirror();
        let frame;
        try { frame = await probeSimulator(pinned, signal); }
        catch {
          if (!await confirmSimulator(pinned, signal).catch(() => false)) throw new Error("The simulator ADB transport changed during startup.");
          await pause(250, undefined, { signal });
          continue;
        }
        checkMirror();
        if (!this.controller.attachOwned(pinned, revision, frame.display, frame.data, (active) => {
          if (launch.sessionID && this.job === job && !job.cleanup && !signal.aborted &&
              active.serial === pinned.serial && active.transportID === pinned.transportID) {
            this.onFirstFrame(launch.sessionID, active);
          }
        })) throw new Error("Mirroring changed during simulator startup.");
        this.update("running", serial);
        startup = false;
        line = "";
        hint = undefined;
        void this.probeControls(job, pinned);
        break;
      }
    } catch (error) {
      if (!signal.aborted) await this.cleanup(job, error instanceof Error ? error.message : "Could not start the simulator.");
    } finally { clearTimeout(timeout); }
  }

  private async startLauncher(pinned: OwnedTransport, packageName: string, checkMirror: () => void) {
    const { signal } = pinned;
    let started: Buffer;
    try {
      if (!await confirmSimulator(pinned, signal)) throw new Error();
      checkMirror();
      const output = await simulatorAdb(pinned, ["shell", "pm", "resolve-activity", "--brief", packageName], signal);
      const lines = output.toString("utf8").trim().split(/\r?\n/);
      const component = lines.length === 1 ? lines[0] :
        lines.length === 2 && /^priority=-?\d+(?: |$)/.test(lines[0]) ? lines[1] : undefined;
      const activity = component?.slice(packageName.length + 1);
      if (!component?.startsWith(`${packageName}/`) || !activity || activity.length > 512 ||
          !/^\.?[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*(?![\s\S])/.test(activity)) {
        throw new Error("The APK has no valid launcher activity.");
      }
      if (!await confirmSimulator(pinned, signal)) throw new Error();
      checkMirror();
      const argument = component.includes("$") ? `'${component}'` : component;
      started = await simulatorAdb(pinned, ["shell", "am", "start", "-n", argument], signal);
    } catch (error) {
      if (error instanceof Error && error.message === "The APK has no valid launcher activity.") throw error;
      throw new Error("Could not start the APK launcher on the simulator.");
    }
    if (!/^Starting: Intent \{/m.test(started.toString()) || /^(?:Error|Exception)\b/m.test(started.toString())) {
      throw new Error("Could not start the APK launcher on the simulator.");
    }
  }

  private isRunning(job: Job, pinned: OwnedTransport) {
    return this.job === job && !job.cleanup && !pinned.signal.aborted &&
      !job.childFailed && job.pinned === pinned && this.state.status === "running" && this.state.serial === pinned.serial;
  }

  private disableNative(job: Job) {
    job.nativeDisabled = true;
    if (this.job !== job || !this.state.nativeRecording) return;
    delete this.state.nativeRecording;
    this.emit();
  }

  bindingLost(serial: string | null) {
    const job = this.job;
    if (job && serial && job.pinned?.serial === serial) {
      job.native?.invalidate();
      this.disableNative(job);
    }
  }

  canRecordNatively(active: ActiveTarget | null) {
    const job = this.job;
    const pinned = job?.pinned;
    return !!active && !!job && !!pinned && !!job.control?.available && this.state.nativeRecording === true &&
      active.serial === pinned.serial && active.transportID === pinned.transportID && this.isRunning(job, pinned);
  }

  beginNativeRecording(active: ActiveTarget, current: () => boolean) {
    const job = this.job;
    const pinned = job?.pinned;
    const control = job?.control;
    if (!job || !pinned || !control || job.native || !current() || !this.canRecordNatively(active)) return;
    const sameRun = () => this.job === job && !job.childFailed && !pinned.signal.aborted && job.pinned === pinned;
    const verify = async () => sameRun() &&
      await confirmSimulator(pinned, AbortSignal.any([pinned.signal, AbortSignal.timeout(1_500)])) && sameRun();
    const native = job.native = startSimulatorRecording(control, join(homedir(), "Downloads"),
      () => current() && this.isRunning(job, pinned), verify, () => this.disableNative(job));
    void native.done.then(() => { if (job.native === native) job.native = undefined; });
    return native;
  }

  private async showTapsValue(pinned: OwnedTransport) {
    const value = (await simulatorAdb(pinned, ["shell", "settings", "get", "system", "show_touches"],
      pinned.signal, 1024)).toString("utf8").trim();
    if (value === "1") return true;
    if (value === "0" || value === "null") return false;
    throw new Error("Android Simulator did not return a valid Show taps setting.");
  }

  private async probeControls(job: Job, pinned: OwnedTransport) {
    try {
      const status = await job.control?.request({ cmd: "screenrecord", op: "status" });
      if (!isScreenrecordStatus(status) || !this.isRunning(job, pinned)) return;
      job.supportsScreenrecord = true;
      if (!await confirmSimulator(pinned, pinned.signal) || !this.isRunning(job, pinned)) return;
      if (job.control?.available && !job.nativeDisabled) {
        this.state = { ...this.state, nativeRecording: true };
        this.emit();
      }
      const enabled = await this.showTapsValue(pinned);
      if (!await confirmSimulator(pinned, pinned.signal) || !this.isRunning(job, pinned)) return;
      this.state = { ...this.state, showTaps: enabled };
      this.emit();
    } catch { /* An unavailable optional control must not affect launch or mirroring. */ }
  }

  async setShowTaps(serial: string, enabled: boolean, context: { viewer: string; seq: number }, permitted: () => boolean) {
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
      if (!await verify() || !current()) return unavailable;
      await simulatorAdb(pinned, ["shell", "settings", "put", "system", "show_touches", enabled ? "1" : "0"],
        pinned.signal, 1024);
      if (!await verify() || !current()) return unavailable;
      const confirmed = await this.showTapsValue(pinned);
      if (!await verify() || !current()) return unavailable;
      this.state = { ...this.state, showTaps: confirmed };
      this.emit();
      if (confirmed === enabled) return { status: 200 };
    } catch {
      if (!current()) return unavailable;
    }
    return { status: 502, message: "Could not confirm the simulator Show taps setting." };
  }

  mirrorChanged() {
    if (this.job && this.state.status === "starting") void this.cleanup(this.job, "Mirroring changed during simulator startup.");
  }

  async stop() {
    if (this.job) await this.cleanup(this.job);
    else this.update("idle", null);
  }

  async stopOwned(runID: string) {
    const job = this.job;
    if (!job || job.runID !== runID) return false;
    await this.cleanup(job);
    return true;
  }

  private cleanup(job: Job, error: string | Promise<string> | null = null) {
    if (job.cleanup) return job.cleanup;
    if (this.job !== job) return Promise.resolve();
    job.cleanup = Promise.resolve().then(async () => {
      // Dismiss the mirror immediately, but leave the original child's control pipes
      // available to the held recorder until it settles or the drain deadline expires.
      if (job.pinned) this.controller.detachOwned(job.pinned);
      this.update("stopping", job.serial ?? null);
      const native = job.native;
      const drained = !native || await waitForRecorder(native, 12_000);
      if (!drained) native?.invalidate();
      const message = error instanceof Promise ? await error : error;
      job.cancel.abort();
      // On deadline, reject pending control replies and allow bounded partial cleanup
      // before closing stdin. There can be no publication after invalidation.
      if (native && !drained) await waitForRecorder(native, 500);
      const closed = await stopProcess(job.child);
      if (closed) {
        const staged = await job.staging?.catch(() => undefined);
        await staged?.dispose().catch(() => {});
      }
      if (closed) this.job = undefined;
      else job.cleanup = undefined;
      this.update(closed && !message ? "idle" : "error", closed ? null : job.serial ?? null,
        closed ? message : "Could not confirm the simulator process stopped.");
    });
    return job.cleanup;
  }
}

async function waitForRecorder(native: SimulatorRecording, deadline: number) {
  const timer = new AbortController();
  try {
    return await Promise.race([
      native.done.then(() => true),
      pause(deadline, false, { signal: timer.signal }),
    ]);
  } finally { timer.abort(); }
}

async function stopProcess(child?: ChildProcess) {
  child?.stdin?.end(); // При --control stdio симулятор завершает работу по EOF.
  const pid = child?.pid;
  if (!pid) return true;
  const signalGroup = (signal: NodeJS.Signals | 0) => {
    try { process.kill(-pid, signal); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
  };
  for (const signal of [0, "SIGTERM", "SIGKILL"] as const) {
    if (!signalGroup(signal)) return true;
    for (let i = 0; i < 8; i++) {
      await pause(50);
      if (!signalGroup(0)) return true;
    }
  }
  return false;
}
