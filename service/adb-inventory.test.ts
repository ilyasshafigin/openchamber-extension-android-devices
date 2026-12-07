import { expect, test } from "bun:test";
import { parseAdbInventory, parseMirrorDevices, simulatorTransport } from "./adb-inventory";

test("mirror and discovery retain their distinct row and field projections", () => {
  const output = [
    "List of devices attached",
    "* daemon started successfully",
    "  List of devices attached",
    "  indented device model:Indented transport_id:6",
    "phone device model:Pixel_8 transport_id:01 transport_id:7 transport_id:8",
    "phone unauthorized transport_id:9",
    "plain device",
    "odd device model:Two_Words transport_id:0",
    "sim device device:simulator product:simulator_future model:Other_Name transport_id:10",
    "trailing device   ",
    "",
  ].join("\r\n");
  expect(parseMirrorDevices(output)).toEqual([
    { serial: "phone", label: "Pixel 8 (phone)", transportID: "7", fields: ["model:Pixel_8", "transport_id:01", "transport_id:7", "transport_id:8"] },
    { serial: "plain", label: "plain", transportID: null, fields: [] },
    { serial: "odd", label: "Two Words (odd)", transportID: null, fields: ["model:Two_Words", "transport_id:0"] },
    { serial: "sim", label: "Android Simulator (sim)", transportID: "10", fields: ["device:simulator", "product:simulator_future", "model:Other_Name", "transport_id:10"] },
    { serial: "trailing", label: "trailing", transportID: null, fields: [""] },
  ]);
  expect(parseAdbInventory(output)).toEqual([
    { serial: "List", status: "of", fields: ["devices", "attached"], transportID: undefined },
    { serial: "indented", status: "device", fields: ["model:Indented", "transport_id:6"], transportID: "6" },
    { serial: "phone", status: "device", fields: ["model:Pixel_8", "transport_id:01", "transport_id:7", "transport_id:8"], transportID: "7" },
    { serial: "phone", status: "unauthorized", fields: ["transport_id:9"], transportID: "9" },
    { serial: "plain", status: "device", fields: [], transportID: undefined },
    { serial: "odd", status: "device", fields: ["model:Two_Words", "transport_id:0"], transportID: undefined },
    { serial: "sim", status: "device", fields: ["device:simulator", "product:simulator_future", "model:Other_Name", "transport_id:10"], transportID: "10" },
    { serial: "trailing", status: "device", fields: [], transportID: undefined },
  ]);
});

test("simulator transport rejects ambiguous serials and transport IDs and non-device status", () => {
  const records = parseAdbInventory([
    "unique device transport_id:1",
    "duplicate device transport_id:2",
    "duplicate unauthorized transport_id:3",
    "shared device transport_id:4",
    "other offline transport_id:4",
    "unauthorized unauthorized transport_id:5",
    "missing device transport_id:0006",
  ].join("\n"));
  expect(simulatorTransport(records, "unique")).toBe(records[0]);
  for (const serial of ["duplicate", "shared", "other", "unauthorized", "missing", "absent"]) {
    expect(simulatorTransport(records, serial)).toBeNull();
  }
});
