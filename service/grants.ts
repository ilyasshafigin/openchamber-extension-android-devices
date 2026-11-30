import { randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DisplayGeometry } from "./controller";

export const validSession = (id: unknown): id is string =>
  typeof id === "string" && /^ses[A-Za-z0-9_-]{1,128}(?![\s\S])/.test(id);

type Grant = {
  sessionID: string;
  target: string;
  token: string;
  dev: number;
  ino: number;
  observations: Map<string, DisplayGeometry>;
};

export class Grants {
  private readonly directory: string;
  private grant: Grant | undefined;

  constructor(private readonly port: number, kind: "mirror" | "launch" = "mirror") {
    this.directory = join(homedir(), kind === "launch" ? ".openchamber-android-devices-launch" : ".openchamber-android-devices");
  }

  private checkDirectory() {
    const stat = lstatSync(this.directory);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o700) {
      throw new Error("Invalid permissions directory.");
    }
  }

  get(sessionID: string) {
    return this.grant?.sessionID === sessionID ? this.grant : undefined;
  }

  authenticate(sessionID: string, authorization: string | undefined) {
    const grant = this.get(sessionID);
    if (!grant || !authorization || !/^Bearer [a-f0-9]{64}$/.test(authorization)) return undefined;
    return timingSafeEqual(Buffer.from(authorization.slice(7), "hex"), Buffer.from(grant.token, "hex"))
      ? grant : undefined;
  }

  enable(sessionID: string, target: string) {
    if (this.grant) throw new Error("Agent access must be cleared before publishing a new descriptor.");
    try { mkdirSync(this.directory, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    this.checkDirectory();
    const token = randomBytes(32).toString("hex");
    const temporary = join(this.directory, `.${randomBytes(16).toString("hex")}.tmp`);
    const fd = openSync(temporary, "wx", 0o600);
    try {
      const grant = (() => {
        try {
          fchmodSync(fd, 0o600);
          const { dev, ino } = fstatSync(fd);
          writeFileSync(fd, JSON.stringify({ port: this.port, token }));
          return { sessionID, target, token, dev, ino, observations: new Map<string, DisplayGeometry>() };
        } finally { closeSync(fd); }
      })();
      // Публикуем полный файл атомарно, не заменяя дескриптор другого сервиса.
      linkSync(temporary, join(this.directory, `${sessionID}.json`));
      this.grant = grant;
    } finally {
      try { unlinkSync(temporary); } catch { /* an unpublished name is not usable by the bridge */ }
    }
  }

  clear() {
    const grant = this.grant;
    this.grant = undefined;
    if (!grant) return;
    try {
      this.checkDirectory();
      const path = join(this.directory, `${grant.sessionID}.json`);
      const stat = lstatSync(path);
      if (stat.isFile() && stat.dev === grant.dev && stat.ino === grant.ino) unlinkSync(path);
    } catch { /* a remaining descriptor cannot authenticate without the in-memory grant */ }
    return grant.sessionID;
  }
}
