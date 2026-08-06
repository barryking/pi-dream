import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { MemorySearchContext, MemoryStoreVersion } from "../domain/memory-reader.js";
import { DreamMemoryError } from "../domain/memory-reader.js";
import type { Registry, StoreRecord } from "../domain/store.js";
import { mappingKey } from "../domain/store.js";
import type { WorkspaceState } from "../domain/workspace.js";
import type { GitStoreBackend } from "../git/backend.js";
import { identifyRepository } from "./repository-identity.js";

interface DreamState {
  registry: Registry;
  workspaces: WorkspaceState;
}

const EMPTY_WORKSPACES: WorkspaceState = { schemaVersion: 1, workspaces: {}, primaryByRepositoryScope: {} };

/** Reads provider state without initializing, locking, auditing, or repairing it. */
export class ReadOnlyDreamState {
  constructor(private readonly root: string, private readonly git: GitStoreBackend) {}

  async assertAvailable(): Promise<void> {
    await this.readState();
  }

  async discover(cwd: string): Promise<MemorySearchContext> {
    const repository = await identifyRepository(cwd, this.git);
    if (!repository) throw new DreamMemoryError(`No Git repository contains ${cwd}`, "REPOSITORY_NOT_FOUND");
    const state = await this.readState();
    const anchor = repositoryStoreForIdentity(state.registry, repository.identity, `path:${repository.root}`);
    if (!anchor) throw new DreamMemoryError("Pi Dream has not initialized memory for this repository", "REPOSITORY_NOT_MANAGED");
    const repositoryStore = activeStore(state.registry, anchor);
    const stores = [publicVersion(repositoryStore)];
    const shared = primaryWorkspaceStore(state, anchor.scopeId);
    if (shared) stores.push(publicVersion(shared));
    return { repositoryIdentity: repository.identity, stores };
  }

  async validateContext(context: MemorySearchContext): Promise<Array<{ version: MemoryStoreVersion; record: StoreRecord }>> {
    if (!context || typeof context.repositoryIdentity !== "string" || !Array.isArray(context.stores) || context.stores.length < 1 || context.stores.length > 2) {
      throw new DreamMemoryError("Memory search context is invalid", "INVALID_CONTEXT");
    }
    const state = await this.readState();
    const anchor = repositoryStoreForIdentity(state.registry, context.repositoryIdentity);
    if (!anchor) throw new DreamMemoryError("Memory search context is not associated with a managed repository", "INVALID_CONTEXT");
    const primary = primaryWorkspaceStore(state, anchor.scopeId);
    const allowedScopeIds = new Map<string, string>([["repository", anchor.scopeId]]);
    if (primary) allowedScopeIds.set("workspace", primary.scopeId);
    const seenScopes = new Set<string>();

    return context.stores.map((version) => {
      assertVersion(version);
      if (seenScopes.has(version.scope)) throw new DreamMemoryError("Memory search context repeats a Store scope", "INVALID_CONTEXT");
      seenScopes.add(version.scope);
      const record = state.registry.stores[version.storeId];
      if (!record || record.scope !== version.scope || record.scopeId !== allowedScopeIds.get(version.scope)) {
        throw new DreamMemoryError("Memory search context contains an unrelated Store", "INVALID_CONTEXT");
      }
      if (record.state === "candidate" || record.state === "discarded") {
        throw new DreamMemoryError("Memory search context contains an unavailable Store version", "INVALID_CONTEXT");
      }
      return { version: structuredClone(version), record };
    }).sort((left, right) => scopeOrder(left.version.scope) - scopeOrder(right.version.scope)
      || compareText(left.version.name, right.version.name)
      || compareText(left.version.storeId, right.version.storeId));
  }

  async store(reference: { storeId: string; storeName: string; storeScope: "repository" | "workspace"; commit: string }): Promise<StoreRecord> {
    const { registry } = await this.readState();
    const record = registry.stores[reference.storeId];
    if (!record || record.scope !== reference.storeScope || (record.state !== "active" && record.state !== "inactive" && record.state !== "archived")) {
      throw new DreamMemoryError("Memory document reference does not identify a readable Store", "INVALID_REFERENCE");
    }
    assertCommit(reference.commit, "INVALID_REFERENCE");
    return record;
  }

