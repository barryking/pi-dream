import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runPi } from "./pi-runtime-helpers.js";

test("Pi Dream explains how to start when Pi is outside a Git repository", { timeout: 60_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-e2e-no-repository-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plainFolder = join(root, "notes");
  const dataRoot = join(root, "dream");
  await mkdir(plainFolder, { recursive: true });
  const extension = resolve(process.cwd(), "index.ts");
  const input = `${JSON.stringify({ id: "run", type: "prompt", message: "/dream run --yes" })}\n`;

  const stdout = await runPi(plainFolder, dataRoot, extension, input);

  assert.match(stdout, /This folder is not a Git repository/);
  assert.match(stdout, /Start Pi from a Git repository folder/);
  assert.doesNotMatch(stdout, /store-id|--target/);
});
