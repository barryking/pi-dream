import { chmod, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createId, now } from "../core/ids.js";
import { DreamError } from "../core/errors.js";
import type { StoreRecord, StoreScope } from "../domain/store.js";
import { GitStoreBackend } from "../git/backend.js";
import { RegistryService } from "./registry-service.js";
import { AuditService } from "./audit-service.js";
import { assertSafeRelativePath } from "../security/paths.js";
import { identifyRepository } from "./repository-identity.js";
import { STORE_METADATA_DIRECTORY, StoreContentService } from "./store-content-service.js";

export class StoreService {
  private readonly content: StoreContentService;

  constructor(
    private readonly root: string,
    private readonly registry: RegistryService,
    private readonly git: GitStoreBackend,
    private readonly audit: AuditService,
  ) { this.content = new StoreContentService(git); }

  lineagePath(lineageId: string): string { return join(this.root, "repositories", `lineage_${lineageId}.git`); }
  ref(storeId: string): string { return `refs/pi-dream/stores/${storeId}`; }

  async createStore(input: { name: string; description: string; scope: StoreScope; scopeId: string; parentStoreId?: string; originatingDreamId?: string; from?: StoreRecord }): Promise<StoreRecord> {
    const id = createId("store");
    const lineageId = input.from?.lineageId ?? createId("lineage");
    const barePath = this.lineagePath(lineageId);
    const ref = this.ref(id);
    const createdAt = now();
    const record: StoreRecord = {
      id, name: input.name, description: input.description, scope: input.scope, scopeId: input.scopeId,
      lineageId, ref, head: "", state: input.parentStoreId ? "candidate" : "active",
      ...(input.parentStoreId ? { parentStoreId: input.parentStoreId } : {}),
      ...(input.originatingDreamId ? { originatingDreamId: input.originatingDreamId } : {}),
      createdAt, updatedAt: createdAt,
    };
    await this.git.ensureBareRepository(barePath);
    if (input.from) {
      await this.git.writeRef(barePath, ref, input.from.head);
      const worktree = join(this.root, "worktrees", "bootstrap", id);
      await this.git.addWorktree(barePath, worktree, input.from.head);
      await this.content.writeStoreMetadata(worktree, record, false);
      const candidateHead = await this.git.commitAll(worktree, `memory: create candidate ${id}`, { "Pi-Dream-Store": id, "Pi-Dream-Parent": input.from.id });
      if (!candidateHead) throw new DreamError("Candidate metadata commit did not change the store", "CANDIDATE_INIT");
      await this.git.writeRef(barePath, ref, candidateHead, input.from.head);
      record.head = candidateHead;
      await this.git.removeWorktree(barePath, worktree);
    } else {
      const worktree = join(this.root, "worktrees", "bootstrap", id);
      await this.content.writeStoreMetadata(worktree, record);
      await this.git.run(["init"], { cwd: worktree });
      await this.git.run(["config", "user.name", "Pi Dream"], { cwd: worktree });
      await this.git.run(["config", "user.email", "pi-dream@localhost"], { cwd: worktree });
      await this.git.run(["add", "-A"], { cwd: worktree });
      await this.git.run(["commit", "-m", `memory: create ${id}`], { cwd: worktree });
      const head = (await this.git.run(["rev-parse", "HEAD"], { cwd: worktree })).stdout;
      await this.git.run(["push", barePath, `HEAD:${ref}`], { cwd: worktree });
      record.head = head;
      await this.git.removeWorktree(barePath, worktree).catch(() => undefined);
    }
    await this.registry.update((value) => { value.stores[id] = record; });
    await this.audit.record("store.created", { storeId: id, scope: record.scope, head: record.head });
    return record;
  }

  async resolveRepositoryStore(repositoryRoot: string): Promise<StoreRecord> {
    const identity = await this.repositoryIdentity(repositoryRoot);
    const pathIdentity = `path:${repositoryRoot}`;
    const existing = (await this.registry.read()).repositoryAliases[identity] ?? (await this.registry.read()).repositoryAliases[pathIdentity];
    if (existing) {
      await this.registry.update((registry) => { registry.repositoryAliases[identity] = existing; registry.repositoryAliases[pathIdentity] = existing; });
      const mapped = await this.registry.store(existing);
      const active = await this.registry.active("repository", mapped.scopeId) ?? mapped;
      if (active.parentStoreId && (active.name !== mapped.name || active.description !== mapped.description)) {
        await this.registry.update((registry) => {
          const current = registry.stores[active.id];
          if (current) { current.name = mapped.name; current.description = mapped.description; }
        });
        return { ...active, name: mapped.name, description: mapped.description };
      }
      return active;
    }
    const name = basename(repositoryRoot);
    const store = await this.createStore({ name, description: `Durable project context for ${name}.`, scope: "repository", scopeId: createId("repo") });
    await this.registry.update((registry) => {
      registry.repositoryAliases[identity] = store.id;
      registry.repositoryAliases[pathIdentity] = store.id;
      registry.activeMappings[`repository:${store.scopeId}`] = { scope: "repository", scopeId: store.scopeId, storeId: store.id, updatedAt: now() };
    });
    return store;
  }

