import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { adbInventory, childEnvironment, isStandaloneSimulator, simulatorTransport } from "./controller";

type Owned = { name: string; runID: string; child: ChildProcess; status: "running" | "stopping" };
type Device = { name: string; runID: string | null; status: "idle" | "running" | "stopping"; serial: string | null };

async function connectedAvds(names: Set<string>) {
  const result = new Map<string, string[]>();
  try {
    const records = await adbInventory();
    const candidates = records.filter((record) =>
      /^emulator-[0-9]+$/.test(record.serial) &&
      simulatorTransport(records, record.serial) === record && !isStandaloneSimulator(record.fields));
    const found = await Promise.all(candidates.map(async ({ serial }) => {
      try {
        const output = await new Promise<string>((resolve, reject) => {
          execFile("adb", ["-s", serial, "emu", "avd", "name"],
            { env: childEnvironment(), timeout: 5000, maxBuffer: 4096 },
            (error, stdout) => error ? reject(error) : resolve(stdout));
        });
        const match = output.match(/^([^\r\n]+)(?:\r?\nOK)?(?:\r?\n)?(?![\s\S])/);
        return match && names.has(match[1]) ? { name: match[1], serial } : null;
      } catch { return null; }
    }));
    for (const item of found) {
      if (item) result.set(item.name, [...(result.get(item.name) ?? []), item.serial]);
    }
  } catch { /* ADB discovery is best-effort. */ }
  return result;
}

export class Avds {
  private owned = new Map<string, Owned>();
  private starting = new Set<string>();
  private closed = false;
  private message: string | undefined;

  constructor(private emit: () => void) {}

  private changed() { try { this.emit(); } catch { /* notification is best-effort */ } }

  private async discover() {
    const env = childEnvironment();
    const candidates = [...new Set([
      "emulator",
      ...[env.ANDROID_HOME, env.ANDROID_SDK_ROOT, join(homedir(), "Library", "Android", "sdk")]
        .filter((root): root is string => !!root).map((root) => join(root, "emulator", "emulator")),
    ])];
    for (const executable of candidates) {
      try {
        const output = await new Promise<string>((resolve, reject) => {
          execFile(executable, ["-list-avds"], { env, timeout: 5000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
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

  async list(): Promise<{ devices: Device[]; message?: string }> {
    let names: string[] = [];
    let message = this.message;
    try { names = (await this.discover()).names; }
    catch (error) { message = error instanceof Error ? error.message : "Could not list Android virtual devices."; }
    const all = new Set([...names, ...this.owned.keys()]);
    const connected = await connectedAvds(all);
    return { devices: [...all].map((name) => {
      const run = this.owned.get(name);
      const serials = connected.get(name);
      return { name, runID: run?.runID ?? null, status: run?.status ?? "idle", serial: serials?.length === 1 ? serials[0] : null };
    }), ...(message ? { message } : {}) };
  }

  isRunning(runID: string, name: string) {
    const run = this.owned.get(name);
    return !this.closed && run?.runID === runID && run.status === "running";
  }

  async ready(runID: string) {
    const run = [...this.owned.values()].find((item) => item.runID === runID && item.status === "running");
    if (!run || this.closed) return null;
    const serials = (await connectedAvds(new Set([run.name]))).get(run.name);
    return this.isRunning(runID, run.name) && serials?.length === 1
      ? { name: run.name, serial: serials[0] } : null;
  }

  async start(name: string) {
    if (this.closed) throw new Error("Android Devices is shutting down.");
    if (this.starting.has(name) || this.owned.has(name)) throw new Error("This virtual device is already running or starting in Android Devices.");
    this.starting.add(name);
    try {
      const { executable, names } = await this.discover();
      if (this.closed) throw new Error("Android Devices is shutting down.");
      if (!names.includes(name)) throw new Error("Virtual device not found. Refresh the list.");
      const child = spawn(executable, ["-avd", name, "-no-window"], { env: childEnvironment(), stdio: "ignore" });
      const run: Owned = { name, runID: randomUUID(), child, status: "running" };
      this.owned.set(name, run);
      child.once("exit", (code, signal) => {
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
        if (this.owned.get(name) === run) this.owned.delete(name);
        this.message = error.message;
        this.changed();
        throw error;
      });
      this.message = undefined;
      this.changed();
      return run.runID;
    } finally { this.starting.delete(name); }
  }

  stop(runID: string) {
    const run = [...this.owned.values()].find((item) => item.runID === runID);
    if (!run || run.status !== "running") throw new Error("The owned emulator changed. Refresh its status.");
    if (!run.child.kill("SIGTERM")) throw new Error("Could not stop the owned emulator.");
    run.status = "stopping";
    this.changed();
  }

  async shutdown() {
    this.closed = true;
    const runs = [...this.owned.values()];
    await Promise.all(runs.map((run) => new Promise<void>((resolve) => {
      if (run.child.exitCode !== null || run.child.signalCode !== null) return resolve();
      const timer = setTimeout(resolve, 2000);
      run.child.once("exit", () => { clearTimeout(timer); resolve(); });
      run.child.kill("SIGTERM");
    })));
  }
}
