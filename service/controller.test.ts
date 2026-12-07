import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirmSimulator, Controller } from "./controller";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
const modifiers = { alt: false, ctrl: false, meta: false, shift: false };
const pointer = (action: "down" | "move" | "up", x: number, y: number) =>
  ({ type: "pointer" as const, action, x, y, button: action === "move" ? -1 : 0, buttons: action === "up" ? 0 : 1, modifiers });

async function withOwnedTouch(
  testTouch: (context: {
    controller: Controller; send: (events: ReturnType<typeof pointer>[], viewer?: string, seq?: number) => Promise<number>;
    probe: (stderr: string, code: number) => void; replace: () => void; commands: () => string[][];
  }) => Promise<void>, rotation = false,
) {
  const stub = mkdtempSync(join(tmpdir(), "owned-touch-"));
  const originalPath = process.env.PATH;
  try {
    const inventory = join(stub, "inventory");
    const result = join(stub, "probe");
    const log = join(stub, "commands");
    const rotated = join(stub, "rotated");
    const initial = Buffer.from(png);
    if (rotation) { initial.writeUInt32BE(100, 16); initial.writeUInt32BE(200, 20); }
    const serial = "emulator-5566";
    const setTransport = (id: string) =>
      writeFileSync(inventory, `${serial} device product:simulator_wear model:Compose_Preview_Watch device:simulator transport_id:${id}\n`);
    const probe = (stderr: string, code: number) => writeFileSync(result, JSON.stringify({ stderr, code }));
    setTransport("17");
    probe("missing action\n", 1);
    writeFileSync(log, "");
    writeFileSync(join(stub, "adb"), `#!${process.execPath}
  const fs = require("node:fs");
  const args = process.argv.slice(2);
  if (args[0] === "devices") {
    process.stdout.write(fs.readFileSync(${JSON.stringify(inventory)}, "utf8"));
  } else if (args[0] === "-t" && args[1] === "17" && args.slice(2).join(" ") === "exec-out screencap -p") {
    const image = Buffer.from("${initial.toString("base64")}", "base64");
    if (fs.existsSync(${JSON.stringify(rotated)})) { image.writeUInt32BE(200, 16); image.writeUInt32BE(100, 20); }
    process.stdout.write(image);
  } else if (args[0] === "-t" && args[1] === "17" && args.slice(2).join(" ") === "shell wm size") {
    process.stdout.write("Physical size: 720x1280\\n");
  } else if (args.slice(2).join(" ") === "shell settings get system user_rotation") {
    if (${rotation}) process.stdout.write("0\\n");
  } else if (args.slice(2).join(" ") === "shell settings put system user_rotation 1") {
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
    fs.writeFileSync(${JSON.stringify(rotated)}, "");
  } else {
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
    if (args.length === 5 && args[4] === "motionevent") {
      const { stderr, code } = JSON.parse(fs.readFileSync(${JSON.stringify(result)}, "utf8"));
      process.stderr.write(stderr);
      process.exitCode = code;
    }
  }
  `, { mode: 0o755 });
    process.env.PATH = stub;
    const controller = new Controller(() => {});
    const job = new AbortController();
    const owned = { serial, transportID: "17", signal: job.signal };
    try {
      expect(await confirmSimulator(owned)).toBe(true);
      expect(controller.attachOwned(owned, controller.mirrorRevision()!, { width: 720, height: 1280 }, initial, () => {})).toBe(true);
      const seq = controller.frame!.seq;
      controller.control("user", "first");
      await testTouch({
        controller, probe, replace: () => setTransport("23"),
        send: (events, viewer = "first", frame = seq) => controller.input(events, frame, viewer),
        commands: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)),
      });
    } finally {
      try {
        job.abort();
      } finally {
        await controller.shutdown();
      }
    }
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    rmSync(stub, { recursive: true, force: true });
  }
}

const ownedInput = (...args: string[]) => ["-t", "17", "shell", "input", ...args];
const motion = (...args: string[]) => ownedInput("motionevent", ...args);
const enableLive = (controller: Controller) =>
  expect(controller.setGestureMode("emulator-5566", "live", { viewer: "first", seq: controller.frame!.seq })).toBe(true);

test("owned simulator defaults to one pinned swipe without probing or sending motion", async () => {
  await withOwnedTouch(async ({ controller, send, commands }) => {
    expect(controller.state.gestureMode).toBe("buffered");
    expect(await send([pointer("down", 0.25, 0.25), pointer("move", 0.4, 0.4)])).toBe(200);
    expect(commands()).toEqual([]);
    expect(await send([pointer("up", 0.5, 0.5)])).toBe(200);
    const [swipe] = commands();
    expect(commands()).toHaveLength(1);
    expect(swipe.slice(0, -1)).toEqual(ownedInput("swipe", "180", "320", "360", "640"));
    expect(Number(swipe.at(-1))).toBeGreaterThanOrEqual(50);
    expect(Number(swipe.at(-1))).toBeLessThanOrEqual(500);
  });
});

test("owned simulator publishes native PNG size", async () => {
  await withOwnedTouch(async ({ controller }) => {
    const serial = "emulator-5566";
    expect(await controller.select(serial, "17")).toBe(200);
    expect(controller.state).not.toHaveProperty("quality");
    const first = controller.frame!;
    expect(first).toMatchObject({ mime: "image/png", width: 100, height: 200 });
    const next = await controller.nextFrame(first.seq, 2000);
    expect(next).toMatchObject({ mime: "image/png", width: 100, height: 200 });
    expect([next?.data.readUInt32BE(16), next?.data.readUInt32BE(20)]).toEqual([100, 200]);
  }, true);
});

