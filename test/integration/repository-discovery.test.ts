import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { GitStoreBackend } from "../../src/git/backend.ts";
import { RegistryService } from "../../src/services/registry-service.ts";
import { RepositoryDiscoveryService } from "../../src/services/repository-discovery-service.ts";

const execute = promisify(execFile);

test("repository names resolve to sibling Git checkouts rather than folders in the current repository", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-discovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const current = join(root, "agent-bench");
  const docs = join(root, "docs");
  await mkdir(join(current, "docs"), { recursive: true });
  await mkdir(docs);
  await execute("git", ["init", "-q"], { cwd: current });
  await execute("git", ["init", "-q"], { cwd: docs });
  const registry = new RegistryService(join(root, "data"));
  const discovery = new RepositoryDiscoveryService(registry, new GitStoreBackend());
  const matches = await discovery.discover(current, "docs", current);
  assert.deepEqual(matches.map((candidate) => candidate.root), [await realpath(docs)]);
});

test("repository discovery accepts an explicit checkout path and rejects an ordinary subdirectory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-discovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const current = join(root, "current");
  const other = join(root, "other");
  await mkdir(join(current, "notes"), { recursive: true });
  await mkdir(other);
  await execute("git", ["init", "-q"], { cwd: current });
  await execute("git", ["init", "-q"], { cwd: other });
  const discovery = new RepositoryDiscoveryService(new RegistryService(join(root, "data")), new GitStoreBackend());
  assert.equal((await discovery.discover(current, other, current))[0]?.root, await realpath(other));
  assert.deepEqual(await discovery.discover(current, "./notes", current), []);
});