  async repositoryRootsForStore(storeId: string): Promise<string[]> {
    const registry = await this.registry.read();
    const store = registry.stores[storeId];
    const equivalentIds = new Set(Object.values(registry.stores).filter((candidate) => candidate.scope === "repository" && candidate.scopeId === store?.scopeId).map((candidate) => candidate.id));
    return Object.entries(registry.repositoryAliases).filter(([identity, id]) => equivalentIds.has(id) && identity.startsWith("path:")).map(([identity]) => identity.slice(5));
  }

  async exportSnapshot(store: StoreRecord, commit: string, destination: string): Promise<void> {
    const barePath = this.lineagePath(store.lineageId);
    const listing = await this.git.run(["--git-dir", barePath, "ls-tree", "-r", "--name-only", commit]);
    for (const path of listing.stdout.split("\n").filter((value) => value && !value.startsWith(".pi-dream/"))) {
      assertSafeRelativePath(path);
      const output = await this.git.run(["--git-dir", barePath, "show", `${commit}:${path}`]);
      const filePath = join(destination, path);
      await mkdir(join(filePath, ".."), { recursive: true, mode: 0o700 });
      await writeFile(filePath, `${output.stdout}\n`, { encoding: "utf8", mode: 0o400 });
      await chmod(filePath, 0o400);
    }
  }

  async listMemoryDocuments(store: StoreRecord): Promise<string[]> {
    const listing = await this.git.run(["--git-dir", this.lineagePath(store.lineageId), "ls-tree", "-r", "--name-only", store.head]);
    return listing.stdout.split("\n").filter((path) => path && !path.startsWith(`${STORE_METADATA_DIRECTORY}/`)).sort();
  }

  async readMemoryDocument(store: StoreRecord, path: string): Promise<string> {
    assertSafeRelativePath(path);
    return (await this.git.run(["--git-dir", this.lineagePath(store.lineageId), "show", `${store.head}:${path}`])).stdout;
  }

  async repositoryIdentity(repositoryRoot: string): Promise<string> {
    return (await identifyRepository(repositoryRoot, this.git))?.identity ?? `path:${repositoryRoot}`;
  }

  async materialize(store: StoreRecord, worktree: string): Promise<void> {
    await this.git.addWorktree(this.lineagePath(store.lineageId), worktree, store.head);
  }

  async removeMaterialized(store: StoreRecord, worktree: string): Promise<void> {
    await this.git.removeWorktree(this.lineagePath(store.lineageId), worktree);
  }

  async refreshMaterialized(worktree: string, commit: string): Promise<void> { await this.git.resetWorktree(worktree, commit); }
  async materializedStatus(worktree: string): Promise<string> { return this.git.status(worktree); }

  async commitAttachment(store: StoreRecord, worktree: string, sessionId: string, turnIndex: number, model: string, expectedHead = store.head): Promise<string | undefined> {
    await this.content.validateWorktree(worktree, store.id);
    const reservedChanges = await this.git.run(["status", "--porcelain", "--", STORE_METADATA_DIRECTORY], { cwd: worktree });
    if (reservedChanges.stdout) throw new DreamError("Reserved Store metadata was modified by the session", "METADATA_TAMPERED");
    await this.git.run(["add", "-A"], { cwd: worktree });
    await this.content.prepareAttachmentMetadata(worktree, sessionId, turnIndex);
    const commit = await this.git.commitAll(worktree, `memory: update from session ${sessionId} turn ${turnIndex}`, {
      "Pi-Dream-Session": sessionId, "Pi-Dream-Turn": String(turnIndex), "Pi-Dream-Store": store.id, "Pi-Dream-Model": model,
    });
    if (!commit) return undefined;
    try { await this.git.writeRef(this.lineagePath(store.lineageId), store.ref, commit, expectedHead); }
    catch (error) {
      await this.git.writeRef(this.lineagePath(store.lineageId), `refs/pi-dream/recovery/${store.id}/${sessionId}/${turnIndex}`, commit);
      await this.audit.record("store.concurrent_update", { storeId: store.id, sessionId, turnIndex, expectedHead, recoveryCommit: commit });
      throw new DreamError("Store advanced concurrently; your memory commit is retained for recovery", "CONCURRENT_UPDATE");
    }
    await this.registry.update((registry) => { const current = registry.stores[store.id]; if (current) { current.head = commit; current.updatedAt = now(); } });
    await this.audit.record("store.committed", { storeId: store.id, sessionId, turnIndex, oldCommit: expectedHead, newCommit: commit });
    return commit;
  }

  async validateWorktree(worktree: string, expectedStoreId?: string): Promise<void> { return this.content.validateWorktree(worktree, expectedStoreId); }
  async prepareDreamMetadata(worktree: string, dreamId: string): Promise<void> { return this.content.prepareDreamMetadata(worktree, dreamId); }
}
