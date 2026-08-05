import { access, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { createId, now } from "../core/ids.js";
import { DreamError } from "../core/errors.js";
import type { StoreRecord } from "../domain/store.js";
import type { WorkspaceManifest, WorkspaceState } from "../domain/workspace.js";
import { writeJsonAtomic, readJson } from "../persistence/atomic-json.js";
import { LockService } from "../persistence/locks.js";
import { AuditService } from "./audit-service.js";
import { RegistryService } from "./registry-service.js";
import { StoreService } from "./store-service.js";

const EMPTY_STATE: WorkspaceState = { schemaVersion: 1, workspaces: {}, primaryByRepositoryScope: {} };

export function validateWorkspace(manifest: WorkspaceManifest, knownStoreIds: Set<string>): void {
  if (manifest.schemaVersion !== 1) throw new DreamError("Unsupported Workspace schema", "SCHEMA_VERSION");
  if (!knownStoreIds.has(manifest.targetStore)) throw new DreamError("Workspace target Store is unknown", "UNKNOWN_STORE");
  const identities = new Set<string>();
  for (const membership of manifest.repositories) {
    if (identities.has(membership.repositoryIdentity)) throw new DreamError("Duplicate repository identity", "DUPLICATE_REPOSITORY");
    if (!knownStoreIds.has(membership.storeId)) throw new DreamError(`Unknown Store: ${membership.storeId}`, "UNKNOWN_STORE");
    identities.add(membership.repositoryIdentity);
  }
  const graph = new Map<string, string[]>();
  for (const connection of manifest.connections) {
    if (connection.from === connection.to) throw new DreamError("Workspace connection cannot point to itself", "CONNECTION_CYCLE");
    if (!knownStoreIds.has(connection.from) || !knownStoreIds.has(connection.to)) throw new DreamError("Connection references unknown Store", "UNKNOWN_STORE");
    graph.set(connection.from, [...(graph.get(connection.from) ?? []), connection.to]);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (node: string): void => {
    if (visiting.has(node)) throw new DreamError("Workspace connections must be acyclic", "CONNECTION_CYCLE");
    if (visited.has(node)) return;
    visiting.add(node);
    for (const next of graph.get(node) ?? []) visit(next);
    visiting.delete(node);
    visited.add(node);
  };
  for (const node of graph.keys()) visit(node);
}

export interface ConnectionPreview {
  workspaceName: string;
  currentName: string;
  otherName: string;
  text: string;
}

export class WorkspaceService {
  private readonly statePath: string;
  private readonly locks: LockService;

  constructor(
    private readonly root: string,
    private readonly registry: RegistryService,
    private readonly stores: StoreService,
    private readonly audit: AuditService,
  ) {
    this.statePath = join(root, "workspaces", "state.json");
    this.locks = new LockService(join(root, "locks"));
  }

  async save(manifest: WorkspaceManifest): Promise<void> {
    await this.locks.withLock("workspaces", async () => {
      const state = await this.readState();
      state.workspaces[manifest.id] = manifest;
      await this.writeState(state);
    });
  }

  async load(id: string): Promise<WorkspaceManifest> {
    const workspace = (await this.readState()).workspaces[id];
    if (!workspace) throw new DreamError(`Unknown Workspace: ${id}`, "UNKNOWN_WORKSPACE");
    return structuredClone(workspace);
  }

  async list(): Promise<WorkspaceManifest[]> { return Object.values((await this.readState()).workspaces).map((workspace) => structuredClone(workspace)); }

  async create(name: string): Promise<WorkspaceManifest> {
    const workspace = await this.locks.withLock("workspaces", async () => {
      const state = await this.readState();
      const created = await this.createInState(name, state);
      await this.writeState(state);
      return created;
    });
    await this.audit.record("workspace.created", { workspaceId: workspace.id, targetStoreId: workspace.targetStore });
    return workspace;
  }

  async addRepository(workspaceId: string, repositoryRoot: string, primary = false): Promise<WorkspaceManifest> {
    const store = await this.stores.resolveRepositoryStore(repositoryRoot);
    const identity = await this.stores.repositoryIdentity(repositoryRoot);
    const workspace = await this.locks.withLock("workspaces", async () => {
      const state = await this.readState();
      const current = requireWorkspace(state, workspaceId);
      replaceRepository(current, identity, store.id);
      upsertConnection(current, store.id, current.targetStore);
      if (primary) state.primaryByRepositoryScope[store.scopeId] = current.id;
      await this.writeState(state);
      return structuredClone(current);
    });
    await this.audit.record("workspace.repository_added", { workspaceId, repositoryStoreId: store.id, primary });
    return workspace;
  }

  preview(currentRoot: string, otherRoot: string, workspaceName?: string): ConnectionPreview {
    const currentName = basename(currentRoot);
    const otherName = basename(otherRoot);
    const name = workspaceName ?? suggestWorkspaceName(currentRoot, otherRoot);
    const branchWidth = Math.max(currentName.length, otherName.length);
    const currentBranch = currentName.padEnd(branchWidth);
    const otherBranch = otherName.padEnd(branchWidth);
    return {
      workspaceName: name,
      currentName,
      otherName,
      text: `Share memory through “${name}”\n\n${currentBranch} ─┐\n${otherBranch} ─┴─> ${name} shared memory\n\nIn ${currentName} sessions:\n  ${currentName} memory  read/write\n  ${name} shared memory  read-only when Primary\n\nDreams for this shared memory may read both repository memories.\nRepository memories remain separate and unchanged.`,
    };
  }

  async connect(input: { currentRoot: string; otherRoot: string; workspaceName?: string; makePrimary?: boolean }): Promise<WorkspaceManifest> {
    const current = await this.stores.resolveRepositoryStore(input.currentRoot);
    const other = await this.stores.resolveRepositoryStore(input.otherRoot);
    if (current.id === other.id) throw new DreamError("Choose a different repository", "SAME_REPOSITORY");
    const currentIdentity = await this.stores.repositoryIdentity(input.currentRoot);
    const otherIdentity = await this.stores.repositoryIdentity(input.otherRoot);
    const makePrimary = input.makePrimary ?? true;
    const workspace = await this.locks.withLock("workspaces", async () => {
      const state = await this.readState();
      const registry = await this.registry.read();
      const existing = Object.values(state.workspaces).filter((candidate) => {
        const scopes = new Set(candidate.repositories.map((item) => registry.stores[item.storeId]?.scopeId).filter(Boolean));
        return scopes.has(current.scopeId) && scopes.has(other.scopeId);
      });
      if (existing.length > 1) throw new DreamError("These repositories already share more than one memory; manage the existing connections explicitly", "AMBIGUOUS_WORKSPACE");
      const next = existing[0] ?? await this.createInState(input.workspaceName ?? suggestWorkspaceName(input.currentRoot, input.otherRoot), state);
      replaceRepository(next, currentIdentity, current.id);
      replaceRepository(next, otherIdentity, other.id);
      upsertConnection(next, current.id, next.targetStore);
      upsertConnection(next, other.id, next.targetStore);
      if (makePrimary) {
        state.primaryByRepositoryScope[current.scopeId] = next.id;
        state.primaryByRepositoryScope[other.scopeId] = next.id;
      }
      await this.writeState(state);
      return structuredClone(next);
    });
    await this.audit.record("workspace.connected", { workspaceId: workspace.id, repositoryStoreIds: [current.id, other.id], primaryRepositoryStoreId: makePrimary ? current.id : undefined });
    return workspace;
  }

  async disconnect(repositoryStore: StoreRecord, workspaceId: string): Promise<WorkspaceManifest> {
    const workspace = await this.locks.withLock("workspaces", async () => {
      const state = await this.readState();
      const current = requireWorkspace(state, workspaceId);
      const registry = await this.registry.read();
      const matchingIds = current.repositories.filter((item) => registry.stores[item.storeId]?.scopeId === repositoryStore.scopeId).map((item) => item.storeId);
      current.repositories = current.repositories.filter((item) => !matchingIds.includes(item.storeId));
      current.connections = current.connections.filter((item) => !matchingIds.includes(item.from));
      if (state.primaryByRepositoryScope[repositoryStore.scopeId] === workspaceId) {
        const replacement = Object.values(state.workspaces).find((candidate) => candidate.id !== workspaceId && candidate.repositories.some((item) => registry.stores[item.storeId]?.scopeId === repositoryStore.scopeId));
        if (replacement) state.primaryByRepositoryScope[repositoryStore.scopeId] = replacement.id;
        else delete state.primaryByRepositoryScope[repositoryStore.scopeId];
      }
      await this.writeState(state);
      return structuredClone(current);
    });
    await this.audit.record("workspace.disconnected", { workspaceId, repositoryStoreId: repositoryStore.id });
    return workspace;
  }

  async memberships(repositoryStore: StoreRecord): Promise<Array<{ manifest: WorkspaceManifest; primary: boolean }>> {
    const registry = await this.registry.read();
    const state = await this.readState();
    return Object.values(state.workspaces).filter((manifest) => manifest.repositories.some((item) => registry.stores[item.storeId]?.scopeId === repositoryStore.scopeId))
      .map((manifest) => ({ manifest: structuredClone(manifest), primary: state.primaryByRepositoryScope[repositoryStore.scopeId] === manifest.id }));
  }

  async primaryStore(repositoryStore: StoreRecord): Promise<StoreRecord | undefined> {
    const primary = (await this.memberships(repositoryStore)).find((item) => item.primary);
    if (!primary) return undefined;
    return this.activeStore(primary.manifest);
  }

  /**
   * `targetStore` is the Workspace's stable lineage anchor. Its active mapping
   * selects the version future sessions and dreams must actually use.
   */
  async activeStore(workspace: WorkspaceManifest): Promise<StoreRecord> {
    const target = await this.registry.store(workspace.targetStore);
    return await this.registry.active("workspace", target.scopeId) ?? target;
  }

  private async createInState(name: string, state: WorkspaceState): Promise<WorkspaceManifest> {
    const id = createId("workspace");
    const target = await this.stores.createStore({ name, description: `Durable shared memory for ${name}.`, scope: "workspace", scopeId: id });
    const workspace: WorkspaceManifest = { schemaVersion: 1, id, name, targetStore: target.id, repositories: [], connections: [] };
    await this.registry.setActive({ scope: "workspace", scopeId: id, storeId: target.id, updatedAt: now() });
    state.workspaces[id] = workspace;
    return workspace;
  }

  private async readState(): Promise<WorkspaceState> {
    if (!await access(this.statePath).then(() => true).catch(() => false)) return structuredClone(EMPTY_STATE);
    const state = await readJson<WorkspaceState>(this.statePath);
    if (state.schemaVersion !== 1) throw new DreamError("Unsupported Workspace state schema", "SCHEMA_VERSION");
    return state;
  }

  private async writeState(state: WorkspaceState): Promise<void> {
    const registry = await this.registry.read();
    for (const workspace of Object.values(state.workspaces)) validateWorkspace(workspace, new Set(Object.keys(registry.stores)));
    await mkdir(join(this.root, "workspaces"), { recursive: true, mode: 0o700 });
    await writeJsonAtomic(this.statePath, state);
  }
}

function requireWorkspace(state: WorkspaceState, id: string): WorkspaceManifest {
  const workspace = state.workspaces[id];
  if (!workspace) throw new DreamError(`Unknown Workspace: ${id}`, "UNKNOWN_WORKSPACE");
  return workspace;
}

function replaceRepository(manifest: WorkspaceManifest, repositoryIdentity: string, storeId: string): void {
  const existing = manifest.repositories.find((item) => item.repositoryIdentity === repositoryIdentity || item.storeId === storeId);
  if (existing) {
    const oldStoreId = existing.storeId;
    existing.repositoryIdentity = repositoryIdentity;
    existing.storeId = storeId;
    if (oldStoreId !== storeId) manifest.connections = manifest.connections.filter((item) => item.from !== oldStoreId);
  } else manifest.repositories.push({ repositoryIdentity, storeId });
}

function upsertConnection(manifest: WorkspaceManifest, from: string, to: string): void {
  if (!manifest.connections.some((item) => item.from === from && item.to === to)) manifest.connections.push({ from, to });
}

function suggestWorkspaceName(currentRoot: string, otherRoot: string): string { return `${title(basename(currentRoot))} + ${title(basename(otherRoot))}`; }
function title(value: string): string { return value.replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()); }
