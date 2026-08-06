import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitStoreBackend } from "../../src/git/backend.ts";
import { AuditService } from "../../src/services/audit-service.ts";
import { DreamService } from "../../src/services/dream-service.ts";
import { RegistryService } from "../../src/services/registry-service.ts";
import { StoreService } from "../../src/services/store-service.ts";
import { VerificationService } from "../../src/services/verification-service.ts";
import { DreamError } from "../../src/core/errors.ts";
import { sessionSourceReference } from "../../src/provenance/source-reference.ts";

const TEST_ENTRY_ID = "entry-one";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-test-"));
  const git = new GitStoreBackend();
  const registry = new RegistryService(root);
  const audit = new AuditService(root);
  const stores = new StoreService(root, registry, git, audit);
  const dreams = new DreamService(root, registry, stores, git, new VerificationService(stores, git), audit);
  const target = await stores.createStore({ name: "Payments", description: "Payments decisions", scope: "repository", scopeId: "payments" });
  await registry.setActive({ scope: target.scope, scopeId: target.scopeId, storeId: target.id, updatedAt: new Date().toISOString() });
  return { root, git, registry, stores, dreams, target };
}

async function startDream(dreams: DreamService, input: Parameters<DreamService["start"]>[0]) {
  const started = await dreams.start(input);
  return dreams.setSessionEvidence(started.id, input.sessionIds.map((id) => ({
    id,
    sourcePath: join(dreams.runPath(started.id), "fixtures", `${id}.jsonl`),
    preparedPath: join(dreams.runPath(started.id), "transcripts", `${id}.md`),
    sha256: "fixture",
    entryIds: [TEST_ENTRY_ID],
  })));
}

function sessionSource(sessionId: string): string {
  return sessionSourceReference(sessionId, TEST_ENTRY_ID);
}

test("a dream creates an isolated candidate and promotion leaves the target ref unchanged", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const before = await value.git.readRef(value.stores.lineagePath(value.target.lineageId), value.target.ref);
  const manifest = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-one"] });
  assert.notEqual(manifest.candidateStoreId, value.target.id);
  const result = await value.dreams.execute(manifest.id, { execute: async ({ candidatePath }) => {
    await writeFile(join(candidatePath, "decisions.md"), "# Payments\n\nUse idempotency keys for retries.\n");
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "decisions.md", sources: [sessionSource("session-one")], dreamId: manifest.id })}\n`);
  } });
  assert.equal(result.state, "succeeded");
  assert.equal(result.displayName, "Payments, remembered");
  assert.equal(await value.git.readRef(value.stores.lineagePath(value.target.lineageId), value.target.ref), before);
  assert.match(await value.dreams.diff(manifest.id), /idempotency keys/);
  assert.deepEqual(await value.dreams.changes(manifest.id), [{ kind: "added", path: "decisions.md" }]);
  assert.match(await value.dreams.inspect(manifest.id, "decisions.md"), /idempotency keys/);
  const candidateStore = await value.registry.store(manifest.candidateStoreId);
  assert.deepEqual(await value.stores.listMemoryDocuments(candidateStore), ["decisions.md"]);
  assert.match(await value.stores.readMemoryDocument(candidateStore, "decisions.md"), /idempotency keys/);
  assert.match(await value.dreams.provenance(manifest.id, "decisions.md"), /session-one/);
  await value.dreams.promote(manifest.id);
  assert.equal((await value.dreams.status(manifest.id)).promotion?.previousStoreId, value.target.id);
  const active = await value.registry.active("repository", "payments");
  assert.equal(active?.id, manifest.candidateStoreId);
  assert.equal(active?.name, "Payments");
  assert.equal(active?.description, "Payments decisions");
  assert.equal((await value.registry.store(value.target.id)).state, "inactive");
});

test("verification rejects a candidate that contains a secret without touching the active Store", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const before = value.target.head;
  const manifest = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-one"] });
  const result = await value.dreams.execute(manifest.id, { execute: async ({ candidatePath }) => writeFile(join(candidatePath, "unsafe.md"), "token=abcdefghijklmnop\n") });
  assert.equal(result.state, "failed");
  assert.equal(result.failure?.code, "VERIFICATION_FAILED");
  assert.match(result.failure?.message ?? "", /did not pass verification/);
  assert.ok(result.failure?.occurredAt);
  assert.equal((await value.registry.store(value.target.id)).head, before);
  assert.match(await readFile(join(value.dreams.runPath(manifest.id), "error.log"), "utf8"), /verification/i);
  const failedCandidate = await value.registry.store(manifest.candidateStoreId);
  assert.match((await value.git.run(["--git-dir", value.stores.lineagePath(failedCandidate.lineageId), "show", `${failedCandidate.head}:unsafe.md`])).stdout, /token=/);
});

test("materialization failures record structured failure state", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const originalMaterialize = value.stores.materialize.bind(value.stores);
  value.stores.materialize = async () => { throw new DreamError("Candidate worktree could not be created", "MATERIALIZATION_FAILED"); };
  t.after(() => { value.stores.materialize = originalMaterialize; });
  const manifest = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-one"] });
  let executed = false;

  const result = await value.dreams.execute(manifest.id, { execute: async () => { executed = true; } });

  assert.equal(executed, false);
  assert.equal(result.state, "failed");
  assert.equal(result.failure?.code, "MATERIALIZATION_FAILED");
  assert.equal(result.failure?.message, "Candidate worktree could not be created");
});

test("verification blocks new claims that do not declare evidence", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const manifest = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-one"] });
  const result = await value.dreams.execute(manifest.id, { execute: async ({ candidatePath }) => writeFile(join(candidatePath, "unsupported.md"), "The production database is hosted on Mars.\n") });
  assert.equal(result.state, "failed");
  const report = await value.dreams.report(manifest.id);
  assert.ok(report.findings.some((finding) => finding.code === "MISSING_PROVENANCE" && finding.severity === "error"));
});

test("verification rejects fabricated provenance sources", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const manifest = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-one"] });
  const result = await value.dreams.execute(manifest.id, { execute: async ({ candidatePath }) => {
    await writeFile(join(candidatePath, "unsupported.md"), "The production database is hosted on Mars.\n");
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "unsupported.md", sources: ["session://fabricated-session"], dreamId: manifest.id })}\n`);
  } });
  assert.equal(result.state, "failed");
  assert.ok((await value.dreams.report(manifest.id)).findings.some((finding) => finding.code === "INVALID_PROVENANCE"));
});

