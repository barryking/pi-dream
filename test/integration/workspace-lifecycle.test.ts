import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitStoreBackend } from "../../src/git/backend.ts";
import { RegistryService } from "../../src/services/registry-service.ts";
import { AuditService } from "../../src/services/audit-service.ts";
import { StoreService } from "../../src/services/store-service.ts";
import { WorkspaceService } from "../../src/services/workspace-service.ts";
import { AttachmentService } from "../../src/services/attachment-service.ts";

const execute = promisify(execFile);

test("two repositories connect through a named Workspace without merging their Stores", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-workspace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const firstRoot = join(root, "payments-api");
  const secondRoot = join(root, "payments-web");
  await mkdir(firstRoot); await mkdir(secondRoot);
  await execute("git", ["init", "-q"], { cwd: firstRoot });
  await execute("git", ["init", "-q"], { cwd: secondRoot });
  const registry = new RegistryService(join(root, "data"));
  const git = new GitStoreBackend();
  const audit = new AuditService(join(root, "data"));
  const stores = new StoreService(join(root, "data"), registry, git, audit);
  const workspaces = new WorkspaceService(join(root, "data"), registry, stores, audit);
  const preview = workspaces.preview(firstRoot, secondRoot, "Acme Payments");
  assert.match(preview.text, /Share memory through/);
  assert.match(preview.text, /Acme Payments shared memory/);
  assert.doesNotMatch(preview.text, /Workspace/);
  assert.match(preview.text, /read\/write/);
  assert.match(preview.text, /read-only/);
  assert.equal(workspaces.preview(firstRoot, secondRoot).workspaceName, "Payments Api + Payments Web");
  const workspace = await workspaces.connect({ currentRoot: firstRoot, otherRoot: secondRoot, workspaceName: "Acme Payments", makePrimary: true });
  assert.equal(workspace.repositories.length, 2);
  const firstStore = await stores.resolveRepositoryStore(firstRoot);
  assert.equal((await workspaces.memberships(firstStore)).find((item) => item.manifest.id === workspace.id)?.primary, true);
  assert.equal("workspaceMemberships" in await registry.read(), false);
  const state = JSON.parse(await readFile(join(root, "data", "workspaces", "state.json"), "utf8")) as { workspaces: Record<string, unknown>; primaryByRepositoryScope: Record<string, string> };
  assert.ok(state.workspaces[workspace.id]);
  assert.equal(state.primaryByRepositoryScope[firstStore.scopeId], workspace.id);
  assert.equal(workspace.connections.length, 2);
  const first = await stores.resolveRepositoryStore(firstRoot);
  const second = await stores.resolveRepositoryStore(secondRoot);
  assert.notEqual(first.id, second.id);
  assert.notEqual(workspace.targetStore, first.id);
  const primary = await workspaces.primaryStore(first);
  assert.equal(primary?.id, workspace.targetStore);
  assert.equal((await workspaces.primaryStore(second))?.id, workspace.targetStore);
  const attachments = new AttachmentService(join(root, "data"), stores, registry);
  const attachment = await attachments.attach("workspace-session", primary!, "read_only");
  assert.equal((await stat(attachment.worktreePath)).mode & 0o777, 0o500);
  await attachments.detachSession("workspace-session");
  const secondary = await workspaces.create("Secondary");
  await workspaces.addRepository(secondary.id, firstRoot, true);
  const selected = await workspaces.memberships(firstStore);
  assert.equal(selected.filter((item) => item.primary).length, 1);
  assert.equal(selected.find((item) => item.primary)?.manifest.id, secondary.id);
  await workspaces.disconnect(firstStore, secondary.id);
  assert.equal((await workspaces.memberships(firstStore)).find((item) => item.primary)?.manifest.id, workspace.id);
  await workspaces.disconnect(first, workspace.id);
  assert.equal((await workspaces.memberships(first)).length, 0);
  assert.ok(await registry.store(first.id));
  assert.ok(await registry.store(second.id));
  assert.ok(await registry.store(workspace.targetStore));
});

test("concurrent repository additions retain every Workspace membership", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-workspace-race-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repositories = ["one", "two", "three", "four"].map((name) => join(root, name));
  for (const repository of repositories) { await mkdir(repository); await execute("git", ["init", "-q"], { cwd: repository }); }
  const data = join(root, "data");
  const registry = new RegistryService(data);
  const git = new GitStoreBackend();
  const audit = new AuditService(data);
  const stores = new StoreService(data, registry, git, audit);
  const workspaces = new WorkspaceService(data, registry, stores, audit);
  const workspace = await workspaces.connect({ currentRoot: repositories[0]!, otherRoot: repositories[1]!, workspaceName: "Shared", makePrimary: true });
  await Promise.all([
    workspaces.addRepository(workspace.id, repositories[2]!),
    workspaces.addRepository(workspace.id, repositories[3]!),
  ]);
  const reloaded = await workspaces.load(workspace.id);
  assert.equal(reloaded.repositories.length, 4);
  assert.equal(reloaded.connections.length, 4);
});

test("connecting a new repository does not silently reuse a different shared memory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-workspace-selection-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repositories = ["api", "web", "docs"].map((name) => join(root, name));
  for (const repository of repositories) { await mkdir(repository); await execute("git", ["init", "-q"], { cwd: repository }); }
  const data = join(root, "data");
  const registry = new RegistryService(data);
  const git = new GitStoreBackend();
  const audit = new AuditService(data);
  const stores = new StoreService(data, registry, git, audit);
  const workspaces = new WorkspaceService(data, registry, stores, audit);

  const apiAndWeb = await workspaces.connect({ currentRoot: repositories[0]!, otherRoot: repositories[1]!, workspaceName: "API + Web", makePrimary: true });
  const apiAndDocs = await workspaces.connect({ currentRoot: repositories[0]!, otherRoot: repositories[2]!, workspaceName: "API + Docs", makePrimary: false });

  assert.notEqual(apiAndDocs.id, apiAndWeb.id);
  assert.equal((await workspaces.load(apiAndWeb.id)).repositories.length, 2);
  assert.equal((await workspaces.load(apiAndDocs.id)).repositories.length, 2);
  assert.equal((await workspaces.connect({ currentRoot: repositories[0]!, otherRoot: repositories[1]!, makePrimary: false })).id, apiAndWeb.id);
});

test("declining Primary shared memory leaves both repositories without an implicit Primary", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-workspace-not-primary-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const firstRoot = join(root, "api");
  const secondRoot = join(root, "docs");
  await mkdir(firstRoot); await mkdir(secondRoot);
  await execute("git", ["init", "-q"], { cwd: firstRoot });
  await execute("git", ["init", "-q"], { cwd: secondRoot });
  const data = join(root, "data");
  const registry = new RegistryService(data);
  const git = new GitStoreBackend();
  const audit = new AuditService(data);
  const stores = new StoreService(data, registry, git, audit);
  const workspaces = new WorkspaceService(data, registry, stores, audit);

  const workspace = await workspaces.connect({ currentRoot: firstRoot, otherRoot: secondRoot, workspaceName: "API + Docs", makePrimary: false });
  const first = await stores.resolveRepositoryStore(firstRoot);
  const second = await stores.resolveRepositoryStore(secondRoot);

  assert.equal((await workspaces.memberships(first)).find((item) => item.manifest.id === workspace.id)?.primary, false);
  assert.equal((await workspaces.memberships(second)).find((item) => item.manifest.id === workspace.id)?.primary, false);
  assert.equal(await workspaces.primaryStore(first), undefined);
  assert.equal(await workspaces.primaryStore(second), undefined);
});
