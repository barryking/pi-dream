import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createId, now } from "../core/ids.js";
import { DreamError } from "../core/errors.js";
import { assertSafeRelativePath } from "../security/paths.js";
import { memorySourceReference } from "../provenance/source-reference.js";
import type { DreamChange, DreamManifest, DreamSessionEvidence, DreamState, VerificationReport } from "../domain/dream.js";
import { mappingKey, type StoreRecord } from "../domain/store.js";
import { GitStoreBackend } from "../git/backend.js";
import { readJson, writeJsonAtomic } from "../persistence/atomic-json.js";
import { LockService } from "../persistence/locks.js";
import { RegistryService } from "./registry-service.js";
import { StoreService } from "./store-service.js";
import { VerificationService } from "./verification-service.js";
import { AuditService } from "./audit-service.js";
import type { DreamExecutor, DreamWorker } from "../worker/pi-dream-worker.js";
import { completedDreamName, provisionalDreamName } from "./dream-naming.js";
import { normalizeDreamProvenance } from "../provenance/normalizer.js";

interface StoreEvidenceIndex {
  schemaVersion: 1;
  stores: Array<{
    storeId: string;
    commit: string;
    root: string;
    documents: Array<{ path: string; source: string }>;
  }>;
}

export interface StartDreamInput {
  targetStoreId: string;
  sessionIds: string[];
  sourceStoreIds?: string[];
  instructions?: string;
  model?: string;
}

const transitions: Record<DreamState, DreamState[]> = {
  created: ["queued", "failed"], queued: ["running", "cancelled", "failed"], running: ["verifying", "cancel_requested", "failed"],
  verifying: ["succeeded", "failed"], succeeded: ["promoting", "discarded"], promoting: ["succeeded", "promoted"], promoted: [], discarded: [],
  cancel_requested: ["cancelled", "failed"], cancelled: [], failed: [],
};

export class DreamService {
  private readonly locks: LockService;

  constructor(
    private readonly root: string,
    private readonly registry: RegistryService,
    private readonly stores: StoreService,
    private readonly git: GitStoreBackend,
    private readonly verifier: VerificationService,
    private readonly audit: AuditService,
    private readonly worker?: DreamWorker,
  ) {
    this.locks = new LockService(join(root, "locks"));
  }

  runPath(id: string): string { return join(this.root, "runs", id); }
  manifestPath(id: string): string { return join(this.runPath(id), "job.json"); }

  async start(input: StartDreamInput): Promise<DreamManifest> {
    if (input.sessionIds.length < 1 || input.sessionIds.length > 100) throw new DreamError("A dream requires between 1 and 100 completed sessions", "SESSION_LIMIT");
    if (new Set(input.sessionIds).size !== input.sessionIds.length) throw new DreamError("Dream session IDs must be unique", "DUPLICATE_SESSION");
    const target = await this.registry.store(input.targetStoreId);
    const sources = await Promise.all((input.sourceStoreIds ?? []).map((id) => this.registry.store(id)));
    if (sources.some((source) => source.id === target.id)) throw new DreamError("Target Store cannot also be a source", "INVALID_SOURCE");
    const id = createId("dream");
    const candidate = await this.stores.createStore({ name: `${target.name} candidate`, description: `Candidate memory produced from ${target.name}.`, scope: target.scope, scopeId: target.scopeId, parentStoreId: target.id, originatingDreamId: id, from: target });
    const manifest: DreamManifest = {
      schemaVersion: 1, id, state: "created", targetStoreId: target.id, targetCommit: target.head, candidateStoreId: candidate.id,
      sourceStores: sources.map((store) => ({ storeId: store.id, commit: store.head })), sessionIds: input.sessionIds,
      sessions: [], displayName: provisionalDreamName(target.name),
      ...(input.instructions ? { instructions: input.instructions } : {}), ...(input.model ? { model: input.model } : {}), createdAt: now(), updatedAt: now(),
    };
    await mkdir(this.runPath(id), { recursive: true, mode: 0o700 });
    const targetPaths = await this.stores.listMemoryDocumentsAt(target, target.head);
    const evidenceIndex: StoreEvidenceIndex = {
      schemaVersion: 1,
      stores: [{
        storeId: target.id,
        commit: target.head,
        root: ".",
        documents: targetPaths.map((path) => ({ path, source: memorySourceReference(target.id, path, target.head) })),
      }],
    };
    for (const source of sources) {
      const root = `sources/${source.id}`;
      const paths = await this.stores.exportSnapshot(source, source.head, join(this.runPath(id), "sources", source.id));
      evidenceIndex.stores.push({
        storeId: source.id,
        commit: source.head,
        root,
        documents: paths.map((path) => ({ path, source: memorySourceReference(source.id, path, source.head) })),
      });
    }
    await writeJsonAtomic(join(this.runPath(id), "evidence-index.json"), evidenceIndex);
    await writeJsonAtomic(this.manifestPath(id), manifest);
    await writeJsonAtomic(join(this.runPath(id), "input-manifest.json"), manifest);
    await this.audit.record("dream.created", { dreamId: id, targetStoreId: target.id, candidateStoreId: candidate.id, targetCommit: target.head });
    return this.transition(manifest, "queued");
  }

