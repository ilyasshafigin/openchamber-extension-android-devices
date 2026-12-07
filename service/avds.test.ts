import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Avds } from "./avds";

const dir = mkdtempSync(join(tmpdir(), "avds-test-"));
const originalPath = process.env.PATH;
const log = join(dir, "log");
const adbLog = join(dir, "adb-log");
const inventory = join(dir, "inventory");
const responses = join(dir, "responses");
let events = 0;
let avds: Avds;
beforeAll(() => {
  writeFileSync(join(dir, "emulator"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "-list-avds") console.log("Pixel_8\\nSecond\\nClean\\nFailing");
else if (args[1] === "Clean") process.exit(0);
else if (args[1] === "Failing") process.exit(7);
else if (args[0] === "-avd") { process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 1000); }
`, { mode: 0o755 });
  writeFileSync(inventory, "List of devices attached\n");
  writeFileSync(responses, "{}");
  writeFileSync(join(dir, "adb"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(adbLog)}, JSON.stringify(args) + "\\n");
if (args[0] === "devices") process.stdout.write(fs.readFileSync(${JSON.stringify(inventory)}, "utf8"));
else if (args[0] === "-t" && args.slice(2).join(" ") === "shell getprop ro.boot.qemu.avd_name") {
  const value = JSON.parse(fs.readFileSync(${JSON.stringify(responses)}, "utf8"))[args[1]];
  if (value === null || value === undefined) process.exit(1);
  process.stdout.write(value);
} else process.exit(1);
`, { mode: 0o755 });
  process.env.PATH = `${dir}:${originalPath}`;
  avds = new Avds(() => { events++; });
});
afterAll(async () => {
  await avds.shutdown();
  process.env.PATH = originalPath;
  rmSync(dir, { recursive: true, force: true });
});
async function waitIdle(name: string) {
  for (let i = 0; i < 100; i++) {
    if ((await avds.list()).devices.find((device) => device.name === name)?.status === "idle") return;
    await Bun.sleep(10);
  }
  throw new Error("Emulator did not exit");
}
test("discovery, headless launch, owned stop and stale run protection", async () => {
  expect((await avds.list()).devices.map((device) => device.name)).toEqual(["Pixel_8", "Second", "Clean", "Failing"]);
  await expect(avds.start("Pixel_8; touch file")).rejects.toThrow("not found");
  const first = await avds.start("Pixel_8");
  const second = await avds.start("Second");
  expect(first).not.toBe(second);
  await expect(avds.start("Pixel_8")).rejects.toThrow("already running");
  // Allow the fake child to write its arguments after the spawn event.
  for (let i = 0; i < 100 && !readFileSync(log, "utf8").includes('"Second"'); i++) await Bun.sleep(10);
  const commands = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(commands.filter((args) => args[0] === "-avd")).toEqual([
    ["-avd", "Pixel_8", "-no-window"], ["-avd", "Second", "-no-window"],
  ]);
  expect((await avds.list()).devices).toEqual([
    { name: "Pixel_8", runID: first, status: "running", serial: null, transportID: null },
    { name: "Second", runID: second, status: "running", serial: null, transportID: null },
    { name: "Clean", runID: null, status: "idle", serial: null, transportID: null },
    { name: "Failing", runID: null, status: "idle", serial: null, transportID: null },
  ]);
  expect(() => avds.stop("external-or-stale")).toThrow("changed");
  avds.stop(first);
  await waitIdle("Pixel_8");
  const replacement = await avds.start("Pixel_8");
  expect(replacement).not.toBe(first);
  expect(() => avds.stop(first)).toThrow("changed");
  expect((await avds.list()).devices[0].runID).toBe(replacement);
  expect(events).toBeGreaterThanOrEqual(5);
  avds.stop(replacement);
  avds.stop(second);
  await waitIdle("Pixel_8");
  await waitIdle("Second");
});
test("clean process exit removes the owned handle without an error", async () => {
  const run = await avds.start("Clean");
  await waitIdle("Clean");
  const state = await avds.list();
  expect(state.message).toBeUndefined();
  expect(state.devices.find((device) => device.name === "Clean")).toEqual({ name: "Clean", runID: null, status: "idle", serial: null, transportID: null });
  expect(() => avds.stop(run)).toThrow("changed");
});
test("unexpected process exit is reported and no longer stoppable", async () => {
  const run = await avds.start("Failing");
  await waitIdle("Failing");
  expect((await avds.list()).message).toContain("exited with code 7");
  expect(() => avds.stop(run)).toThrow("changed");
});
test("connected AVD mapping is independent of ownership and rejects ambiguity and invalid transports", async () => {
  const run = await avds.start("Pixel_8");
  writeFileSync(inventory, `List of devices attached
emulator-5554 device model:Pixel transport_id:1
emulator-5556 device model:Pixel transport_id:2
emulator-5558 device transport_id:3
emulator-5560 device transport_id:4
emulator-5562 device transport_id:5
emulator-5564 offline transport_id:6
emulator-5566 device product:simulator_phone model:Compose_Preview_Simulator device:simulator transport_id:7
emulator-5568 device transport_id:8
emulator-5568 device transport_id:9
emulator-5570 device transport_id:10
emulator-5572 device transport_id:10
emulator-5574 device transport_id:12
 emulator-5576 device product:simulator_future model:Future_Model device:simulator transport_id:13
 emulator-5578 device transport_id:14 transport_id:15
 emulator-5580 device
 emulator-5582 device usb:fixture transport_id:16
physical device transport_id:11
`);
  writeFileSync(responses, JSON.stringify({
    "1": "Second\r\n",
    "2": "Pixel_8\n",
    "3": "Clean\n",
    "4": "Clean\n",
    "5": "Failing\nOK\n",
    "12": "Unknown\n",
    "16": "Failing",
  }));
  writeFileSync(adbLog, "");
  const state = await avds.list();
  expect(state.devices).toEqual([
    { name: "Pixel_8", runID: run, status: "running", serial: "emulator-5556", transportID: "2" },
    { name: "Second", runID: null, status: "idle", serial: "emulator-5554", transportID: "1",
      ...((process.platform === "darwin" || process.platform === "linux") &&
        ["ADB_SERVER_SOCKET", "ANDROID_ADB_SERVER_ADDRESS", "ANDROID_ADB_SERVER_PORT", "ADB_SERVER_PORT", "ADB_SERVER_HOST"]
          .every((key) => process.env[key] === undefined) ? { externalStopTransportID: "1" } : {}) },
    { name: "Clean", runID: null, status: "idle", serial: null, transportID: null },
    { name: "Failing", runID: null, status: "idle", serial: "emulator-5582", transportID: "16" },
  ]);
  const commands = readFileSync(adbLog, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(commands.filter((args) => args[0] !== "devices").sort()).toEqual(
    ["1", "12", "16", "2", "3", "4", "5"].map((id) => ["-t", id, "shell", "getprop", "ro.boot.qemu.avd_name"]));
  expect(await avds.ready(run)).toEqual({ name: "Pixel_8", serial: "emulator-5556", transportID: "2" });
  expect(() => avds.stop("emulator-5554")).toThrow("changed");
  avds.stop(run);
  writeFileSync(inventory, "List of devices attached\n");
  await waitIdle("Pixel_8");
});
test("discovery failure preserves owned stop handle", async () => {
  const run = await avds.start("Pixel_8");
  for (let i = 0; i < 100; i++) {
    const commands = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    if (commands.filter((args) => args[0] === "-avd" && args[1] === "Pixel_8").length === 4) break;
    await Bun.sleep(10);
  }
  writeFileSync(join(dir, "emulator"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const state = await avds.list();
  expect(state.message).toContain("Could not list");
  expect(state.devices).toEqual([{ name: "Pixel_8", runID: run, status: "running", serial: null, transportID: null }]);
  await expect(avds.start("Second")).rejects.toThrow("Could not list");
  avds.stop(run);
});
