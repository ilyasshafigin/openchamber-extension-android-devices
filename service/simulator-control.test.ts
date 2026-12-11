import { expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { isScreenrecordStatus, SimulatorControl } from "./simulator-control";

const status = { cmd: "screenrecord", op: "status" } as const;

function channel(discardPartialLine = false) {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const cancel = new AbortController();
  const sent: (typeof status & { id: string })[] = [];
  stdin.on("data", (line) => sent.push(JSON.parse(line.toString())));
  const control = new SimulatorControl(stdout, stdin, cancel.signal, discardPartialLine);
  const reply = (value: object) => stdout.write(`${JSON.stringify(value)}\n`);
  return { stdout, stdin, cancel, sent, control, reply };
}

test("correlates fragmented Simulator control replies out of order, without interpreting events", async () => {
  const { stdout, cancel, sent, control, reply } = channel(true);
  try {
    const first = control.request(status);
    const second = control.request(status);
    const [a, b] = sent;
    expect(a).toMatchObject(status);
    expect(a.id).toStartWith("android-devices-");
    expect(a.id).not.toBe(b.id);
    reply({ id: a.id, ok: true, result: "discard startup's partial line even if it looks like a reply" });
    reply({ id: "_adb_1", ok: true, result: "unrelated" });
    reply({ event: "screenrecord", id: a.id, ok: true, result: "not a reply" });
    const data = Buffer.from(`${JSON.stringify({ id: b.id, ok: true, result: "запись" })}\r\n`);
    const split = data.indexOf(Buffer.from("з")) + 1;
    stdout.write(data.subarray(0, split));
    stdout.write(data.subarray(split));
    expect(await second).toBe("запись");
    reply({ id: a.id, ok: true, result: { state: "idle" } });
    expect(await first).toEqual({ state: "idle" });
  } finally { cancel.abort(); }
});

test("an oversized control line is discarded before parsing and does not consume the following reply", async () => {
  const { stdout, cancel, sent, control, reply } = channel();
  try {
    const waiting = control.request(status);
    stdout.write(JSON.stringify({ id: sent[0].id, ok: true, result: "oversized" }));
    const padding = Buffer.alloc(256 * 1024, 0x20);
    for (let i = 0; i < 5; i++) stdout.write(padding);
    stdout.write("\n");
    reply({ id: sent[0].id, ok: true, result: { state: "recording" } });
    expect(await waiting).toEqual({ state: "recording" });
  } finally { cancel.abort(); }
});

test("times out missing replies, hides raw errors, and rejects closed or aborted requests", async () => {
  const { stdout, sent, control, reply } = channel();
  await expect(control.request(status, 10)).rejects.toThrow("timed out");
  const next = control.request(status);
  reply({ id: sent[0].id, ok: true, result: "late" });
  reply({ id: sent[1].id, ok: false, error: "/private/path" });
  await expect(next).rejects.toThrow(/^Android Simulator control request failed\.$/);
  const pending = control.request(status);
  stdout.end();
  await expect(pending).rejects.toThrow("closed");
  await expect(control.request(status)).rejects.toThrow("unavailable");
  const other = channel();
  const aborted = other.control.request(status);
  expect(other.sent[0].id).not.toBe(sent[0].id);
  other.cancel.abort();
  await expect(aborted).rejects.toThrow("closed");
});

test("only the exact idle or recording result states establish support", () => {
  for (const state of ["idle", "recording"]) expect(isScreenrecordStatus({ state })).toBe(true);
  for (const result of [undefined, null, "idle", {}, { state: "Recording" }, { state: "stopped" }]) {
    expect(isScreenrecordStatus(result)).toBe(false);
  }
});