  async setSessionEvidence(id: string, sessions: DreamSessionEvidence[]): Promise<DreamManifest> {
    const manifest = await this.status(id);
    if (manifest.state !== "queued") throw new DreamError("Session evidence can only be pinned before a dream starts", "INVALID_DREAM_STATE");
    if (sessions.length !== manifest.sessionIds.length || sessions.some((session) => !manifest.sessionIds.includes(session.id))) {
      throw new DreamError("Prepared session evidence does not match the dream selection", "SESSION_MANIFEST_MISMATCH");
    }
    const next = { ...manifest, sessions, updatedAt: now() };
    await writeJsonAtomic(this.manifestPath(id), next);
    await writeJsonAtomic(join(this.runPath(id), "input-manifest.json"), next);
    return next;
  }

  async execute(id: string, executor: DreamExecutor): Promise<DreamManifest> {
    let manifest = await this.status(id);
    if (manifest.state !== "queued") throw new DreamError(`Dream ${id} is not queued`, "INVALID_DREAM_STATE");
    manifest = await this.transition(manifest, "running");
    const target = await this.registry.store(manifest.targetStoreId);
    const candidate = await this.registry.store(manifest.candidateStoreId);
    let candidateHead = candidate.head;
    const candidatePath = join(this.root, "worktrees", "dreams", id);
    try {
      await this.stores.materialize(candidate, candidatePath);
      await executor.execute({ candidatePath, runPath: this.runPath(id), manifest });
      const evidenceIndex = await readJson<StoreEvidenceIndex>(join(this.runPath(id), "evidence-index.json"));
      const normalizedProvenance = await normalizeDreamProvenance(
        candidatePath,
        manifest,
        evidenceIndex.stores.flatMap((store) => store.documents.map((document) => document.source)),
      );
      await this.stores.prepareDreamMetadata(candidatePath, id);
      const partialCommit = await this.git.commitAll(candidatePath, `dream: candidate output ${id}`, { "Pi-Dream-Dream": id, "Pi-Dream-Store": candidate.id });
      if (partialCommit) {
        await this.git.writeRef(this.stores.lineagePath(candidate.lineageId), candidate.ref, partialCommit, candidate.head);
        candidateHead = partialCommit;
        await this.registry.update((registry) => { const current = registry.stores[candidate.id]; if (current) { current.head = partialCommit; current.updatedAt = now(); } });
      }
      manifest = await this.transition(manifest, "verifying");
      const targetHead = await this.git.readRef(this.stores.lineagePath(target.lineageId), target.ref);
      if (targetHead !== manifest.targetCommit) throw new DreamError("Target Store advanced while dream was running; candidate remains reviewable", "STALE_TARGET");
      const sourceStores = await Promise.all(manifest.sourceStores.map(async (source) => ({ source, record: await this.registry.store(source.storeId) })));
      for (const { source, record } of sourceStores) {
        if (await this.git.readRef(this.stores.lineagePath(record.lineageId), record.ref) !== source.commit) throw new DreamError(`Source Store changed while dream was running: ${record.name}`, "SOURCE_MUTATED");
      }
      const diff = await this.git.run(["diff", "--name-only", target.head, "--", ".", ":(exclude).pi-dream/**"], { cwd: candidatePath });
      const changedPaths = diff.stdout ? diff.stdout.split("\n").filter(Boolean) : [];
      const nameStatus = await this.git.run(["diff", "--name-status", target.head, "--", ".", ":(exclude).pi-dream/**"], { cwd: candidatePath });
      const deletedDocuments = nameStatus.stdout.split("\n").filter((line) => line.startsWith("D\t")).length;
      const baseDocuments = await this.git.run(["--git-dir", this.stores.lineagePath(target.lineageId), "ls-tree", "-r", "--name-only", target.head]).then((result) => result.stdout.split("\n").filter((path) => path && !path.startsWith(".pi-dream/")).length);
      const verified = await this.verifier.verify(candidatePath, changedPaths, baseDocuments, deletedDocuments, manifest, [
        { store: target, commit: manifest.targetCommit },
        ...sourceStores.map(({ source, record }) => ({ store: record, commit: source.commit })),
      ]);
      const report = { ...verified, findings: [...normalizedProvenance.findings, ...verified.findings] };
      await writeJsonAtomic(join(this.runPath(id), "verification.json"), report);
      await writeFile(join(this.runPath(id), "diff.patch"), await this.git.diff(this.stores.lineagePath(candidate.lineageId), target.head, candidateHead), { encoding: "utf8", mode: 0o600 });
      if (await this.verifier.hasErrors(report)) throw new DreamError("Candidate did not pass verification", "VERIFICATION_FAILED");
      const namingDocuments = await Promise.all(changedPaths.map(async (path) => ({ path, content: await readFile(join(candidatePath, path), "utf8").catch(() => "") })));
      manifest = { ...manifest, displayName: completedDreamName(target.name, namingDocuments.filter((document) => document.content), deletedDocuments), updatedAt: now() };
      const output = { ...manifest, candidateCommit: candidateHead, completedAt: now() };
      await writeJsonAtomic(join(this.runPath(id), "output-manifest.json"), output);
      manifest = await this.transition(manifest, "succeeded");
      await this.audit.record("dream.succeeded", { dreamId: id, candidateStoreId: candidate.id, candidateCommit: candidateHead });
      return manifest;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failure = {
        code: error instanceof DreamError ? error.code : "UNEXPECTED_FAILURE",
        message: error instanceof DreamError ? error.message : "The dream stopped unexpectedly.",
        occurredAt: now(),
      };
      await appendFile(join(this.runPath(id), "error.log"), `${message}\n`, { encoding: "utf8", mode: 0o600 });
      const current = await this.status(id);
      manifest = current.state === "cancel_requested"
        ? await this.transition(current, "cancelled")
        : current.state === "failed"
          ? current
          : await this.transition({ ...current, failure }, "failed");
      await this.audit.record(manifest.state === "cancelled" ? "dream.cancelled" : "dream.failed", { dreamId: id, error: message });
      return manifest;
    } finally {
      await this.stores.removeMaterialized(candidate, candidatePath).catch(() => undefined);
    }
  }

