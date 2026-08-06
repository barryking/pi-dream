import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeTextAtomic } from "../../src/persistence/atomic-json.ts";

test("concurrent atomic writes use independent temporary files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-atomic-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const originalNow = Date.now;
  Date.now = () => 123;
  t.after(() => { Date.now = originalNow; });

  await Promise.all([
    writeTextAtomic(join(root, "first.txt"), "first\n"),
    writeTextAtomic(join(root, "second.txt"), "second\n"),
  ]);

  assert.equal(await readFile(join(root, "first.txt"), "utf8"), "first\n");
  assert.equal(await readFile(join(root, "second.txt"), "utf8"), "second\n");
});
