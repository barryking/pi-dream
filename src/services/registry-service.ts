import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DreamError } from "../core/errors.js";
import { readJson, writeJsonAtomic } from "../persistence/atomic-json.js";
import type { ActiveMapping, Registry, StoreRecord } from "../domain/store.js";
import { mappingKey } from "../domain/store.js";
import { LockService } from "../persistence/locks.js";

const EMPTY_REGISTRY: Registry = { schemaVersion: 1, stores: {}, activeMappings: {}, repositoryAliases: {}, attachments: {} };

export class RegistryService {
  readonly path: string;
  private readonly locks: LockService;
  constructor(private readonly root: string) { this.path = join(root, "registry.json"); this.locks = new LockService(join(root, "locks")); }

  async initialize(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await access(this.path).catch(() => writeJsonAtomic(this.path, EMPTY_REGISTRY));
  }

  async read(): Promise<Registry> {
    await this.initialize();
    const registry = await readJson<Registry>(this.path);
    if (registry.schemaVersion !== 1) throw new DreamError(`Unsupported registry schema ${String(registry.schemaVersion)}`, "SCHEMA_VERSION");
    return registry;
  }

  async update(mutator: (registry: Registry) => void): Promise<Registry> {
    return this.locks.withLock("registry", async () => {
      const registry = await this.read();
      mutator(registry);
      await writeJsonAtomic(this.path, registry);
      return registry;
    });
  }

  async store(id: string): Promise<StoreRecord> {
    const store = (await this.read()).stores[id];
    if (!store) throw new DreamError(`Unknown Store: ${id}`, "UNKNOWN_STORE");
    return store;
  }

  async active(scope: StoreRecord["scope"], scopeId: string): Promise<StoreRecord | undefined> {
    const registry = await this.read();
    const mapping = registry.activeMappings[mappingKey(scope, scopeId)];
    return mapping ? registry.stores[mapping.storeId] : undefined;
  }

  async setActive(mapping: ActiveMapping): Promise<void> {
    await this.update((registry) => { registry.activeMappings[mappingKey(mapping.scope, mapping.scopeId)] = mapping; });
  }
}
