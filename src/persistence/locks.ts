import { mkdir, open, readFile, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DreamError } from "../core/errors.js";

const executeFile = promisify(execFile);
let currentProcessStartIdentity: Promise<string | undefined> | undefined;

interface LockOwner {
  pid: number;
  acquiredAt: string;
  processStartedAt?: string;
}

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
        const processStartedAt = await ownProcessStartIdentity();
        const owner: LockOwner = { pid: process.pid, acquiredAt: new Date().toISOString(), ...(processStartedAt ? { processStartedAt } : {}) };
        try { await handle.writeFile(JSON.stringify(owner)); }
        catch (error) { await handle.close(); await rm(path, { force: true }); throw error; }
        return handle;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (await reclaimStaleLock(path)) continue;
        if (Date.now() >= deadline) {
          const owner = await readFile(path, "utf8").catch(() => "unknown");
          throw new DreamError(`Pi Dream is busy (${name} lock: ${owner})`, "LOCKED");
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  }
}

function ownProcessStartIdentity(): Promise<string | undefined> {
  return currentProcessStartIdentity ??= processStartIdentity(process.pid);
}

async function reclaimStaleLock(path: string): Promise<boolean> {
  const snapshot = await readFile(path, "utf8").catch(() => undefined);
  if (!snapshot) return false;
  let owner: LockOwner;
  try { owner = JSON.parse(snapshot) as LockOwner; }
  catch { return false; }
  if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0 || !await ownerIsStale(owner)) return false;
  if (await readFile(path, "utf8").catch(() => undefined) !== snapshot) return false;
  await rm(path, { force: true });
  return true;
}

async function ownerIsStale(owner: LockOwner): Promise<boolean> {
  if (!processExists(owner.pid)) return true;
  if (!owner.processStartedAt) return false;
  const currentIdentity = await processStartIdentity(owner.pid);
  return currentIdentity ? currentIdentity !== owner.processStartedAt : false;
}

function processExists(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

async function processStartIdentity(pid: number): Promise<string | undefined> {
  try {
    const { stdout } = await executeFile("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" });
    return stdout.trim() || undefined;
  } catch { return undefined; }
}
