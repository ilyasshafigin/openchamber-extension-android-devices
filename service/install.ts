import { execFile } from "node:child_process";
import { adbInventory, childEnvironment, isStandaloneSimulator, simulatorTransport } from "./adb-inventory";

export type InstallTarget = { avd: string; serial: string; transportID: string };

export function validAvdName(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,128}(?![\s\S])/.test(value);
}

function adb(args: string[], signal?: AbortSignal, timeout = 5000): Promise<string> {
  if (signal?.aborted) return Promise.reject(new Error("The operation was cancelled."));
  return new Promise((resolve, reject) => {
    execFile("adb", args, { signal, timeout, maxBuffer: 1024 * 1024, env: childEnvironment() },
      (error, stdout) => error ? reject(new Error("ADB operation failed.")) : resolve(stdout));
  });
}

function singleLine(output: string): string | null {
  const trimmed = output.trim();
  return trimmed && !/[\r\n]/.test(trimmed) ? trimmed : null;
}

export async function resolveInstallTarget(avd: string, signal?: AbortSignal): Promise<InstallTarget> {
  if (!validAvdName(avd)) throw new Error("Invalid virtual device name.");
  try {
    const records = await adbInventory(signal);
    const candidates = records.filter((record) =>
      /^emulator-[0-9]+$/.test(record.serial) &&
      simulatorTransport(records, record.serial) === record &&
      record.fields.filter((field) => field.startsWith("transport_id:")).length === 1 &&
      records.filter((other) => other.fields.includes(`transport_id:${record.transportID}`)).length === 1 &&
      !isStandaloneSimulator(record.fields) &&
      !record.fields.some((field) => field.startsWith("usb:") ||
        field === "model:Compose_Preview_Simulator" || field === "device:simulator"));
    const matches: InstallTarget[] = [];
    for (const candidate of candidates) {
      const name = singleLine(await adb(["-t", candidate.transportID!, "shell", "getprop", "ro.boot.qemu.avd_name"], signal));
      if (name === avd) matches.push({ avd, serial: candidate.serial, transportID: candidate.transportID! });
    }
    if (matches.length !== 1) throw new Error();
    return matches[0];
  } catch {
    throw new Error("Could not identify a unique ready virtual device.");
  }
}

export async function installApkOnAvd(
  target: InstallTarget, apk: string, allowed: () => boolean, signal?: AbortSignal,
): Promise<void> {
  try {
    const initial = await resolveInstallTarget(target.avd, signal);
    if (initial.serial !== target.serial || initial.transportID !== target.transportID) throw new Error();
    const current = await resolveInstallTarget(target.avd, signal);
    if (current.serial !== target.serial || current.transportID !== target.transportID) throw new Error();
    const user = singleLine(await adb(["-t", current.transportID, "shell", "am", "get-current-user"], signal));
    if (user !== "0") throw new Error();
    if (signal?.aborted || !allowed() || signal?.aborted) throw new Error();
    const output = await adb(["-t", current.transportID, "install", "--no-incremental", "-R", "--user", "0", apk], signal, 90_000);
    if (!/^(?:Performing (?:Streamed|Push) Install\r?\n)?Success(?:\r?\n)?(?![\s\S])/.test(output)) throw new Error();
  } catch {
    throw new Error("Could not install the APK on the virtual device.");
  }
}
