import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installApkOnAvd, resolveInstallTarget, validAvdName } from "./install";

const dir = mkdtempSync(join(tmpdir(), "install-test-"));
const originalPath = process.env.PATH;
const config = join(dir, "config");
const log = join(dir, "log");
const count = join(dir, "count");
const device = "emulator-5554 device product:sdk model:Pixel transport_id:1";
const target = { avd: "Pixel_8", serial: "emulator-5554", transportID: "1" };

function setup(options: object = {}) {
  writeFileSync(config, JSON.stringify({ inventories: [device], names: { "1": "Pixel_8" }, user: "0", output: "Success", ...options }));
  writeFileSync(log, "");
  writeFileSync(count, "0");
}
function calls(): string[][] {
  return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

beforeAll(() => {
  writeFileSync(join(dir, "adb"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(config)}, "utf8"));
if (args[0] === "devices") {
  const n = Number(fs.readFileSync(${JSON.stringify(count)}, "utf8"));
  fs.writeFileSync(${JSON.stringify(count)}, String(n + 1));
  console.log("List of devices attached\\n" + cfg.inventories[Math.min(n, cfg.inventories.length - 1)]);
} else if (args[2] === "shell" && args[3] === "getprop") {
  if (!(args[1] in cfg.names)) process.exit(1);
  console.log(cfg.names[args[1]]);
} else if (args[2] === "shell" && args[3] === "am") console.log(cfg.user);
else if (args[2] === "install") {
  console.log(cfg.output);
  if (cfg.failInstall) process.exit(1);
} else process.exit(1);
`, { mode: 0o755 });
  process.env.PATH = `${dir}:${originalPath}`;
});
beforeEach(() => setup());
afterAll(() => {
  process.env.PATH = originalPath;
  rmSync(dir, { recursive: true, force: true });
});

test("resolves only unique local ordinary AVD transports without probing physical or preview devices", async () => {
  setup({ inventories: [[device, "phone device usb:1 transport_id:2",
    "emulator-5556 device usb:2 transport_id:3",
    "emulator-5558 device product:simulator_future model:Future_Model device:simulator transport_id:4",
    "emulator-5560 offline transport_id:5",
    "emulator-5562 device device:simulator transport_id:6",
    "emulator-5564 device model:Compose_Preview_Simulator transport_id:7"].join("\n")] });
  expect(await resolveInstallTarget("Pixel_8")).toEqual(target);
  expect(calls()).toEqual([["devices", "-l"], ["-t", "1", "shell", "getprop", "ro.boot.qemu.avd_name"]]);
  expect(validAvdName("Pixel_8")).toBe(true);
  expect(validAvdName("Pixel_8\n")).toBe(false);
  expect(validAvdName("../Pixel")).toBe(false);
  expect(validAvdName(null)).toBe(false);
});

test("rejects ambiguous names, duplicate serials and transports", async () => {
  setup({ inventories: [device + "\nemulator-5556 device transport_id:2"], names: { "1": "Pixel_8", "2": "Pixel_8" } });
  await expect(resolveInstallTarget("Pixel_8")).rejects.toThrow();
  setup({ inventories: [device + "\nemulator-5556 device transport_id:1"] });
  await expect(resolveInstallTarget("Pixel_8")).rejects.toThrow();
  setup({ inventories: [device + "\n" + device] });
  await expect(resolveInstallTarget("Pixel_8")).rejects.toThrow();
});

test("rechecks transport before effect and refuses forged target before user probe", async () => {
  setup({ inventories: [device, "emulator-5554 device transport_id:2"], names: { "1": "Pixel_8", "2": "Pixel_8" } });
  await expect(installApkOnAvd(target, "/staged.apk", () => true)).rejects.toThrow();
  expect(calls().some((args) => args.includes("install"))).toBe(false);
  setup();
  await expect(installApkOnAvd({ ...target, transportID: "99" }, "/staged.apk", () => true)).rejects.toThrow();
  expect(calls().some((args) => args.includes("am"))).toBe(false);
});

test("requires user 0, permission and cancellation before install", async () => {
  setup({ user: "10" });
  await expect(installApkOnAvd(target, "/staged.apk", () => true)).rejects.toThrow();
  setup();
  await expect(installApkOnAvd(target, "/staged.apk", () => false)).rejects.toThrow();
  expect(calls().some((args) => args.includes("install"))).toBe(false);
  setup();
  const abort = new AbortController();
  await expect(installApkOnAvd(target, "/staged.apk", () => { abort.abort(); return true; }, abort.signal)).rejects.toThrow();
  expect(calls().some((args) => args.includes("install"))).toBe(false);
  abort.abort();
  await expect(resolveInstallTarget("Pixel_8", abort.signal)).rejects.toThrow();
});

test("uses fixed arguments and never retries a failed install", async () => {
  setup({ output: "Performing Streamed Install\nSuccess" });
  await installApkOnAvd(target, "/staged path/app.apk", () => true);
  expect(calls().filter((args) => args.includes("install"))).toEqual([
    ["-t", "1", "install", "--no-incremental", "-R", "--user", "0", "/staged path/app.apk"],
  ]);
  expect(calls().slice(-2)[0]).toEqual(["-t", "1", "shell", "am", "get-current-user"]);
  setup({ output: "Performing Push Install\r\nSuccess" });
  await installApkOnAvd(target, "/staged.apk", () => true);
  expect(calls().filter((args) => args.includes("install"))).toHaveLength(1);
  setup();
  await installApkOnAvd(target, "/staged.apk", () => true);
  setup({ failInstall: true, output: "secret /staged.apk" });
  await expect(installApkOnAvd(target, "/staged.apk", () => true)).rejects.toThrow("Could not install the APK on the virtual device.");
  expect(calls().filter((args) => args.includes("install"))).toHaveLength(1);
  setup({ output: "Success\nFailure" });
  await expect(installApkOnAvd(target, "/staged.apk", () => true)).rejects.toThrow();
  setup({ output: "Performing Streamed Install\nNot Success" });
  await expect(installApkOnAvd(target, "/staged.apk", () => true)).rejects.toThrow();
  expect(calls().filter((args) => args.includes("install"))).toHaveLength(1);
  setup({ output: "Unexpected\nSuccess" });
  await expect(installApkOnAvd(target, "/staged.apk", () => true)).rejects.toThrow();
  expect(calls().filter((args) => args.includes("install"))).toHaveLength(1);
});
