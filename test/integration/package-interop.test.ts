import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const require = createRequire(import.meta.url);

test("the packed package exposes both the extension and side-effect-free interop entry points", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-packed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectRoot = resolve(process.cwd());
  const packed = await execute("npm", ["pack", "--silent", "--pack-destination", root], { cwd: projectRoot });
  const tarball = join(root, packed.stdout.trim());
  const consumer = join(root, "consumer");
  await mkdir(consumer);
  await execute("npm", ["install", "--ignore-scripts", "--no-package-lock", "--legacy-peer-deps", "--no-save", tarball], { cwd: consumer });
  const interopScript = join(consumer, "verify-interop.mjs");
  await writeFile(interopScript, [
    'import { createMemoryReader, DreamMemoryError } from "pi-dream/interop";',
    'if (typeof createMemoryReader !== "function") throw new Error("missing reader export");',
    'if (typeof DreamMemoryError !== "function") throw new Error("missing error export");',
  ].join("\n"));
  const interopResult = await execute(process.execPath, ["--import", require.resolve("tsx"), interopScript], { cwd: consumer });

  const hostScope = join(consumer, "node_modules", "@earendil-works");
  await mkdir(hostScope, { recursive: true });
  await symlink(join(projectRoot, "node_modules", "@earendil-works", "pi-coding-agent"), join(hostScope, "pi-coding-agent"), "dir");
  const extensionScript = join(consumer, "verify-extension.mjs");
  await writeFile(extensionScript, [
    'import extension from "pi-dream";',
    'if (typeof extension !== "function") throw new Error("missing extension export");',
  ].join("\n"));
  const extensionResult = await execute(process.execPath, ["--import", require.resolve("tsx"), extensionScript], { cwd: consumer });

  assert.equal(interopResult.stderr, "");
  assert.equal(extensionResult.stderr, "");
});
