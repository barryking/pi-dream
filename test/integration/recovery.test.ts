import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitStoreBackend } from "../../src/git/backend.ts";
import { AuditService } from "../../src/services/audit-service.ts";
import { DreamService } from "../../src/services/dream-service.ts";
import { RecoveryService } from "../../src/services/recovery-service.ts";
import { RegistryService } from "../../src/services/registry-service.ts";
import { StoreService } from "../../src/services/store-service.ts";
import { VerificationService } from "../../src/services/verification-service.ts";

test("Recovery classifies interrupted and ambiguous state without deleting it", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-recovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = new GitStoreBackend();
  const registry = new RegistryService(root);
  const audit = new AuditService(root);
  const stores = new StoreService(root, registry, git, audit);
  const dreams = new DreamService(root, registry, stores, git, new VerificationService(stores, git), audit);
  const target = await stores.createStore({ name: "Project", description: "Project memory", scope: "repository", scopeId: "project" });
  const dirtyPath = join(root, "dirty-attachment");
  await stores.materialize(target, dirtyPath);
  await writeFile(join(dirtyPath, "memory.md"), "Uncommitted durable memory.\n");
  const missingPath = join(root, "missing-attachment");
  await registry.update((value) => {
    value.attachments.abandoned = [
      { sessionId: "abandoned", storeId: target.id, access: "read_write", worktreePath: dirtyPath, attachedHead: target.head, attachedAt: new Date().toISOString() },
      { sessionId: "abandoned", storeId: target.id, access: "read_write", worktreePath: missingPath, attachedHead: target.head, attachedAt: new Date().toISOString() },
    ];
  });
  const interrupted = await dreams.start({ targetStoreId: target.id, sessionIds: ["session-one"] });
  const interruptedPromotion = await dreams.start({ targetStoreId: target.id, sessionIds: ["session-two"] });
  await writeFile(dreams.manifestPath(interruptedPromotion.id), `${JSON.stringify({ ...interruptedPromotion, state: "promoting" }, null, 2)}\n`);
  const orphan = await stores.createStore({ name: "Orphan", description: "Orphan candidate", scope: target.scope, scopeId: target.scopeId, parentStoreId: target.id, originatingDreamId: "dream_missing", from: target });
  const orphanWorkspace = await stores.createStore({ name: "Orphan Workspace", description: "Orphan workspace", scope: "workspace", scopeId: "workspace_missing" });
  await mkdir(join(root, "locks"), { recursive: true });
  const lockPath = join(root, "locks", "stale.lock");
  await writeFile(lockPath, JSON.stringify({ pid: 999999, acquiredAt: "2026-08-01T00:00:00.000Z" }));
  await registry.update((value) => { value.stores[target.id]!.head = "deadbeef"; });

  const recovery = new RecoveryService(root, registry, git, dreams, stores);
  const items = await recovery.scan();
  assert.ok(items.some((item) => item.kind === "dirty_attachment" && item.worktreePath === dirtyPath));
  assert.ok(items.some((item) => item.kind === "missing_attachment_worktree" && item.worktreePath === missingPath));
  assert.ok(items.some((item) => item.kind === "interrupted_dream" && item.dreamId === interrupted.id));
  assert.ok(items.some((item) => item.kind === "interrupted_promotion" && item.dreamId === interruptedPromotion.id));
  assert.ok(items.some((item) => item.kind === "orphan_candidate" && item.storeId === orphan.id));
  assert.ok(items.some((item) => item.kind === "orphan_workspace_store" && item.storeId === orphanWorkspace.id));
  assert.ok(items.some((item) => item.kind === "lock_present" && item.path === lockPath));
  assert.ok(items.some((item) => item.kind === "store_head_mismatch" && item.storeId === target.id && item.registryHead === "deadbeef" && item.gitHead === target.head));
  assert.equal(await import("node:fs/promises").then(({ access }) => access(dirtyPath).then(() => true)), true);
});
