import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitStoreBackend } from "../../src/git/backend.ts";
import { RegistryService } from "../../src/services/registry-service.ts";
import { AuditService } from "../../src/services/audit-service.ts";
import { StoreService } from "../../src/services/store-service.ts";
import { WorkspaceService } from "../../src/services/workspace-service.ts";
import { AttachmentService } from "../../src/services/attachment-service.ts";
import { SessionMemoryService } from "../../src/services/session-memory-service.ts";

const execute = promisify(execFile);

test("a session can hide and restore shared memory without changing its connection", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-session-memory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const currentRoot = join(root, "agent-bench");
  const otherRoot = join(root, "atlas");
  await mkdir(currentRoot); await mkdir(otherRoot);
  await execute("git", ["init", "-q"], { cwd: currentRoot });
  await execute("git", ["init", "-q"], { cwd: otherRoot });

  const data = join(root, "data");
  const registry = new RegistryService(data);
  const git = new GitStoreBackend();
  const audit = new AuditService(data);
  const stores = new StoreService(data, registry, git, audit);
  const workspaces = new WorkspaceService(data, registry, stores, audit);
  const attachments = new AttachmentService(data, stores, registry);
  const sessionMemory = new SessionMemoryService(attachments, workspaces);
  const workspace = await workspaces.connect({ currentRoot, otherRoot, workspaceName: "Agent Bench + Atlas", makePrimary: true });
  const repository = await stores.resolveRepositoryStore(currentRoot);

  const initial = await sessionMemory.start("session-one", repository);
  assert.equal(sessionMemory.mode("session-one"), "repository_and_shared");
  assert.equal(initial.length, 2);
  const sharedAttachment = initial.find((attachment) => attachment.access === "read_only");
  assert.ok(sharedAttachment);

  const privateOnly = await sessionMemory.setMode("session-one", "repository_only");
  assert.equal(privateOnly.length, 1);
  assert.equal(privateOnly[0]?.access, "read_write");
  await assert.rejects(access(sharedAttachment.worktreePath));
  assert.equal((await workspaces.memberships(repository))[0]?.manifest.id, workspace.id);

  const restored = await sessionMemory.setMode("session-one", "repository_and_shared");
  assert.equal(restored.length, 2);
  assert.equal(restored.some((attachment) => attachment.access === "read_only"), true);
  await sessionMemory.stop("session-one");
  assert.deepEqual((await registry.read()).attachments, {});
});