  async launchPiWorker(id: string): Promise<void> {
    if (!this.worker) throw new DreamError("Pi Dream worker is not configured", "WORKER_UNAVAILABLE");
    await this.execute(id, this.worker);
  }

  async status(id: string): Promise<DreamManifest> { return readJson<DreamManifest>(this.manifestPath(id)); }
  async list(): Promise<DreamManifest[]> {
    const runs = await readdir(join(this.root, "runs")).catch(() => []);
    const manifests = await Promise.all(runs.filter((name) => name.startsWith("dream_")).map((name) => readJson<DreamManifest>(join(this.root, "runs", name, "job.json")).catch(() => undefined)));
    return manifests.filter((item): item is DreamManifest => Boolean(item)).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }
  async lastPromotedAt(store: StoreRecord): Promise<Date | undefined> {
    const promoted = (await this.list()).find((dream) => dream.state === "promoted" && (dream.targetStoreId === store.id || dream.candidateStoreId === store.id));
    return promoted ? new Date(promoted.updatedAt) : undefined;
  }
  async report(id: string): Promise<VerificationReport> { return readJson<VerificationReport>(join(this.runPath(id), "verification.json")); }
  async diff(id: string): Promise<string> { return readFile(join(this.runPath(id), "diff.patch"), "utf8"); }
  async changes(id: string): Promise<DreamChange[]> {
    const manifest = await this.status(id);
    const candidate = await this.registry.store(manifest.candidateStoreId);
    const result = await this.git.run([
      "--git-dir", this.stores.lineagePath(candidate.lineageId), "diff", "--name-status", "--find-renames",
      manifest.targetCommit, candidate.head, "--", ".", ":(exclude).pi-dream/**",
    ]);
    return result.stdout.split("\n").filter(Boolean).map(parseDreamChange);
  }
  async inspect(id: string, path: string): Promise<string> {
    assertSafeRelativePath(path);
    const manifest = await this.status(id);
    const candidate = await this.registry.store(manifest.candidateStoreId);
    return (await this.git.run(["--git-dir", this.stores.lineagePath(candidate.lineageId), "show", `${candidate.head}:${path}`])).stdout;
  }
  async provenance(id: string, path?: string): Promise<string> {
    const manifest = await this.status(id);
    const candidate = await this.registry.store(manifest.candidateStoreId);
    const content = (await this.git.run(["--git-dir", this.stores.lineagePath(candidate.lineageId), "show", `${candidate.head}:.pi-dream/provenance.jsonl`])).stdout;
    return path ? content.split("\n").filter((line) => { try { return (JSON.parse(line) as { path?: string }).path === path; } catch { return false; } }).join("\n") : content;
  }

