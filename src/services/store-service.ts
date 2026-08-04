import { appendFile, chmod, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { createId, now } from "../core/ids.js";
import { DreamError } from "../core/errors.js";
import type { StoreRecord, StoreScope } from "../domain/store.js";
import { GitStoreBackend } from "../git/backend.js";
import { RegistryService } from "./registry-service.js";
import { AuditService } from "./audit-service.js";
import { assertNoSymlinks, assertSafeRelativePath } from "../security/paths.js";
import { findSecret } from "../security/secrets.js";
import { identifyRepository } from "./repository-identity.js";

const MAX_DOCUMENT_BYTES = 100 * 1024;
const RESERVED = ".pi-dream";

export class StoreService {
  constructor(
    private readonly root: string,
    private readonly registry: RegistryService,
    private readonly git: GitStoreBackend,
    private readonly audit: AuditService,
  ) {}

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
      await this.writeStoreMetadata(worktree, record, false);
      const candidateHead = await this.git.commitAll(worktree, `memory: create candidate ${id}`, { "Pi-Dream-Store": id, "Pi-Dream-Parent": input.from.id });
      if (!candidateHead) throw new DreamError("Candidate metadata commit did not change the store", "CANDIDATE_INIT");
      await this.git.writeRef(barePath, ref, candidateHead, input.from.head);
      record.head = candidateHead;
      await this.git.removeWorktree(barePath, worktree);
    } else {
      const worktree = join(this.root, "worktrees", "bootstrap", id);
      await mkdir(join(worktree, RESERVED), { recursive: true, mode: 0o700 });
      await this.writeStoreMetadata(worktree, record);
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
    return listing.stdout.split("\n").filter((path) => path && !path.startsWith(`${RESERVED}/`)).sort();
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
    await this.validateWorktree(worktree, store.id);
    const reservedChanges = await this.git.run(["status", "--porcelain", "--", RESERVED], { cwd: worktree });
    if (reservedChanges.stdout) throw new DreamError("Reserved Store metadata was modified by the session", "METADATA_TAMPERED");
    await this.git.run(["add", "-A"], { cwd: worktree });
    await this.updateMemoryMetadata(worktree, { sessionId, turnIndex });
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

  async validateWorktree(worktree: string, expectedStoreId?: string): Promise<void> {
    await assertNoSymlinks(worktree);
    const metadata = JSON.parse(await readFile(join(worktree, RESERVED, "store.json"), "utf8")) as { schemaVersion?: number; id?: string };
    if (metadata.schemaVersion !== 1 || !metadata.id || (expectedStoreId && metadata.id !== expectedStoreId)) throw new DreamError("Reserved Store metadata was modified", "METADATA_TAMPERED");
    const paths = await listFiles(worktree);
    const documents = paths.filter((path) => !path.startsWith(`${RESERVED}/`));
    if (documents.length > 2000) throw new DreamError("Store exceeds 2,000 documents", "STORE_LIMIT");
    for (const path of paths) {
      assertSafeRelativePath(path);
      if (path.length > 512) throw new DreamError(`Store path is too long: ${path}`, "PATH_LIMIT");
      if (path.split("/").length > 16) throw new DreamError(`Store path is too deep: ${path}`, "PATH_DEPTH");
      const content = await readFile(join(worktree, path));
      if (content.byteLength > MAX_DOCUMENT_BYTES) throw new DreamError(`Document is too large: ${path}`, "DOCUMENT_LIMIT");
      const text = content.toString("utf8");
      if (Buffer.from(text, "utf8").compare(content) !== 0) throw new DreamError(`Document is not UTF-8: ${path}`, "INVALID_ENCODING");
      const secret = findSecret(text);
      if (secret) throw new DreamError(`Potential secret found in ${path}`, "SECRET_DETECTED");
    }
  }

  async writeStoreMetadata(worktree: string, store: StoreRecord, initialize = true): Promise<void> {
    await mkdir(join(worktree, RESERVED), { recursive: true, mode: 0o700 });
    await writeFile(join(worktree, RESERVED, "store.json"), `${JSON.stringify({ schemaVersion: 1, id: store.id, lineageId: store.lineageId, parentStoreId: store.parentStoreId, originatingDreamId: store.originatingDreamId }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    if (!initialize) return;
    await writeFile(join(worktree, RESERVED, "memories.json"), "{\n  \"schemaVersion\": 1,\n  \"paths\": {},\n  \"retired\": {}\n}\n", { encoding: "utf8", mode: 0o600 });
    await writeFile(join(worktree, RESERVED, "provenance.jsonl"), "", { encoding: "utf8", mode: 0o600 });
  }

  async prepareDreamMetadata(worktree: string, dreamId: string): Promise<void> {
    await this.git.run(["add", "-A"], { cwd: worktree });
    await this.updateMemoryMetadata(worktree, { dreamId });
  }

  private async updateMemoryMetadata(worktree: string, source: { sessionId: string; turnIndex: number } | { dreamId: string }): Promise<void> {
    const status = await this.git.status(worktree);
    if (!status) return;
    const metadataPath = join(worktree, RESERVED, "memories.json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8")) as { schemaVersion: 1; paths: Record<string, string>; retired?: Record<string, string> };
    metadata.retired ??= {};
    const nameStatus = (await this.git.run(["diff", "--cached", "--name-status", "--find-renames", "HEAD"], { cwd: worktree })).stdout.split("\n").filter(Boolean);
    for (const line of nameStatus) {
      const [statusCode, oldPath, newPath] = line.split("\t");
      if (statusCode?.startsWith("R") && oldPath && newPath && metadata.paths[oldPath]) {
        metadata.paths[newPath] = metadata.paths[oldPath];
        delete metadata.paths[oldPath];
      }
    }
    const currentDocuments = (await listFiles(worktree)).filter((path) => path !== ".git" && !path.startsWith(`${RESERVED}/`));
    const current = new Set(currentDocuments);
    for (const path of currentDocuments) metadata.paths[path] ??= createId("memory");
    for (const [path, id] of Object.entries(metadata.paths)) {
      if (!current.has(path)) { metadata.retired[path] = id; delete metadata.paths[path]; }
    }
    await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    const changedPaths = [...new Set(nameStatus.flatMap((line) => {
      const [statusCode, first, second] = line.split("\t");
      return statusCode?.startsWith("R") ? [second ?? first] : [first];
    }))].filter((path): path is string => Boolean(path && path !== ".git" && !path.startsWith(`${RESERVED}/`)));
    for (const path of changedPaths) {
      await appendFile(join(worktree, RESERVED, "provenance.jsonl"), `${JSON.stringify({ memoryId: metadata.paths[path] ?? metadata.retired[path], path, ...source, recordedAt: now() })}\n`, { encoding: "utf8", mode: 0o600 });
    }
  }
}

async function listFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current)) {
      const absolute = join(current, entry);
      const info = await stat(absolute);
      if (info.isDirectory()) await walk(absolute);
      else if (info.isFile()) files.push(relative(root, absolute));
    }
  }
  await walk(root);
  return files;
}