test("owned simulator rejects screen power without sending a key", async () => {
  await withOwnedTouch(async ({ controller, commands }) => {
    expect(controller.state.screenPower).toBe(false);
    expect((await controller.navigation("screen-power", "emulator-5566", "first")).status).toBe(409);
    expect(commands().some((args) => args.includes("KEYCODE_POWER"))).toBe(false);
  });
});

test("owned simulator rotation waits for a fresh swapped PNG", async () => {
  await withOwnedTouch(async ({ controller, send, commands }) => {
    const old = controller.frame!.seq;
    for (let i = 0; i < 100 && !controller.state.rotation; i++) await Bun.sleep(10);
    expect(controller.state.rotation).toBe(true);
    enableLive(controller);
    expect(await send([pointer("down", 25, 50)])).toBe(200);
    expect((await controller.navigation("rotate-right", "emulator-5566", "first")).status).toBe(200);
    expect(commands()).toContainEqual(["-t", "17", "shell", "settings", "put", "system", "user_rotation", "1"]);
    expect(commands()).toContainEqual(motion("CANCEL", "180", "320"));
    expect(controller.frame).toMatchObject({ width: 200, height: 100 });
    expect(controller.state.gestureMode).toBe("live");
    expect(await send([pointer("down", 1, 1)], "first", old)).toBe(409);
    expect(await send([pointer("down", 100, 50)], "first", controller.frame!.seq)).toBe(200);
    expect(commands()).toContainEqual(motion("DOWN", "640", "360"));
  }, true);
});

test("owned simulator sends motion before release and cancels it on control, stale frames and stream stop", async () => {
  await withOwnedTouch(async ({ controller, send, commands }) => {
    enableLive(controller);
    const down = pointer("down", 0.25, 0.25);
    const move = pointer("move", 0.5, 0.5);
    const up = pointer("up", 0.5, 0.5);
    expect(await send([down, move])).toBe(200);
    expect(commands()).toEqual([motion(), motion("DOWN", "180", "320"), motion("MOVE", "360", "640")]);
    expect(await send([up])).toBe(200);
    expect(commands().at(-1)).toEqual(motion("UP", "360", "640"));
    expect(await send([down])).toBe(200);
    controller.control("user", "second");
    await controller.waitForCancellation();
    expect(commands().at(-1)).toEqual(motion("CANCEL", "180", "320"));
    expect(await send([up])).toBe(409);
    expect(await send([down], "second")).toBe(200);
    expect(await send([up], "second", 0)).toBe(409);
    await controller.waitForCancellation();
    expect(await send([down, move], "second")).toBe(200);
    controller.stop();
    await controller.waitForCancellation();
    expect(commands()).toEqual([motion(), motion("DOWN", "180", "320"), motion("MOVE", "360", "640"),
      motion("UP", "360", "640"), motion("DOWN", "180", "320"), motion("CANCEL", "180", "320"),
      motion("DOWN", "180", "320"), motion("CANCEL", "180", "320"), motion("DOWN", "180", "320"),
      motion("MOVE", "360", "640"), motion("CANCEL", "360", "640")]);
  });
});

test("owned simulator does not send a delayed cancel to a replacement transport", async () => {
  await withOwnedTouch(async ({ controller, send, replace, commands }) => {
    enableLive(controller);
    expect(await send([pointer("down", 0.25, 0.25)])).toBe(200);
    replace();
    controller.control("agent");
    await controller.waitForCancellation();
    await controller.scan();
    expect(controller.activeTarget()).toBeNull();
    expect(commands()).toEqual([motion(), motion("DOWN", "180", "320")]);
  });
});

test("owned simulator buffers only a recognized legacy motion probe and never cancels buffered touches", async () => {
  await withOwnedTouch(async ({ controller, send, probe, commands }) => {
    enableLive(controller);
    const down = pointer("down", 0.25, 0.25);
    const up = pointer("up", 0.5, 0.5);
    for (const [stderr, code] of [
      ["adb: device offline\n", 1], ["input motionevent is not supported\n", 1],
      ["adb: transport error\ninput motionevent is not supported\n", 127],
    ] as const) {
      probe(stderr, code);
      expect(await send([down, up])).toBe(500);
    }
    expect(commands()).toEqual([motion(), motion(), motion()]);
    probe("input motionevent is not supported\n", 127);
    expect(await send([down, pointer("move", 0.4, 0.4)])).toBe(200);
    expect(commands()).toEqual([motion(), motion(), motion(), motion()]);
    controller.control("user", "second");
    await controller.waitForCancellation();
    expect(await send([down], "second")).toBe(200);
    expect(await send([up], "second")).toBe(200);
    const swipe = commands().at(-1)!;
    expect(swipe.slice(0, -1)).toEqual(ownedInput("swipe", "180", "320", "360", "640"));
    expect(Number(swipe.at(-1))).toBeGreaterThanOrEqual(50);
    expect(await send([down, pointer("up", 0.25, 0.25)], "second")).toBe(200);
    expect(commands()).toEqual([motion(), motion(), motion(), motion(), swipe, ownedInput("tap", "180", "320")]);
  });
});
