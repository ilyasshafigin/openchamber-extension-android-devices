import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { adbInventory, childEnvironment, isStandaloneSimulator, simulatorTransport } from "./adb-inventory";
import { AvdConsole, consolePort, supportsExternalAvdStop } from "./avd-console";
import type { MirrorTransport } from "./controller";
import { resolveInstallTarget, validAvdName, type InstallTarget } from "./install";
import { prepareAvdStartReport, type AvdStartReport } from "./avd-start-report";

type PendingGrant = { sessionID: string; baseline: Awaited<ReturnType<typeof adbInventory>> };
type Owned = {
  name: string; runID: string; child: ChildProcess; status: "running" | "stopping";
  grant?: PendingGrant; report?: AvdStartReport;
};
type Device = { name: string; runID: string | null; status: "idle" | "running" | "stopping"; serial: string | null; transportID: string | null; externalStopTransportID?: string };
type Connected = MirrorTransport & { externalStopTransportID?: string };
type ExternalStop = {
  target: InstallTarget;
  abort: AbortController;
  deadline: number;
  timer?: ReturnType<typeof setTimeout>;
  console?: AvdConsole;
  confirmationID?: string;
};
const CONFIRMATION_MS = 15_000;
const PREPARE_MS = 5_000;
const REPORT_GRACE_MS = 400;
const externalChanged = () => new Error("The external virtual device or confirmation changed. Refresh its status.");

async function connectedAvds(names: Set<string>, signal?: AbortSignal) {
  const result = new Map<string, Connected[]>();
  try {
    const records = await adbInventory(signal);
    const externalStop = supportsExternalAvdStop();
    const candidates = records.filter((record) =>
      /^emulator-[0-9]+$/.test(record.serial) &&
      record.fields.filter((field) => field.startsWith("transport_id:")).length === 1 &&
      simulatorTransport(records, record.serial) === record && !isStandaloneSimulator(record.fields));
    const found = await Promise.all(candidates.map(async ({ serial, transportID, fields }) => {
      if (!transportID) return null;
      try {
        const output = await new Promise<string>((resolve, reject) => {
          execFile("adb", ["-t", transportID, "shell", "getprop", "ro.boot.qemu.avd_name"],
            { env: childEnvironment(), timeout: 5000, maxBuffer: 4096, signal },
            (error, stdout) => error ? reject(error) : resolve(stdout));
        });
        const match = output.match(/^([^\r\n]+)(?:\r?\n)?(?![\s\S])/);
        if (!match || !names.has(match[1])) return null;
        const externalStopTransportID = externalStop && consolePort(serial) && validAvdName(match[1]) && transportID &&
          records.filter((other) => other.fields.includes(`transport_id:${transportID}`)).length === 1 &&
          !fields.some((field) => field.startsWith("usb:") || field === "model:Compose_Preview_Simulator" || field === "device:simulator")
          ? transportID : undefined;
        return { name: match[1], serial, transportID, externalStopTransportID };
      } catch { return null; }
    }));
    for (const item of found) {
      if (item) result.set(item.name, [...(result.get(item.name) ?? []), item]);
    }
  } catch { /* ADB discovery is best-effort. */ }
  return result;
}

export class Avds {
  private owned = new Map<string, Owned>();
  private starting = new Set<string>();
  private closed = false;
  private readonly reportAbort = new AbortController();
  private message: string | undefined;
  private external?: ExternalStop;

  constructor(private emit: () => void) {}

  private changed() { try { this.emit(); } catch { /* notification is best-effort */ } }

  private async discover(signal?: AbortSignal) {
    const env = childEnvironment();
    const candidates = [...new Set([
      "emulator",
      ...[env.ANDROID_HOME, env.ANDROID_SDK_ROOT, join(homedir(), "Library", "Android", "sdk")]
        .filter((root): root is string => !!root).map((root) => join(root, "emulator", "emulator")),
    ])];
    for (const executable of candidates) {
      try {
        const output = await new Promise<string>((resolve, reject) => {
          execFile(executable, ["-list-avds"], { env, timeout: 5000, maxBuffer: 1024 * 1024, signal }, (error, stdout) => {
            if (error) reject(error); else resolve(stdout);
          });
        });
        return { executable, names: [...new Set(output.split(/\r?\n/).filter(Boolean))] };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Could not list Android virtual devices.");
      }
    }
    throw new Error("Android emulator executable not found. Install the Android SDK emulator or add it to PATH.");
  }