test("verification rejects broad session provenance without prepared entry evidence", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const manifest = await value.dreams.start({ targetStoreId: value.target.id, sessionIds: ["session-one"] });
  const result = await value.dreams.execute(manifest.id, { execute: async ({ candidatePath }) => {
    await writeFile(join(candidatePath, "unsupported.md"), "A claim without exact entry evidence.\n");
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "unsupported.md", sources: ["session://session-one"], dreamId: manifest.id })}\n`);
  } });

  assert.equal(result.state, "failed");
  assert.ok((await value.dreams.report(manifest.id)).findings.some((finding) => finding.code === "INVALID_PROVENANCE"));
});

test("unsupported provenance is removed when exact supplied evidence remains", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const manifest = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-one"] });
  const result = await value.dreams.execute(manifest.id, { execute: async ({ candidatePath }) => {
    await writeFile(join(candidatePath, "supported.md"), "A claim grounded in supplied evidence.\n");
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({
      path: "supported.md",
      sources: [sessionSource("session-one"), "session://session-one"],
      dreamId: manifest.id,
    })}\n`);
  } });

  assert.equal(result.state, "succeeded");
  const report = await value.dreams.report(manifest.id);
  assert.ok(report.findings.some((finding) => finding.code === "PROVENANCE_NORMALIZED" && finding.severity === "warning"));
  const provenance = await value.dreams.provenance(manifest.id, "supported.md");
  assert.match(provenance, /session:\/\/session-one\/entry-one/);
  assert.doesNotMatch(provenance, /"session:\/\/session-one"/);
});

test("verification rejects fabricated paths in pinned Store provenance", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const manifest = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-one"] });
  const result = await value.dreams.execute(manifest.id, { execute: async ({ candidatePath }) => {
    await writeFile(join(candidatePath, "unsupported.md"), "A claim with a made-up Store path.\n");
    const source = `memory://${value.target.id}/does-not-exist.md@${value.target.head}`;
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "unsupported.md", sources: [source], dreamId: manifest.id })}\n`);
  } });
  assert.equal(result.state, "failed");
  assert.ok((await value.dreams.report(manifest.id)).findings.some((finding) => finding.code === "INVALID_PROVENANCE"));
});

test("verification blocks excessively destructive consolidation", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const mount = join(value.root, "seed-mount");
  await value.stores.materialize(value.target, mount);
  await writeFile(join(mount, "one.md"), "One durable memory.\n");
  await writeFile(join(mount, "two.md"), "Two durable memory.\n");
  await value.stores.commitAttachment(value.target, mount, "seed-session", 1, "local/test", value.target.head);
  const seeded = await value.registry.store(value.target.id);
  await value.stores.removeMaterialized(seeded, mount);
  const manifest = await startDream(value.dreams, { targetStoreId: seeded.id, sessionIds: ["session-one"] });
  const result = await value.dreams.execute(manifest.id, { execute: async ({ candidatePath }) => {
    await unlink(join(candidatePath, "one.md")); await unlink(join(candidatePath, "two.md"));
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "one.md", sources: [sessionSource("session-one")], dreamId: manifest.id })}\n${JSON.stringify({ path: "two.md", sources: [sessionSource("session-one")], dreamId: manifest.id })}\n`);
  } });
  assert.equal(result.state, "failed");
  assert.ok((await value.dreams.report(manifest.id)).findings.some((finding) => finding.code === "EXCESSIVE_DELETION"));
});

