import { expect, test } from "bun:test";
import { chmod, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { SimulatorControl } from "./simulator-control";
import { startSimulatorRecording } from "./simulator-recording";

const mp4 = Buffer.from("000000186674797069736f6d0000020069736f6d61766331000000086d646174", "hex");
type Command = { id: string; op: "status" | "start" | "stop"; path: string };
async function fixture(handler: (command: Command, fixture: {
  stdout: PassThrough; reply: (id: string, result: object) => void; directory: string;
}) => void | Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "device-simulator-recorder-"));
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const cancel = new AbortController();
  const control = new SimulatorControl(stdout, stdin, cancel.signal);
  const operations: string[] = [];
  let disabled = 0;
  let live = true;
  const reply = (id: string, result: object) => stdout.write(`${JSON.stringify({ id, ok: true, result })}\n`);
  stdin.on("data", (data) => {
    const command = JSON.parse(data.toString()) as Command;
    operations.push(command.op);
    void handler(command, { stdout, reply, directory });
  });
  const recording = startSimulatorRecording(control, directory, () => true, async () => live, () => { disabled++; });
  const close = async () => {
    cancel.abort();
    await recording.cancel();
    await rm(directory, { recursive: true, force: true });
  };
  return { recording, stdout, operations, directory, close, reply, disableCount: () => disabled, loseBinding: () => { live = false; } };
}

test("a timed-out native start never stops or publishes on a late matching reply", async () => {
  let late: Command | undefined;
  const run = await fixture(async (command, { reply }) => {
    if (command.op === "status") reply(command.id, { state: "idle" });
    else if (command.op === "start") {
      await writeFile(command.path, mp4);
      late = command;
    }
  });
  try {
    expect((await run.recording.ready).status).toBe(502);
    expect(run.disableCount()).toBeGreaterThan(0);
    expect(await run.recording.cancel()).toHaveProperty("message");
    expect(late).toBeDefined();
    if (late) {
      run.reply(late.id, { state: "recording", path: late.path, format: "mp4" });
      run.stdout.write(`${JSON.stringify({ event: "screenrecord", state: "stopped", path: late.path, format: "mp4" })}\n`);
    }
    expect(run.operations).toEqual(["status", "start"]);
    expect(await readdir(run.directory)).toEqual([]);
  } finally { await run.close(); }
}, 8_000);

test("native finish never stops a competing recorder", async () => {
  let started = false;
  const run = await fixture(async (command, { reply }) => {
    if (command.op === "status") reply(command.id, started
      ? { state: "recording", format: "mp4", path: "/private/other.mp4" } : { state: "idle" });
    else if (command.op === "start") {
      started = true;
      await writeFile(command.path, mp4);
      reply(command.id, { state: "recording", path: command.path, format: "mp4" });
    }
  });
  try {
    expect((await run.recording.ready).status).toBe(200);
    run.recording.acknowledge();
    expect(await run.recording.finish()).toHaveProperty("message");
    expect(run.operations).toEqual(["status", "start", "status"]);
    expect(await readdir(run.directory)).toEqual([]);
  } finally { await run.close(); }
});

test("a matching event racing an explicitly rejected stop publishes once", async () => {
  let path = "";
  const run = await fixture(async (command, { reply, stdout }) => {
    if (command.op === "status") reply(command.id, path ? { state: "recording", path, format: "mp4" } : { state: "idle" });
    else if (command.op === "start") {
      path = command.path;
      await writeFile(path, mp4);
      reply(command.id, { state: "recording", path, format: "mp4" });
    } else {
      const event = JSON.stringify({ event: "screenrecord", state: "stopped", path, format: "mp4" });
      stdout.write(`${JSON.stringify({ id: command.id, ok: false, error: "already stopped" })}\n${event}\n${event}\n`);
    }
  });
  try {
    expect((await run.recording.ready).status).toBe(200);
    run.recording.acknowledge();
    const result = await run.recording.finish();
    expect(result).toHaveProperty("path");
    expect(await run.recording.finish()).toEqual(result);
    expect(await readdir(run.directory)).toHaveLength(1);
    expect(run.disableCount()).toBe(0);
  } finally { await run.close(); }
});

