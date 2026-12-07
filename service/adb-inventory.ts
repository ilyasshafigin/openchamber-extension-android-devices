import { execFile } from "node:child_process";

export type MirrorDeviceRecord = { serial: string; label: string; transportID: string | null; fields: string[] };

export function parseMirrorDevices(stdout: string): MirrorDeviceRecord[] {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^(\S+)\s+device(?:\s+(.*))?$/);
    if (!match) return [];
    const model = isStandaloneSimulator(match[2]?.split(/\s+/) ?? []) ? "Android Simulator" :
      match[2]?.match(/(?:^|\s)model:(\S+)/)?.[1]?.replace(/_/g, " ");
    const transportID = match[2]?.match(/(?:^|\s)transport_id:([1-9][0-9]{0,18})(?=\s|$)/)?.[1] ?? null;
    return [{ serial: match[1], label: model ? `${model} (${match[1]})` : match[1], transportID, fields: match[2]?.split(/\s+/) ?? [] }];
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
  return parseAdbInventory(stdout);
}

export function parseAdbInventory(stdout: string) {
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

export const isStandaloneSimulator = (fields: string[]) =>
  fields.includes("device:simulator") && fields.some((field) => /^product:simulator_.+/.test(field));