test("accepted attachment edits become attributable Store commits", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const mount = join(value.root, "mount");
  await value.stores.materialize(value.target, mount);
  await writeFile(join(mount, "conventions.md"), "# Conventions\n\nUse stable identifiers.\n");
  const commit = await value.stores.commitAttachment(value.target, mount, "session-one", 4, "spark/qwen3.6-35b");
  assert.ok(commit);
  assert.notEqual(commit, value.target.head);
  const refreshed = await value.registry.store(value.target.id);
  const trailers = await value.git.run(["log", "-1", "--format=%B", refreshed.head], { cwd: mount });
  assert.match(trailers.stdout, /Pi-Dream-Session: session-one/);
  const memories = JSON.parse((await value.git.run(["show", `${refreshed.head}:.pi-dream/memories.json`], { cwd: mount })).stdout) as { paths: Record<string, string> };
  assert.match(memories.paths["conventions.md"] ?? "", /^memory_/);
  const provenance = await value.git.run(["show", `${refreshed.head}:.pi-dream/provenance.jsonl`], { cwd: mount });
  assert.match(provenance.stdout, /"sessionId":"session-one"/);
  await rename(join(mount, "conventions.md"), join(mount, "testing-conventions.md"));
  const renamedCommit = await value.stores.commitAttachment(refreshed, mount, "session-two", 1, "local/test", refreshed.head);
  const renamedMemories = JSON.parse((await value.git.run(["show", `${renamedCommit}:.pi-dream/memories.json`], { cwd: mount })).stdout) as { paths: Record<string, string> };
  assert.equal(renamedMemories.paths["testing-conventions.md"], memories.paths["conventions.md"]);
  await value.stores.removeMaterialized(refreshed, mount);
});

test("source Store contents are pinned as read-only dream evidence", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const targetMount = join(value.root, "target-evidence-mount");
  await value.stores.materialize(value.target, targetMount);
  await writeFile(join(targetMount, "payments.md"), "# Payments\n\nRetries use stable idempotency keys.\n");
  await value.stores.commitAttachment(value.target, targetMount, "target-session", 1, "local/test", value.target.head);
  await value.stores.removeMaterialized(await value.registry.store(value.target.id), targetMount);
  const refreshedTarget = await value.registry.store(value.target.id);
  const source = await value.stores.createStore({ name: "Payments Web", description: "Web memory", scope: "repository", scopeId: "payments-web" });
  const mount = join(value.root, "source-mount");
  await value.stores.materialize(source, mount);
  await writeFile(join(mount, "integration.md"), "# Integration\n\nThe API and web app share a retry contract.\n");
  await value.stores.commitAttachment(source, mount, "source-session", 1, "local/test", source.head);
  await value.stores.removeMaterialized(await value.registry.store(source.id), mount);
  const refreshedSource = await value.registry.store(source.id);
  const manifest = await startDream(value.dreams, { targetStoreId: refreshedTarget.id, sourceStoreIds: [source.id], sessionIds: ["session-one"] });
  const snapshot = await readFile(join(value.dreams.runPath(manifest.id), "sources", source.id, "integration.md"), "utf8");
  assert.match(snapshot, /retry contract/);
  assert.equal(manifest.sourceStores[0]?.commit, refreshedSource.head);
  const evidenceIndex = JSON.parse(await readFile(join(value.dreams.runPath(manifest.id), "evidence-index.json"), "utf8")) as {
    stores: Array<{ storeId: string; commit: string; root: string; documents: Array<{ path: string; source: string }> }>;
  };
  assert.deepEqual(evidenceIndex.stores.find((item) => item.storeId === source.id), {
    storeId: source.id,
    commit: refreshedSource.head,
    root: `sources/${source.id}`,
    documents: [{ path: "integration.md", source: `memory://${source.id}/integration.md@${refreshedSource.head}` }],
  });
  assert.deepEqual(evidenceIndex.stores.find((item) => item.storeId === refreshedTarget.id), {
    storeId: refreshedTarget.id,
    commit: refreshedTarget.head,
    root: ".",
    documents: [{ path: "payments.md", source: `memory://${refreshedTarget.id}/payments.md@${refreshedTarget.head}` }],
  });
});