  async cancel(id: string): Promise<void> {
    const manifest = await this.status(id);
    if (manifest.state === "queued") { await this.transition(manifest, "cancelled"); return; }
    if (manifest.state !== "running") throw new DreamError("Only queued or running dreams can be cancelled", "INVALID_DREAM_STATE");
    await this.transition(manifest, "cancel_requested");
    this.worker?.cancel(id);
  }

  isWorkerRunning(id: string): boolean { return this.worker?.isRunning(id) ?? false; }

  async promote(id: string, allowStale = false): Promise<void> {
    await this.locks.withLock("promotion", async () => {
      let manifest = await this.status(id);
      if (manifest.state !== "succeeded" && manifest.state !== "promoting") throw new DreamError("Only a verified candidate can be promoted", "INVALID_DREAM_STATE");
      const promotionAllowsStale = manifest.state === "promoting" ? manifest.promotion?.allowStale ?? allowStale : allowStale;
      if (manifest.state === "succeeded") {
        const previousStoreId = await this.assertPromotionPrecondition(manifest, promotionAllowsStale);
        manifest = await this.beginPromotion(manifest, promotionAllowsStale, previousStoreId);
      }
      let previousStoreId = manifest.promotion?.previousStoreId ?? "";
      try {
        await this.registry.update((registry) => {
          const target = registry.stores[manifest.targetStoreId];
          const candidate = registry.stores[manifest.candidateStoreId];
          if (!target || !candidate) throw new DreamError("Store disappeared during promotion", "UNKNOWN_STORE");
          const key = mappingKey(target.scope, target.scopeId);
          const activeId = registry.activeMappings[key]?.storeId ?? target.id;
          const active = registry.stores[activeId];
          if (!active) throw new DreamError("Active Store disappeared during promotion", "UNKNOWN_STORE");
          if (active.id === candidate.id && candidate.state === "active") {
            previousStoreId ||= manifest.targetStoreId;
            return;
          }
          if (previousStoreId && active.id !== previousStoreId) throw new DreamError("Active Store changed during promotion; retry the promotion", "STALE_CANDIDATE");
          if (!promotionAllowsStale && active.head !== manifest.targetCommit) throw new DreamError("Candidate is stale; refresh it before promotion", "STALE_CANDIDATE");
          previousStoreId = active.id;
          active.state = "inactive";
          candidate.state = "active";
          candidate.name = active.name;
          candidate.description = active.description;
          candidate.updatedAt = now();
          registry.activeMappings[key] = { scope: target.scope, scopeId: target.scopeId, storeId: candidate.id, updatedAt: now() };
        });
      } catch (error) {
        if (!await this.isPromotionApplied(manifest)) await this.transition(manifest, "succeeded");
        throw error;
      }
      await this.transition(manifest, "promoted");
      await this.audit.record("dream.promoted", { dreamId: id, previousStoreId, candidateStoreId: manifest.candidateStoreId, allowStale: promotionAllowsStale });
    });
  }

