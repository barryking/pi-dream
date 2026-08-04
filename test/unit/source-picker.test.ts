import assert from "node:assert/strict";
import test from "node:test";
import type { Registry, StoreRecord } from "../../src/domain/store.js";
import { repositoryMemoryOptions } from "../../src/extension/source-picker.js";

function store(id: string, name: string, scopeId: string, state: StoreRecord["state"] = "active"): StoreRecord {
  return {
    id,
    name,
    description: `${name} memory`,
    scope: "repository",
    scopeId,
    lineageId: id,
    ref: `refs/pi-dream/${id}`,
    head: "abc123",
    state,
    createdAt: "2026-08-04T00:00:00.000Z",
    updatedAt: "2026-08-04T00:00:00.000Z",
  };
}

test("repository memory picker shows active repository names without Store IDs", () => {
  const current = store("store_current", "Agent Bench", "agent-bench");
  const docs = store("store_docs", "Docs", "docs");
  const oldDocs = store("store_old_docs", "Docs candidate", "docs", "inactive");
  const registry: Registry = {
    schemaVersion: 1,
    stores: { [current.id]: current, [docs.id]: docs, [oldDocs.id]: oldDocs },
    activeMappings: {
      "repository:agent-bench": { scope: "repository", scopeId: "agent-bench", storeId: current.id, updatedAt: current.updatedAt },
      "repository:docs": { scope: "repository", scopeId: "docs", storeId: docs.id, updatedAt: docs.updatedAt },
    },
    repositoryAliases: {},
    attachments: {},
  };

  assert.deepEqual(repositoryMemoryOptions(registry, current.id, []), [{ label: "Docs", store: docs }]);
});

test("repository memory picker disambiguates duplicate names without exposing Store IDs", () => {
  const first = store("store_one", "API", "github.com/example/api-one");
  const second = store("store_two", "API", "github.com/example/api-two");
  const registry: Registry = {
    schemaVersion: 1,
    stores: { [first.id]: first, [second.id]: second },
    activeMappings: {
      "repository:one": { scope: "repository", scopeId: "one", storeId: first.id, updatedAt: first.updatedAt },
      "repository:two": { scope: "repository", scopeId: "two", storeId: second.id, updatedAt: second.updatedAt },
    },
    repositoryAliases: {},
    attachments: {},
  };

  assert.deepEqual(repositoryMemoryOptions(registry, "store_current", []).map((option) => option.label), [
    "API · github.com/example/api-one",
    "API · github.com/example/api-two",
  ]);
  assert.deepEqual(repositoryMemoryOptions(registry, "store_current", [second.id]).map((option) => option.store.id), [first.id]);
});
