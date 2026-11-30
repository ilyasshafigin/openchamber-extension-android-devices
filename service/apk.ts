import { constants } from "node:fs";
import { lstat, mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const MAX_APK_SIZE = 1024 * 1024 * 1024;
const MAX_PATH_BYTES = 4096;

export function validApkPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 &&
    Buffer.byteLength(value) <= MAX_PATH_BYTES && !/[\x00-\x1f\x7f]/.test(value) &&
    !path.isAbsolute(value) && !path.win32.isAbsolute(value) && !value.includes("\\") &&
    !value.split("/").some(part => part === ".." || part === "" || Buffer.byteLength(part) > 255) &&
    value.endsWith(".apk");
}

export async function stageApk(
  root: string, relativeApk: string, signal?: AbortSignal,
): Promise<{ path: string; dispose: () => Promise<void> }> {
  if (!validApkPath(relativeApk)) throw new Error("Invalid APK path.");
  const cancelled = () => {
    if (signal?.aborted) throw new Error("APK staging cancelled.");
  };
  let directory: string | undefined;
  let source: Awaited<ReturnType<typeof open>> | undefined;
  let destination: Awaited<ReturnType<typeof open>> | undefined;
  try {
    cancelled();
    const canonicalRoot = await realpath(root);
    if (canonicalRoot !== root || !(await stat(canonicalRoot)).isDirectory()) throw new Error("Invalid APK root.");
    let candidate = canonicalRoot;
    for (const part of relativeApk.split("/")) {
      candidate = path.join(candidate, part);
      if ((await lstat(candidate)).isSymbolicLink()) throw new Error("APK path contains a symbolic link.");
    }
    const canonicalCandidate = await realpath(candidate);
    const relative = path.relative(canonicalRoot, canonicalCandidate);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ||
        canonicalCandidate !== candidate) throw new Error("APK path is outside the root.");
    cancelled();
    source = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await source.stat();
    if (!info.isFile() || info.size === 0 || info.size > MAX_APK_SIZE) {
      throw new Error("APK must be a nonempty regular file no larger than 1 GiB.");
    }
    directory = await mkdtemp(path.join(tmpdir(), "android-devices-apk-"));
    const stagedPath = path.join(directory, "app.apk");
    destination = await open(stagedPath, "wx", 0o600);
    const buffer = Buffer.allocUnsafe(256 * 1024);
    let total = 0;
    while (true) {
      cancelled();
      const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > MAX_APK_SIZE) throw new Error("APK must be no larger than 1 GiB.");
      let written = 0;
      while (written < bytesRead) {
        cancelled();
        const result = await destination.write(buffer, written, bytesRead - written);
        if (!result.bytesWritten) throw new Error("Could not write staged APK.");
        written += result.bytesWritten;
      }
    }
    if (!total) throw new Error("APK must be nonempty.");
    cancelled();
    await destination.close();
    destination = undefined;
    await source.close();
    source = undefined;
    cancelled();
    const ownedDirectory = directory;
    return { path: stagedPath, dispose: async () => { await rm(ownedDirectory, { recursive: true, force: true }); } };
  } catch (error) {
    await destination?.close().catch(() => {});
    await source?.close().catch(() => {});
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
    if (signal?.aborted) throw new Error("APK staging cancelled.");
    if (error instanceof Error && [
      "Invalid APK root.", "APK path contains a symbolic link.", "APK path is outside the root.",
      "APK must be a nonempty regular file no larger than 1 GiB.", "APK must be no larger than 1 GiB.",
      "APK must be nonempty.", "Could not write staged APK.",
    ].includes(error.message)) throw error;
    throw new Error("Could not stage APK from the verified root.");
  }
}
