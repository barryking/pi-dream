import assert from "node:assert/strict";
import test from "node:test";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LockService } from "../../src/persistence/locks.js";

test("a lock whose owner process is gone is reclaimed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-locks-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(root, { recursive: true });
  const path = join(root, "registry.lock");
  await writeFile(path, JSON.stringify({ pid: 2_147_483_647, acquiredAt: "2026-08-01T00:00:00.000Z" }));
  let executed = false;

  await new LockService(root).withLock("registry", async () => { executed = true; });

  assert.equal(executed, true);
  await assert.rejects(() => access(path));
});

test("a reused PID with a different process-start identity is reclaimed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-locks-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "promotion.lock"), JSON.stringify({
    pid: process.pid,
    acquiredAt: "2026-08-01T00:00:00.000Z",
    processStartedAt: "Mon Jan  1 00:00:00 1990",
  }));

  await new LockService(root).withLock("promotion", async () => undefined);
});
