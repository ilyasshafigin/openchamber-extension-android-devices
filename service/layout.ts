export function elementPoint(layout: unknown, input: { by: "text" | "resource-id"; value: string }, geometry: { inputWidth: number; inputHeight: number }) {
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

export function simulatorLayout(stdout: string) {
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