  private async assertPromotionPrecondition(manifest: DreamManifest, allowStale: boolean): Promise<string> {
    const registry = await this.registry.read();
    const target = registry.stores[manifest.targetStoreId];
    if (!target) throw new DreamError("Store disappeared during promotion", "UNKNOWN_STORE");
    const active = registry.stores[registry.activeMappings[mappingKey(target.scope, target.scopeId)]?.storeId ?? target.id];
    if (!active) throw new DreamError("Active Store disappeared during promotion", "UNKNOWN_STORE");
    if (!allowStale && active.head !== manifest.targetCommit) throw new DreamError("Candidate is stale; refresh it before promotion", "STALE_CANDIDATE");
    return active.id;
  }

  private async beginPromotion(manifest: DreamManifest, allowStale: boolean, previousStoreId: string): Promise<DreamManifest> {
    if (!transitions[manifest.state].includes("promoting")) throw new DreamError(`Invalid dream transition: ${manifest.state} → promoting`, "INVALID_DREAM_STATE");
    const next: DreamManifest = { ...manifest, state: "promoting", promotion: { allowStale, startedAt: now(), previousStoreId }, updatedAt: now() };
    await writeJsonAtomic(this.manifestPath(manifest.id), next);
    return next;
  }

  private async isPromotionApplied(manifest: DreamManifest): Promise<boolean> {
    const registry = await this.registry.read();
    const target = registry.stores[manifest.targetStoreId];
    const candidate = registry.stores[manifest.candidateStoreId];
    return Boolean(target && candidate?.state === "active" && registry.activeMappings[mappingKey(target.scope, target.scopeId)]?.storeId === candidate.id);
  }

  async discard(id: string): Promise<void> {
    const manifest = await this.status(id);
    if (manifest.state !== "succeeded") throw new DreamError("Only a reviewable candidate can be discarded", "INVALID_DREAM_STATE");
    await this.registry.update((registry) => { const candidate = registry.stores[manifest.candidateStoreId]; if (candidate) candidate.state = "discarded"; });
    await this.transition(manifest, "discarded");
    await this.audit.record("dream.discarded", { dreamId: id, candidateStoreId: manifest.candidateStoreId });
  }

  private async transition(manifest: DreamManifest, state: DreamState): Promise<DreamManifest> {
    if (!transitions[manifest.state].includes(state)) throw new DreamError(`Invalid dream transition: ${manifest.state} → ${state}`, "INVALID_DREAM_STATE");
    const next = { ...manifest, state, updatedAt: now() };
    await writeJsonAtomic(this.manifestPath(manifest.id), next);
    return next;
  }
}

function parseDreamChange(line: string): DreamChange {
  const [status = "M", first = "", second] = line.split("\t");
  if (status.startsWith("R") && second) return { kind: "renamed", path: second, previousPath: first };
  if (status === "A") return { kind: "added", path: first };
  if (status === "D") return { kind: "deleted", path: first };
  return { kind: "modified", path: first };
}
