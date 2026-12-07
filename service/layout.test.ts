import { describe, expect, test } from "bun:test";
import { elementPoint, simulatorLayout } from "./layout";

describe("simulatorLayout", () => {
  test("converts node fields and flags to a flat layout", () => {
    expect(simulatorLayout(JSON.stringify({ nodes: [
      { cls: "Button", text: "OK", resourceId: "app:id/ok", desc: "Confirm",
        bounds: [1, 2, 100, 200], flags: ["clickable", "longClickable", "editable", "focused", "other"] },
      { cls: "View", bounds: [0, 0, 16384, 16384] },
    ] }))).toEqual([
      { class: "Button", text: "OK", "resource-id": "app:id/ok", "content-desc": "Confirm",
        bounds: "[1,2][100,200]", interactions: ["CLICKABLE", "LONG_CLICKABLE", "EDITABLE"], state: ["FOCUSED"] },
      { class: "View", bounds: "[0,0][16384,16384]", interactions: [], state: [] },
    ]);
  });

  test("rejects invalid JSON, layout and node values", () => {
    expect(() => simulatorLayout("{")).toThrow();
    for (const value of [null, [], {}, { nodes: Array(10001).fill(null) }]) {
      expect(() => simulatorLayout(JSON.stringify(value))).toThrow("Invalid layout");
    }
    for (const node of [null, [], { cls: 1, bounds: [0, 0, 1, 1] },
      { cls: "View", text: null, bounds: [0, 0, 1, 1] },
      { cls: "View", bounds: [0, 0, 1.5, 1] },
      { cls: "View", bounds: [0, 0, 16385, 1] },
      { cls: "View", bounds: [0, 0, 1, 1], flags: [1] }]) {
      expect(() => simulatorLayout(JSON.stringify({ nodes: [node] }))).toThrow("Invalid node");
    }
  });
});

describe("elementPoint", () => {
  const geometry = { inputWidth: 100, inputHeight: 200 };
  const selector = { by: "text" as const, value: "OK" };
  const node = { text: "OK", "resource-id": "app:id/ok", bounds: "[1,2][100,200]", interactions: ["CLICKABLE"] };
  const invalid = { status: 502, message: "Android CLI did not return a valid flat layout." };
  const unavailable = { status: 422, message: "The matching element cannot be tapped." };

  test("uses exact selectors and input geometry to find the center", () => {
    expect(elementPoint([node], selector, geometry)).toEqual({ point: ["50", "101"] });
    expect(elementPoint([node], { by: "resource-id", value: "app:id/ok" }, geometry)).toEqual({ point: ["50", "101"] });
    expect(elementPoint([node], { by: "text", value: "ok" }, geometry))
      .toEqual({ status: 422, message: "No visible element matches the selector." });
  });

  test("excludes hidden and off-screen nodes and rejects ambiguous matches", () => {
    expect(elementPoint([{ ...node, hidden: true }, { ...node, "off-screen": true }], selector, geometry))
      .toEqual({ status: 422, message: "No visible element matches the selector." });
    expect(elementPoint([node, { ...node, hidden: true }], selector, geometry)).toEqual({ point: ["50", "101"] });
    expect(elementPoint([node, node], selector, geometry))
      .toEqual({ status: 422, message: "More than one visible element matches the selector." });
  });

  test("validates the entire flat layout and matching interactions", () => {
    for (const layout of [null, [null], [node, { children: [{}] }], [{ ...node, hidden: "true" }],
      [{ ...node, text: 1 }], [{ ...node, interactions: ["CLICKABLE", 1] }]]) {
      expect(elementPoint(layout, selector, geometry)).toEqual(invalid);
    }
  });

  test("rejects non-clickable, malformed, empty and out-of-bounds rectangles", () => {
    for (const candidate of [
      { ...node, interactions: [] }, { ...node, bounds: "[1,2][100,200]x" },
      { ...node, bounds: "[1,2][1,200]" }, { ...node, bounds: "[1,2][101,200]" },
      { ...node, bounds: "[1,2][100,201]" },
    ]) {
      expect(elementPoint([candidate], selector, geometry)).toEqual(unavailable);
    }
  });
});
