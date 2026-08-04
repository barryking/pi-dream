import type { DreamManifest } from "../domain/dream.js";
import { mappingKey, type Registry, type StoreRecord } from "../domain/store.js";
import type { WorkspaceManifest } from "../domain/workspace.js";

export interface WorkspaceMembershipView {
  manifest: WorkspaceManifest;
  primary: boolean;
}

/**
 * Keep the default dream browser local to the repository and the shared
 * memories it can actually use. Store IDs may change after promotion, so
 * membership is compared by stable scope rather than by a particular version.
 */
export function dreamsForRepository(
  dreams: DreamManifest[],
  registry: Registry,
  repository: StoreRecord,
  memberships: WorkspaceMembershipView[],
): DreamManifest[] {
  const visibleScopes = new Set([mappingKey(repository.scope, repository.scopeId)]);
  for (const membership of memberships) {
    const sharedStore = registry.stores[membership.manifest.targetStore];
    if (sharedStore) visibleScopes.add(mappingKey(sharedStore.scope, sharedStore.scopeId));
  }

  return dreams.filter((dream) => {
    const target = registry.stores[dream.targetStoreId];
    return target ? visibleScopes.has(mappingKey(target.scope, target.scopeId)) : false;
  });
}
