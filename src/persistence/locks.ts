import { mkdir, open, readFile, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { DreamError } from "../core/errors.js";

export class LockService {
  constructor(private readonly root: string) {}

  async withLock<T>(name: string, operation: () => Promise<T>): Promise<T> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const path = join(this.root, `${name}.lock`);
    const handle = await this.acquire(path, name);
    try { return await operation(); }
    finally { await handle.close(); await rm(path, { force: true }); }
  }

  private async acquire(path: string, name: string): Promise<FileHandle> {
    const deadline = Date.now() + 5_000;
    while (true) {
      try {
        const handle = await open(path, "wx", 0o600);
        try { await handle.writeFile(JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() })); }
        catch (error) { await handle.close(); await rm(path, { force: true }); throw error; }
        return handle;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (Date.now() >= deadline) {
          const owner = await readFile(path, "utf8").catch(() => "unknown");
          throw new DreamError(`Pi Dream is busy (${name} lock: ${owner})`, "LOCKED");
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  }
}