test("concurrent memory writes never silently overwrite and retain the losing commit", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const firstMount = join(value.root, "concurrent-one");
  const secondMount = join(value.root, "concurrent-two");
  await value.stores.materialize(value.target, firstMount);
  await value.stores.materialize(value.target, secondMount);
  await writeFile(join(firstMount, "first.md"), "First session memory.\n");
  await writeFile(join(secondMount, "second.md"), "Second session memory.\n");
  await value.stores.commitAttachment(value.target, firstMount, "first-session", 1, "local/test", value.target.head);
  await assert.rejects(() => value.stores.commitAttachment(value.target, secondMount, "second-session", 1, "local/test", value.target.head), /retained for recovery/);
  const active = await value.registry.store(value.target.id);
  assert.match((await value.git.run(["--git-dir", value.stores.lineagePath(active.lineageId), "show", `${active.head}:first.md`])).stdout, /First session/);
  await assert.rejects(() => value.git.run(["--git-dir", value.stores.lineagePath(active.lineageId), "show", `${active.head}:second.md`]));
  const recovery = await value.git.readRef(value.stores.lineagePath(active.lineageId), `refs/pi-dream/recovery/${active.id}/second-session/1`);
  assert.ok(recovery);
  await value.stores.removeMaterialized(active, firstMount);
  await value.stores.removeMaterialized(active, secondMount);
});

test("concurrent promotions allow only one candidate based on the same active memory", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const first = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-one"] });
  const second = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-two"] });
  await Promise.all([
    value.dreams.execute(first.id, { execute: async ({ candidatePath }) => {
      await writeFile(join(candidatePath, "first.md"), "First candidate.\n");
      await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "first.md", sources: [sessionSource("session-one")], dreamId: first.id })}\n`);
    } }),
    value.dreams.execute(second.id, { execute: async ({ candidatePath }) => {
      await writeFile(join(candidatePath, "second.md"), "Second candidate.\n");
      await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "second.md", sources: [sessionSource("session-two")], dreamId: second.id })}\n`);
    } }),
  ]);

  const promotions = await Promise.allSettled([value.dreams.promote(first.id), value.dreams.promote(second.id)]);
  assert.equal(promotions.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(promotions.filter((result) => result.status === "rejected").length, 1);
  assert.match(String((promotions.find((result) => result.status === "rejected") as PromiseRejectedResult).reason), /stale/i);
  const active = await value.registry.active(value.target.scope, value.target.scopeId);
  assert.ok(active?.id === first.candidateStoreId || active?.id === second.candidateStoreId);
  const states = await Promise.all([value.dreams.status(first.id), value.dreams.status(second.id)]);
  assert.equal(states.filter((dream) => dream.state === "promoted").length, 1);
  assert.equal(states.filter((dream) => dream.state === "succeeded").length, 1);
});

test("a promotion resumes safely after its registry update was persisted", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const manifest = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-one"] });
  const succeeded = await value.dreams.execute(manifest.id, { execute: async ({ candidatePath }) => {
    await writeFile(join(candidatePath, "decision.md"), "A durable decision.\n");
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "decision.md", sources: [sessionSource("session-one")], dreamId: manifest.id })}\n`);
  } });
  await writeFile(value.dreams.manifestPath(manifest.id), `${JSON.stringify({ ...succeeded, state: "promoting" }, null, 2)}\n`);
  await value.registry.update((registry) => {
    registry.stores[value.target.id]!.state = "inactive";
    registry.stores[manifest.candidateStoreId]!.state = "active";
    registry.activeMappings[`${value.target.scope}:${value.target.scopeId}`] = { scope: value.target.scope, scopeId: value.target.scopeId, storeId: manifest.candidateStoreId, updatedAt: new Date().toISOString() };
  });

  await value.dreams.promote(manifest.id);

  assert.equal((await value.dreams.status(manifest.id)).state, "promoted");
  assert.equal((await value.registry.active(value.target.scope, value.target.scopeId))?.id, manifest.candidateStoreId);
});

test("a resumed promotion preserves an explicit allow-stale decision", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const manifest = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["session-one"] });
  const succeeded = await value.dreams.execute(manifest.id, { execute: async ({ candidatePath }) => {
    await writeFile(join(candidatePath, "candidate.md"), "Candidate memory.\n");
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "candidate.md", sources: [sessionSource("session-one")], dreamId: manifest.id })}\n`);
  } });
  const mount = join(value.root, "advance-target");
  await value.stores.materialize(value.target, mount);
  await writeFile(join(mount, "newer.md"), "Newer active memory.\n");
  await value.stores.commitAttachment(value.target, mount, "newer-session", 1, "local/test", value.target.head);
  await value.stores.removeMaterialized(await value.registry.store(value.target.id), mount);
  await writeFile(value.dreams.manifestPath(manifest.id), `${JSON.stringify({ ...succeeded, state: "promoting", promotion: { allowStale: true, startedAt: new Date().toISOString() } }, null, 2)}\n`);

  await value.dreams.promote(manifest.id);

  assert.equal((await value.dreams.status(manifest.id)).state, "promoted");
  assert.equal((await value.registry.active(value.target.scope, value.target.scopeId))?.id, manifest.candidateStoreId);
});