  private async readState(): Promise<DreamState> {
    const registryPath = join(this.root, "registry.json");
    const rootExists = await stat(this.root).then((value) => value.isDirectory()).catch(() => false);
    const registryExists = await stat(registryPath).then((value) => value.isFile()).catch(() => false);
    if (!rootExists || !registryExists) {
      throw new DreamMemoryError("Pi Dream has not initialized its local provider", "DREAM_NOT_INITIALIZED");
    }
    try {
      const registry = JSON.parse(await readFile(registryPath, "utf8")) as Registry;
      if (registry.schemaVersion !== 1 || !isRecord(registry.stores) || !isRecord(registry.activeMappings) || !isRecord(registry.repositoryAliases)) {
        throw new Error("Unsupported or malformed registry");
      }
      const workspacePath = join(this.root, "workspaces", "state.json");
      const workspaces = await readFile(workspacePath, "utf8")
        .then((value) => JSON.parse(value) as WorkspaceState)
        .catch((error: unknown) => isMissingFile(error) ? structuredClone(EMPTY_WORKSPACES) : Promise.reject(error));
      if (workspaces.schemaVersion !== 1 || !isRecord(workspaces.workspaces) || !isRecord(workspaces.primaryByRepositoryScope)) {
        throw new Error("Unsupported or malformed Workspace state");
      }
      return { registry, workspaces };
    } catch (error) {
      if (error instanceof DreamMemoryError) throw error;
      throw new DreamMemoryError("Pi Dream's local provider state is unreadable", "DREAM_PROVIDER_UNHEALTHY", { cause: error });
    }
  }
}

export function assertCommit(value: string, code: "INVALID_CONTEXT" | "INVALID_REFERENCE"): void {
  if (!/^[0-9a-f]{40,64}$/.test(value)) throw new DreamMemoryError("Store commit is invalid", code);
}

function repositoryStoreForIdentity(registry: Registry, ...identities: string[]): StoreRecord | undefined {
  const storeId = identities.map((identity) => registry.repositoryAliases[identity]).find(Boolean);
  if (!storeId) return undefined;
  const store = registry.stores[storeId];
  return store?.scope === "repository" ? store : undefined;
}

function activeStore(registry: Registry, anchor: StoreRecord): StoreRecord {
  const mapped = registry.activeMappings[mappingKey(anchor.scope, anchor.scopeId)];
  const store = registry.stores[mapped?.storeId ?? anchor.id];
  if (!store || store.scope !== anchor.scope || store.scopeId !== anchor.scopeId || store.state !== "active") {
    throw new DreamMemoryError("Pi Dream's active Store mapping is unhealthy", "DREAM_PROVIDER_UNHEALTHY");
  }
  return store;
}

function primaryWorkspaceStore(state: DreamState, repositoryScopeId: string): StoreRecord | undefined {
  const workspaceId = state.workspaces.primaryByRepositoryScope[repositoryScopeId];
  if (!workspaceId) return undefined;
  const workspace = state.workspaces.workspaces[workspaceId];
  const target = workspace ? state.registry.stores[workspace.targetStore] : undefined;
  if (!workspace || !target || target.scope !== "workspace" || target.scopeId !== workspace.id) {
    throw new DreamMemoryError("Pi Dream's Primary shared-memory mapping is unhealthy", "DREAM_PROVIDER_UNHEALTHY");
  }
  return activeStore(state.registry, target);
}

function publicVersion(store: StoreRecord): MemoryStoreVersion {
  assertCommit(store.head, "INVALID_CONTEXT");
  return { storeId: store.id, name: store.name, scope: store.scope as "repository" | "workspace", commit: store.head };
}

function assertVersion(version: MemoryStoreVersion): void {
  if (!version || typeof version.storeId !== "string" || typeof version.name !== "string" || (version.scope !== "repository" && version.scope !== "workspace")) {
    throw new DreamMemoryError("Store version is invalid", "INVALID_CONTEXT");
  }
  assertCommit(version.commit, "INVALID_CONTEXT");
}

function scopeOrder(scope: string): number { return scope === "repository" ? 0 : 1; }
function compareText(left: string, right: string): number { return left < right ? -1 : left > right ? 1 : 0; }
function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function isMissingFile(error: unknown): boolean { return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT"); }
