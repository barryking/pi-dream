import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createMemoryReader, DreamMemoryError } from "../../interop.ts";
import type { MemoryDocumentReference } from "../../src/domain/memory-reader.ts";
import type { StoreRecord } from "../../src/domain/store.ts";
import { GitStoreBackend } from "../../src/git/backend.ts";
import { AuditService } from "../../src/services/audit-service.ts";
import { RegistryService } from "../../src/services/registry-service.ts";
import { StoreService } from "../../src/services/store-service.ts";
import { WorkspaceService } from "../../src/services/workspace-service.ts";

const execute = promisify(execFile);

test("interop discovers only the active repository and its Primary shared memory", async (t) => {
  const fixture = await createFixture(t);
  const otherRoot = await createRepository(fixture.root, "other");
  const workspace = await fixture.workspaces.connect({
    currentRoot: fixture.repositoryRoot,
    otherRoot,
    workspaceName: "Product memory",
    makePrimary: true,
  });
  const repository = await fixture.stores.resolveRepositoryStore(fixture.repositoryRoot);
  const shared = await fixture.registry.store(workspace.targetStore);
  await writeMemory(fixture, repository, "architecture.md", "Use stable identifiers for public contracts.\n");
  await writeMemory(fixture, shared, "product.md", "The shared product language is deliberately generic.\n");
  await fixture.stores.resolveRepositoryStore(await createRepository(fixture.root, "unrelated"));

  const reader = await withDreamHome(fixture.dataRoot, () => createMemoryReader());
  const context = await reader.discover(join(fixture.repositoryRoot, "src"));
  const currentRepository = await fixture.stores.resolveRepositoryStore(fixture.repositoryRoot);
  const currentShared = await fixture.workspaces.primaryStore(currentRepository);

  assert.equal(context.repositoryIdentity.startsWith("path:"), true);
  assert.deepEqual(context.stores, [
    { storeId: currentRepository.id, name: currentRepository.name, scope: "repository", commit: currentRepository.head },
    { storeId: currentShared!.id, name: currentShared!.name, scope: "workspace", commit: currentShared!.head },
  ]);
  assert.equal(context.stores.some((store) => store.name === "unrelated"), false);
});

test("search is deterministic, bounded, hashed, and reads the exact referenced version", async (t) => {
  const fixture = await createFixture(t);
  const store = await fixture.stores.resolveRepositoryStore(fixture.repositoryRoot);
  await writeMemory(fixture, store, "decisions/identifiers.md", "Use stable identifiers in every public contract.\n");
  const reader = await withDreamHome(fixture.dataRoot, () => createMemoryReader());
  const context = await reader.discover(fixture.repositoryRoot);
  const first = await reader.search(context, "stable identifiers");
  const second = await reader.search(context, "stable identifiers");

  assert.deepEqual(second, first);
  assert.equal(first.length, 1);
  assert.equal(first[0]?.path, "decisions/identifiers.md");
  assert.match(first[0]?.sha256 ?? "", /^[0-9a-f]{64}$/);
  assert.match(first[0]?.excerpt ?? "", /stable identifiers/);

  const pinned = first[0]!;
  const active = await fixture.registry.store(store.id);
  await writeMemory(fixture, active, "decisions/identifiers.md", "Use opaque identifiers in every public contract.\n");
  const document = await reader.read(pinned);
  const nextContext = await reader.discover(fixture.repositoryRoot);

  assert.equal(document.content, "Use stable identifiers in every public contract.\n");
  assert.equal(document.commit, pinned.commit);
  assert.notEqual(nextContext.stores[0]?.commit, pinned.commit);
});