test("a recovered stale promotion audits the Store it actually replaced", async (t) => {
  const value = await fixture();
  t.after(() => rm(value.root, { recursive: true, force: true }));
  const staleDream = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["stale-session"] });
  const staleSucceeded = await value.dreams.execute(staleDream.id, { execute: async ({ candidatePath }) => {
    await writeFile(join(candidatePath, "stale.md"), "Stale candidate memory.\n");
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "stale.md", sources: [sessionSource("stale-session")], dreamId: staleDream.id })}\n`);
  } });
  const newerDream = await startDream(value.dreams, { targetStoreId: value.target.id, sessionIds: ["newer-session"] });
  await value.dreams.execute(newerDream.id, { execute: async ({ candidatePath }) => {
    await writeFile(join(candidatePath, "newer.md"), "Newer candidate memory.\n");
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "newer.md", sources: [sessionSource("newer-session")], dreamId: newerDream.id })}\n`);
  } });
  await value.dreams.promote(newerDream.id);

  const previousStoreId = newerDream.candidateStoreId;
  await writeFile(value.dreams.manifestPath(staleDream.id), `${JSON.stringify({
    ...staleSucceeded,
    state: "promoting",
    promotion: { allowStale: true, startedAt: new Date().toISOString(), previousStoreId },
  }, null, 2)}\n`);
  await value.registry.update((registry) => {
    registry.stores[previousStoreId]!.state = "inactive";
    registry.stores[staleDream.candidateStoreId]!.state = "active";
    registry.activeMappings[`${value.target.scope}:${value.target.scopeId}`] = {
      scope: value.target.scope,
      scopeId: value.target.scopeId,
      storeId: staleDream.candidateStoreId,
      updatedAt: new Date().toISOString(),
    };
  });

  await value.dreams.promote(staleDream.id);

  const audit = (await readFile(join(value.root, "logs", "audit.jsonl"), "utf8"))
    .trim().split("\n").map((line) => JSON.parse(line) as { type: string; dreamId?: string; previousStoreId?: string });
  const promotion = audit.findLast((entry) => entry.type === "dream.promoted" && entry.dreamId === staleDream.id);
  assert.equal(promotion?.previousStoreId, previousStoreId);
});

test("promotion changes the Store resolved for future repository sessions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-promotion-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repositoryRoot = join(root, "repository");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(repositoryRoot));
  const git = new GitStoreBackend();
  await git.run(["init", "-q"], { cwd: repositoryRoot });
  const data = join(root, "data");
  const registry = new RegistryService(data);
  const audit = new AuditService(data);
  const stores = new StoreService(data, registry, git, audit);
  const dreams = new DreamService(data, registry, stores, git, new VerificationService(stores, git), audit);
  const original = await stores.resolveRepositoryStore(repositoryRoot);
  const manifest = await startDream(dreams, { targetStoreId: original.id, sessionIds: ["session-one"] });
  await dreams.execute(manifest.id, { execute: async ({ candidatePath }) => {
    await writeFile(join(candidatePath, "decision.md"), "Use stable identifiers.\n");
    await writeFile(join(candidatePath, ".pi-dream", "provenance.jsonl"), `${JSON.stringify({ path: "decision.md", sources: [sessionSource("session-one")], dreamId: manifest.id })}\n`);
  } });
  await dreams.promote(manifest.id);
  const future = await stores.resolveRepositoryStore(repositoryRoot);
  assert.equal(future.id, manifest.candidateStoreId);
  assert.notEqual(future.id, original.id);
});