  async list(signal?: AbortSignal): Promise<{ devices: Device[]; message?: string }> {
    let names: string[] = [];
    let message = this.message;
    try { names = (await this.discover(signal)).names; }
    catch (error) { message = error instanceof Error ? error.message : "Could not list Android virtual devices."; }
    const all = new Set([...names, ...this.owned.keys()]);
    const connected = await connectedAvds(all, signal);
    return { devices: [...all].map((name) => {
      const run = this.owned.get(name);
      const devices = connected.get(name);
      const device = devices?.length === 1 ? devices[0] : undefined;
      const externalStopTransportID = !run && !this.closed && !this.starting.has(name) && device?.externalStopTransportID;
      return { name, runID: run?.runID ?? null, status: run?.status ?? "idle", serial: device?.serial ?? null,
        transportID: device?.transportID ?? null,
        ...(externalStopTransportID ? { externalStopTransportID } : {}) };
    }), ...(message ? { message } : {}) };
  }

  isRunning(runID: string, name: string) {
    const run = this.owned.get(name);
    return !this.closed && run?.runID === runID && run.status === "running";
  }

  async ready(runID: string) {
    const run = [...this.owned.values()].find((item) => item.runID === runID && item.status === "running");
    if (!run || this.closed) return null;
    const devices = (await connectedAvds(new Set([run.name]))).get(run.name);
    if (!this.isRunning(runID, run.name) || devices?.length !== 1) return null;
    const { serial, transportID } = devices[0];
    return { name: run.name, serial, transportID };
  }

  async waitForLaunchReport(runID: string, name: string) {
    const run = this.owned.get(name);
    if (!this.isRunning(runID, name) || !run?.grant || !run.report) return;
    const timer = new AbortController();
    try {
      await Promise.race([run.report.settled, pause(REPORT_GRACE_MS, undefined, { signal: timer.signal })]);
    } finally { timer.abort(); }
  }

  takeLaunchChat(runID: string, device: MirrorTransport & { name: string }) {
    if (!this.isRunning(runID, device.name)) return;
    const run = this.owned.get(device.name)!;
    const grant = run.grant;
    if (!grant) return;
    // Consume only authorization. The emulator may not have reported yet;
    // closing the listener now could abort a still-starting emulator.
    delete run.grant;
    if (run.report?.serial !== device.serial ||
        grant.baseline.some((record) => record.serial === device.serial || record.transportID === device.transportID ||
          record.fields.includes(`transport_id:${device.transportID}`))) return;
    return grant.sessionID;
  }

  private closeLaunchReport(run: Owned) {
    run.report?.close();
    delete run.report;
    delete run.grant;
  }

  private externalAllowed(slot: ExternalStop) {
    const name = slot.target.avd;
    return this.external === slot && !this.closed && !slot.abort.signal.aborted && performance.now() < slot.deadline &&
      supportsExternalAvdStop() && !this.owned.has(name) && !this.starting.has(name);
  }

  private releaseExternal(slot: ExternalStop) {
    if (this.external === slot) this.external = undefined;
    clearTimeout(slot.timer);
    slot.abort.abort();
    slot.console?.close();
  }

  private scheduleExpiry(slot: ExternalStop, ms: number) {
    clearTimeout(slot.timer);
    slot.deadline = performance.now() + ms;
    slot.timer = setTimeout(() => this.releaseExternal(slot), ms);
    slot.timer.unref();
  }

  private async verifyExternal(target: InstallTarget, signal: AbortSignal) {
    const current = await resolveInstallTarget(target.avd, signal);
    if (current.avd !== target.avd || current.serial !== target.serial || current.transportID !== target.transportID) {
      throw externalChanged();
    }
  }

  async prepareExternalStop(target: InstallTarget, signal: AbortSignal, allowed: () => boolean) {
    const port = consolePort(target.serial);
    if (!port || !validAvdName(target.avd) || !/^[1-9][0-9]{0,18}(?![\s\S])/.test(target.transportID) ||
        !supportsExternalAvdStop() || !allowed() || signal.aborted) throw externalChanged();
    if (this.external?.confirmationID && !this.external.console?.isOpen) this.releaseExternal(this.external);
    if (this.external) throw new Error("An external virtual device stop is already pending.");
    const slot: ExternalStop = { target, abort: new AbortController(), deadline: 0 };
    this.external = slot;
    this.scheduleExpiry(slot, PREPARE_MS);
    const operationSignal = AbortSignal.any([signal, slot.abort.signal]);
    const permitted = () => !operationSignal.aborted && allowed() && this.externalAllowed(slot);
    try {
      if (!permitted()) throw externalChanged();
      slot.console = await AvdConsole.prepare(port, target.avd, operationSignal,
        () => this.verifyExternal(target, operationSignal), permitted);
      if (!permitted() || !slot.console.isOpen) throw externalChanged();
      const confirmationID = slot.confirmationID = randomUUID();
      this.scheduleExpiry(slot, CONFIRMATION_MS);
      return { confirmationID, expiresInMs: CONFIRMATION_MS };
    } catch (error) {
      this.releaseExternal(slot);
      throw error;
    }
  }

