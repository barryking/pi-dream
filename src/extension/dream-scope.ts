import type { DreamManifest } from "../domain/dream.js";
import { mappingKey, type Registry, type StoreRecord } from "../domain/store.js";
import type { WorkspaceManifest } from "../domain/workspace.js";
import { DreamError } from "../core/errors.js";

export interface WorkspaceMembershipView {
  manifest: WorkspaceManifest;
  primary: boolean;
}

export function resolveWorkspaceMembership(memberships: WorkspaceMembershipView[], selector: string): WorkspaceMembershipView | undefined {
  const exactId = memberships.find((item) => item.manifest.id === selector);
  if (exactId) return exactId;
  const named = memberships.filter((item) => item.manifest.name === selector);
  if (named.length > 1) throw new DreamError(`More than one connected shared memory is named “${selector}”. Use its Workspace ID from /dream workspace list.`, "AMBIGUOUS_WORKSPACE");
  return named[0];
}

export function workspaceScopeOptions(memberships: WorkspaceMembershipView[]): Array<{ label: string; membership: WorkspaceMembershipView }> {
  const bases = memberships.map((item) => `${item.primary ? "Primary shared memory" : "Shared memory"}: ${item.manifest.name}`);
  const counts = new Map<string, number>();
  for (const base of bases) counts.set(base, (counts.get(base) ?? 0) + 1);
  const occurrences = new Map<string, number>();
  return memberships.map((membership, index) => {
    const base = bases[index]!;
    const occurrence = (occurrences.get(base) ?? 0) + 1;
    occurrences.set(base, occurrence);
    return { label: counts.get(base) === 1 ? base : `${base} · ${occurrence}`, membership };
  });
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
