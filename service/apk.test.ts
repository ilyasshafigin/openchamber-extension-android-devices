import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stageApk, validApkPath } from "./apk";

const roots: string[] = [];
async function fixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "apk-test-")));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe("APK staging", () => {
  test("copies a ready APK into a private snapshot and disposes it", async () => {
    const root = await fixture();
    await mkdir(path.join(root, "build"));
    await writeFile(path.join(root, "build/app.apk"), "original");
    const staged = await stageApk(root, "build/app.apk");
    try {
      await writeFile(path.join(root, "build/app.apk"), "changed");
      expect(await readFile(staged.path, "utf8")).toBe("original");
      expect(staged.path.endsWith(".apk")).toBe(true);
      expect((await stat(path.dirname(staged.path))).mode & 0o077).toBe(0);
    } finally {
      await staged.dispose();
      await staged.dispose();
    }
    await expect(stat(staged.path)).rejects.toThrow();
  });

  test("rejects invalid, absolute, traversal and excessive paths", async () => {
    const root = await fixture();
    for (const value of [null, "", "../app.apk", "a/../app.apk", "/tmp/app.apk", "C:\\app.apk",
      "app.apk\0", "app\n.apk", "app.zip", "a".repeat(4096) + ".apk", "a//app.apk"]) {
      expect(validApkPath(value)).toBe(false);
      await expect(stageApk(root, value as string)).rejects.toThrow("Invalid APK path.");
    }
  });

  test("rejects a root replaced by a symlink", async () => {
    const parent = await fixture();
    const sibling = path.join(parent, "sibling");
    const root = path.join(parent, "root");
    await mkdir(sibling);
    await writeFile(path.join(sibling, "app.apk"), "sibling");
    await symlink(sibling, root);
    await expect(stageApk(root, "app.apk")).rejects.toThrow("Invalid APK root.");
  });

  test("rejects symlinks, directories, empty files and FIFOs without exposing paths", async () => {
    const root = await fixture();
    const outside = await fixture();
    await writeFile(path.join(outside, "outside.apk"), "outside");
    await symlink(path.join(outside, "outside.apk"), path.join(root, "link.apk"));
    await symlink(outside, path.join(root, "linked"));
    await mkdir(path.join(root, "directory.apk"));
    await writeFile(path.join(root, "empty.apk"), "");
    execFileSync("mkfifo", [path.join(root, "pipe.apk")]);
    for (const file of ["link.apk", "linked/outside.apk", "directory.apk", "empty.apk", "pipe.apk", "missing.apk"]) {
      try {
        await stageApk(root, file);
        throw new Error("unexpected success");
      } catch (error) {
        expect((error as Error).message).not.toContain(root);
        expect((error as Error).message).not.toContain(outside);
        expect((error as Error).message).not.toBe("unexpected success");
      }
    }
  });

  test("cancelled staging leaves no owned temporary directory", async () => {
    const root = await fixture();
    await writeFile(path.join(root, "app.apk"), Buffer.alloc(1024 * 1024));
    const before = new Set(await readdir(tmpdir()));
    const abort = new AbortController();
    const pending = stageApk(root, "app.apk", abort.signal);
    abort.abort();
    await expect(pending).rejects.toThrow("APK staging cancelled.");
    const added = (await readdir(tmpdir())).filter(name => name.startsWith("android-devices-apk-") && !before.has(name));
    expect(added).toEqual([]);
  });
});