  async stopExternal(confirmationID: string, signal: AbortSignal, allowed: () => boolean) {
    const slot = this.external;
    if (!slot || slot.confirmationID !== confirmationID || !slot.console) throw externalChanged();
    slot.confirmationID = undefined; // Consume before any revalidation or write.
    const operationSignal = AbortSignal.any([signal, slot.abort.signal]);
    const permitted = () => !operationSignal.aborted && allowed() && this.externalAllowed(slot);
    try {
      if (!permitted() || !slot.console.isOpen) throw externalChanged();
      await this.verifyExternal(slot.target, operationSignal);
      await slot.console.kill(operationSignal, permitted);
      this.changed();
      return slot.target;
    } finally { this.releaseExternal(slot); }
  }

  async start(name: string, sessionID: string | null = null) {
    if (this.closed) throw new Error("Android Devices is shutting down.");
    if (this.starting.has(name) || this.owned.has(name)) throw new Error("This virtual device is already running or starting in Android Devices.");
    this.starting.add(name);
    let report: AvdStartReport | undefined;
    let retained = false;
    try {
      const { executable, names } = await this.discover();
      if (this.closed) throw new Error("Android Devices is shutting down.");
      if (!names.includes(name)) throw new Error("Virtual device not found. Refresh the list.");
      let grant: PendingGrant | undefined;
      if (sessionID && supportsExternalAvdStop()) {
        report = await prepareAvdStartReport(this.reportAbort.signal);
        if (report) {
          try {
            const signal = AbortSignal.any([this.reportAbort.signal, AbortSignal.timeout(600)]);
            grant = { sessionID, baseline: await adbInventory(signal) };
          } catch { report.close(); }
        }
      }
      if (this.closed) throw new Error("Android Devices is shutting down.");
      const listener = grant && report?.available ? report : undefined;
      const child = spawn(executable, ["-avd", name, "-no-window", ...(listener ? ["-report-console", listener.argument] : [])],
        { env: childEnvironment(), stdio: "ignore" });
      const run: Owned = { name, runID: randomUUID(), child, status: "running", grant: listener ? grant : undefined, report: listener };
      retained = !!listener;
      this.owned.set(name, run);
      child.once("exit", (code, signal) => {
        this.closeLaunchReport(run);
        if (this.owned.get(name) !== run) return;
        this.owned.delete(name);
        if (run.status !== "stopping" && (signal || code !== 0)) {
          this.message = `Emulator ${name} exited ${signal ? `with signal ${signal}` : `with code ${code}`}.`;
        }
        this.changed();
      });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", () => reject(new Error(`Could not start emulator ${name}.`)));
      }).catch((error) => {
        this.closeLaunchReport(run);
        if (this.owned.get(name) === run) this.owned.delete(name);
        this.message = error.message;
        this.changed();
        throw error;
      });
      this.message = undefined;
      this.changed();
      return run.runID;
    } finally {
      if (!retained) report?.close();
      this.starting.delete(name);
    }
  }

  stop(runID: string) {
    const run = [...this.owned.values()].find((item) => item.runID === runID);
    if (!run || run.status !== "running") throw new Error("The owned emulator changed. Refresh its status.");
    if (!run.child.kill("SIGTERM")) throw new Error("Could not stop the owned emulator.");
    run.status = "stopping";
    this.closeLaunchReport(run);
    this.changed();
  }

  async shutdown() {
    this.closed = true;
    this.reportAbort.abort();
    if (this.external) this.releaseExternal(this.external);
    const runs = [...this.owned.values()];
    for (const run of runs) this.closeLaunchReport(run);
    await Promise.all(runs.map((run) => new Promise<void>((resolve) => {
      if (run.child.exitCode !== null || run.child.signalCode !== null) return resolve();
      const timer = setTimeout(resolve, 2000);
      run.child.once("exit", () => { clearTimeout(timer); resolve(); });
      run.child.kill("SIGTERM");
    })));
  }
}