test("a promoted Store does not change previously discovered versions or references", async (t) => {
  const fixture = await createFixture(t);
  const original = await fixture.stores.resolveRepositoryStore(fixture.repositoryRoot);
  await writeMemory(fixture, original, "contract.md", "Keep the established public contract.\n");
  const reader = await withDreamHome(fixture.dataRoot, () => createMemoryReader());
  const pinnedContext = await reader.discover(fixture.repositoryRoot);
  const [pinned] = await reader.search(pinnedContext, "public contract");
  assert.ok(pinned);

  const current = await fixture.registry.store(original.id);
  const promoted = await fixture.stores.createStore({
    name: current.name,
    description: current.description,
    scope: current.scope,
    scopeId: current.scopeId,
    parentStoreId: current.id,
    from: current,
  });
  await writeMemory(fixture, promoted, "contract.md", "Use a revised public contract.\n");
  await fixture.registry.update((registry) => {
    registry.stores[current.id]!.state = "inactive";
    registry.stores[promoted.id]!.state = "active";
    registry.activeMappings[`repository:${current.scopeId}`] = {
      scope: "repository",
      scopeId: current.scopeId,
      storeId: promoted.id,
      updatedAt: new Date().toISOString(),
    };
  });

  const oldSearch = await reader.search(pinnedContext, "public contract");
  const oldDocument = await reader.read(pinned);
  const nextContext = await reader.discover(fixture.repositoryRoot);
  assert.deepEqual(oldSearch, [pinned]);
  assert.equal(oldDocument.content, "Keep the established public contract.\n");
  assert.equal(nextContext.stores[0]?.storeId, promoted.id);
  assert.notEqual(nextContext.stores[0]?.commit, pinned.commit);
});

test("discover, search, and read leave all provider state byte-for-byte unchanged", async (t) => {
  const fixture = await createFixture(t);
  const store = await fixture.stores.resolveRepositoryStore(fixture.repositoryRoot);
  await writeMemory(fixture, store, "read-only.md", "The interop provider is read-only.\n");
  const before = await snapshot(fixture.dataRoot);
  const reader = await withDreamHome(fixture.dataRoot, () => createMemoryReader());
  const context = await reader.discover(fixture.repositoryRoot);
  const [hit] = await reader.search(context, "read-only");
  assert.ok(hit);
  await reader.read(hit);

  assert.deepEqual(await snapshot(fixture.dataRoot), before);
});

test("search returns at most eight hits and scans at most one MiB", async (t) => {
  const fixture = await createFixture(t);
  const store = await fixture.stores.resolveRepositoryStore(fixture.repositoryRoot);
  const documents = Object.fromEntries(Array.from({ length: 11 }, (_, index) => {
    const name = index === 10 ? "zz-bounded-search.md" : `memory-${String(index).padStart(2, "0")}.md`;
    const prefix = index === 10 ? "bounded search bounded search " : "bounded ";
    return [name, `${prefix}${"x".repeat(95 * 1024 - prefix.length - 1)}\n`];
  }));
  await writeMemories(fixture, store, documents);
  const reader = await withDreamHome(fixture.dataRoot, () => createMemoryReader());
  const hits = await reader.search(await reader.discover(fixture.repositoryRoot), "bounded search");

  assert.equal(hits.length, 8);
  assert.equal(hits.some((hit) => hit.path === "zz-bounded-search.md"), false);
});

test("read rejects forged hashes, metadata paths, secrets, and unrelated search contexts", async (t) => {
  const fixture = await createFixture(t);
  const store = await fixture.stores.resolveRepositoryStore(fixture.repositoryRoot);
  await writeMemory(fixture, store, "safe.md", "A safe memory.\n");
  const reader = await withDreamHome(fixture.dataRoot, () => createMemoryReader());
  const context = await reader.discover(fixture.repositoryRoot);
  const [hit] = await reader.search(context, "safe");
  assert.ok(hit);

  await assert.rejects(reader.read({ ...hit, sha256: "0".repeat(64) }), matchesCode("INVALID_REFERENCE"));
  const metadataReference: MemoryDocumentReference = { ...hit, path: ".pi-dream/store.json" };
  await assert.rejects(reader.read(metadataReference), matchesCode("INVALID_REFERENCE"));

  const other = await fixture.stores.resolveRepositoryStore(await createRepository(fixture.root, "other"));
  await assert.rejects(reader.search({ ...context, stores: [{ storeId: other.id, name: other.name, scope: "repository", commit: other.head }] }, "safe"), matchesCode("INVALID_CONTEXT"));

  await writeUnsafeMemory(fixture, await fixture.registry.store(store.id), "leaked.md", "api_key=abcdefghijklmnop\n");
  const unsafeContext = await reader.discover(fixture.repositoryRoot);
  await assert.rejects(reader.search(unsafeContext, "api key"), matchesCode("UNSAFE_DOCUMENT"));
});

