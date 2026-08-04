import type { Registry, StoreRecord } from "../domain/store.js";

export const NO_ADDITIONAL_MEMORY = "No additional memory";
export const USE_REPOSITORY_MEMORY = "Use memory from another repository for this dream";

export interface RepositoryMemoryOption {
  label: string;
  store: StoreRecord;
}

export function repositoryMemoryOptions(
  registry: Registry,
  targetStoreId: string,
  includedStoreIds: readonly string[],
): RepositoryMemoryOption[] {
  const excluded = new Set([targetStoreId, ...includedStoreIds]);
  const stores = Object.values(registry.activeMappings)
    .filter((mapping) => mapping.scope === "repository")
    .map((mapping) => registry.stores[mapping.storeId])
    .filter((store): store is StoreRecord => store !== undefined)
    .filter((store) => store.state === "active" && !excluded.has(store.id))
    .sort((left, right) => left.name.localeCompare(right.name));

  const nameCounts = new Map<string, number>();
  for (const store of stores) nameCounts.set(store.name, (nameCounts.get(store.name) ?? 0) + 1);

  return stores.map((store) => ({
    label: nameCounts.get(store.name) === 1 ? store.name : `${store.name} · ${store.scopeId}`,
    store,
  }));
}
