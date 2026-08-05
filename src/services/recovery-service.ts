import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DreamState } from "../domain/dream.js";
import type { GitStoreBackend } from "../git/backend.js";
import type { DreamService } from "./dream-service.js";
import type { RegistryService } from "./registry-service.js";
import type { StoreService } from "./store-service.js";
import type { WorkspaceState } from "../domain/workspace.js";

export type RecoveryItem =
  | { kind: "dirty_attachment"; sessionId: string; storeId: string; worktreePath: string }
  | { kind: "missing_attachment_worktree"; sessionId: string; storeId: string; worktreePath: string }
  | { kind: "interrupted_dream"; dreamId: string; state: DreamState }
  | { kind: "interrupted_promotion"; dreamId: string }
  | { kind: "store_head_mismatch"; storeId: string; registryHead: string; gitHead?: string }
  | { kind: "orphan_candidate"; storeId: string; dreamId: string }
  | { kind: "orphan_workspace_store"; storeId: string; workspaceId: string }
  | { kind: "lock_present"; path: string; owner: string };

const INTERRUPTED_STATES = new Set<DreamState>(["created", "queued", "running", "verifying", "cancel_requested"]);

export class RecoveryService {
  constructor(
    private readonly root: string,
    private readonly registry: RegistryService,
    private readonly git: GitStoreBackend,
    private readonly dreams: DreamService,
    private readonly stores: StoreService,
  ) {}

  async scan(currentSessionId?: string): Promise<RecoveryItem[]> {
    const registry = await this.registry.read();
    const items: RecoveryItem[] = [];
    for (const [sessionId, attachments] of Object.entries(registry.attachments)) {
      if (sessionId === currentSessionId) continue;
      for (const attachment of attachments) {
        if (!await exists(attachment.worktreePath)) {
          items.push({ kind: "missing_attachment_worktree", sessionId, storeId: attachment.storeId, worktreePath: attachment.worktreePath });
          continue;
        }
        if (await this.git.status(attachment.worktreePath).catch(() => "")) items.push({ kind: "dirty_attachment", sessionId, storeId: attachment.storeId, worktreePath: attachment.worktreePath });
      }
    }

    const manifests = await this.dreams.list();
    const knownDreamIds = new Set(manifests.map((manifest) => manifest.id));
    for (const manifest of manifests) {
      if (manifest.state === "promoting") {
        items.push({ kind: "interrupted_promotion", dreamId: manifest.id });
        continue;
      }
      if (INTERRUPTED_STATES.has(manifest.state) && !this.dreams.isWorkerRunning(manifest.id)) items.push({ kind: "interrupted_dream", dreamId: manifest.id, state: manifest.state });
    }

    const workspaceState = await readFile(join(this.root, "workspaces", "state.json"), "utf8")
      .then((content) => JSON.parse(content) as WorkspaceState)
      .catch(() => undefined);
    const workspaceScopeIds = new Set(Object.values(workspaceState?.workspaces ?? {}).flatMap((workspace) => {
      const target = registry.stores[workspace.targetStore];
      return target ? [target.scopeId] : [];
    }));

    for (const store of Object.values(registry.stores)) {
      const gitHead = await this.git.readRef(this.stores.lineagePath(store.lineageId), store.ref).catch(() => undefined);
      if (gitHead !== store.head) items.push({ kind: "store_head_mismatch", storeId: store.id, registryHead: store.head, ...(gitHead ? { gitHead } : {}) });
      if (store.state === "candidate" && store.originatingDreamId && !knownDreamIds.has(store.originatingDreamId)) items.push({ kind: "orphan_candidate", storeId: store.id, dreamId: store.originatingDreamId });
      if (store.scope === "workspace" && !workspaceScopeIds.has(store.scopeId)) items.push({ kind: "orphan_workspace_store", storeId: store.id, workspaceId: store.scopeId });
    }

    for (const name of await readdir(join(this.root, "locks")).catch(() => [])) {
      if (!name.endsWith(".lock")) continue;
      const path = join(this.root, "locks", name);
      items.push({ kind: "lock_present", path, owner: await readFile(path, "utf8").catch(() => "unknown") });
    }
    return items;
  }
}

async function exists(path: string): Promise<boolean> { return access(path).then(() => true).catch(() => false); }