interface Fixture {
  root: string;
  dataRoot: string;
  repositoryRoot: string;
  git: GitStoreBackend;
  registry: RegistryService;
  stores: StoreService;
  workspaces: WorkspaceService;
}

async function createFixture(t: test.TestContext): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-reader-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repositoryRoot = await createRepository(root, "repository");
  await mkdir(join(repositoryRoot, "src"));
  const dataRoot = join(root, "data");
  const git = new GitStoreBackend();
  const registry = new RegistryService(dataRoot);
  const audit = new AuditService(dataRoot);
  const stores = new StoreService(dataRoot, registry, git, audit);
  const workspaces = new WorkspaceService(dataRoot, registry, stores, audit);
  return { root, dataRoot, repositoryRoot, git, registry, stores, workspaces };
}

async function createRepository(root: string, name: string): Promise<string> {
  const path = join(root, name);
  await mkdir(path);
  await execute("git", ["init", "-q"], { cwd: path });
  return path;
}

async function writeMemory(fixture: Fixture, store: StoreRecord, path: string, content: string): Promise<void> {
  await writeMemories(fixture, store, { [path]: content });
}

async function writeMemories(fixture: Fixture, store: StoreRecord, documents: Record<string, string>): Promise<void> {
  const current = await fixture.registry.store(store.id);
  const worktree = join(fixture.root, "write", `${store.id}-${Date.now()}`);
  await fixture.stores.materialize(current, worktree);
  try {
    for (const [path, content] of Object.entries(documents)) {
      await mkdir(join(worktree, path, ".."), { recursive: true });
      await writeFile(join(worktree, path), content);
    }
    await fixture.stores.commitAttachment(current, worktree, `session-${Date.now()}`, 1, "test/model", current.head);
  } finally {
    await fixture.stores.removeMaterialized(current, worktree);
  }
}

async function writeUnsafeMemory(fixture: Fixture, store: StoreRecord, path: string, content: string): Promise<void> {
  const worktree = join(fixture.root, "unsafe", `${store.id}-${Date.now()}`);
  await fixture.stores.materialize(store, worktree);
  try {
    await writeFile(join(worktree, path), content);
    await fixture.git.run(["add", "-A"], { cwd: worktree });
    await fixture.git.run(["commit", "-m", "unsafe test fixture"], { cwd: worktree });
    const commit = (await fixture.git.run(["rev-parse", "HEAD"], { cwd: worktree })).stdout;
    await fixture.git.writeRef(fixture.stores.lineagePath(store.lineageId), store.ref, commit, store.head);
    await fixture.registry.update((registry) => { registry.stores[store.id]!.head = commit; });
  } finally {
    await fixture.stores.removeMaterialized(store, worktree);
  }
}

async function withDreamHome<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const previous = process.env.PI_DREAM_HOME;
  process.env.PI_DREAM_HOME = root;
  try { return await operation(); }
  finally {
    if (previous === undefined) delete process.env.PI_DREAM_HOME;
    else process.env.PI_DREAM_HOME = previous;
  }
}

function matchesCode(code: DreamMemoryError["code"]): (error: unknown) => boolean {
  return (error) => error instanceof DreamMemoryError && error.code === code;
}

async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  async function walk(current: string, relative: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const path = join(current, entry.name);
      const key = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path, key);
      else files[key] = createHash("sha256").update(await readFile(path)).digest("hex");
    }
  }
  await walk(root, "");
  return files;
}