for (const response of ["idle", "stop rejected"] as const) {
  test(`a matching delayed completion after ${response} publishes once with mode 0600`, async () => {
    let path = "";
    let publishedMode: number | undefined;
    const run = await fixture(async (command, { stdout, reply }) => {
      const delayedEvent = () => setTimeout(() => {
        stdout.write(`${JSON.stringify({ event: "screenrecord", state: "stopped", path, format: "mp4" })}\n`);
      }, 25);
      if (command.op === "status") {
        if (!path || response === "idle") {
          reply(command.id, { state: "idle" });
          if (path) delayedEvent();
        } else reply(command.id, { state: "recording", path, format: "mp4" });
      } else if (command.op === "start") {
        path = command.path;
        await writeFile(path, mp4);
        await chmod(path, 0o644);
        reply(command.id, { state: "recording", path, format: "mp4" });
      } else {
        stdout.write(`${JSON.stringify({ id: command.id, ok: false, error: "already stopped" })}\n`);
        delayedEvent();
      }
    });
    try {
      expect((await run.recording.ready).status).toBe(200);
      expect((await stat(path)).mode & 0o777).toBe(0o644);
      run.recording.acknowledge();
      const result = await run.recording.finish();
      if ("path" in result) publishedMode = (await stat(result.path)).mode & 0o777;
      expect(publishedMode).toBe(0o600);
      expect(await run.recording.finish()).toEqual(result);
      expect(await readdir(run.directory)).toHaveLength(1);
      expect(run.operations).toEqual(response === "idle" ? ["status", "start", "status"] : ["status", "start", "status", "stop"]);
      expect(run.disableCount()).toBe(0);
    } finally { await run.close(); }
  });
}

test("idle without a matching successful completion never publishes", async () => {
  for (const completion of ["foreign", "failed", "closed", "cancelled"] as const) {
    let path = "";
    let cancelRecording = () => {};
    const run = await fixture(async (command, { stdout, reply }) => {
      if (command.op === "status") {
        reply(command.id, { state: "idle" });
        if (path) setTimeout(() => {
          if (completion === "closed") return stdout.end();
          if (completion === "cancelled") cancelRecording();
          stdout.write(`${JSON.stringify({
            event: "screenrecord", state: completion === "failed" ? "failed" : "stopped",
            path: completion === "foreign" ? "/elsewhere.mp4" : path, format: "mp4",
          })}\n`);
        }, 25);
      } else if (command.op === "start") {
        path = command.path;
        await writeFile(path, mp4);
        reply(command.id, { state: "recording", path, format: "mp4" });
      }
    });
    try {
      cancelRecording = () => { void run.recording.cancel(); };
      expect((await run.recording.ready).status).toBe(200);
      run.recording.acknowledge();
      expect(await run.recording.finish()).toHaveProperty("message");
      expect(await readdir(run.directory)).toEqual([]);
      expect(run.operations).toEqual(["status", "start", "status"]);
    } finally { await run.close(); }
  }
});

test("native completion fails closed on symlink output or lost binding without stopping", async () => {
  for (const loseBinding of [false, true]) {
    let path = "";
    const run = await fixture(async (command, { directory, reply }) => {
      if (command.op === "status") reply(command.id, { state: "idle" });
      else if (command.op === "start") {
        path = command.path;
        const other = join(directory, "other.mp4");
        await writeFile(other, mp4);
        if (loseBinding) await writeFile(path, mp4);
        else await symlink(other, path);
        reply(command.id, { state: "recording", path, format: "mp4" });
      }
    });
    try {
      expect((await run.recording.ready).status).toBe(200);
      if (loseBinding) run.loseBinding();
      run.recording.acknowledge();
      run.stdout.write(`${JSON.stringify({ event: "screenrecord", state: "stopped", path, format: "mp4" })}\n`);
      expect(await run.recording.done).toHaveProperty("message");
      expect(await readdir(run.directory)).toEqual(["other.mp4"]);
      expect(run.operations).toEqual(["status", "start"]);
    } finally { await run.close(); }
  }
});
