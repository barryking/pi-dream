import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("importing and constructing the interop provider register nothing and write nothing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-interop-import-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dreamHome = join(root, "does-not-exist");
  const previous = process.env.PI_DREAM_HOME;
  process.env.PI_DREAM_HOME = dreamHome;
  try {
    const interop = await import("../../interop.ts");
    assert.equal("default" in interop, false);
    assert.equal(await exists(dreamHome), false);
    await assert.rejects(interop.createMemoryReader(), (error: unknown) => {
      return error instanceof interop.DreamMemoryError && error.code === "DREAM_NOT_INITIALIZED";
    });
    assert.equal(await exists(dreamHome), false);
  } finally {
    if (previous === undefined) delete process.env.PI_DREAM_HOME;
    else process.env.PI_DREAM_HOME = previous;
  }
});

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true).catch(() => false);
}
