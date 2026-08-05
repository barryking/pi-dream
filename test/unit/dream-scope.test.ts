import assert from "node:assert/strict";
import test from "node:test";
import type { DreamManifest } from "../../src/domain/dream.js";
import type { Registry, StoreRecord } from "../../src/domain/store.js";
import type { WorkspaceManifest } from "../../src/domain/workspace.js";
import { dreamsForRepository, resolveWorkspaceMembership, workspaceScopeOptions } from "../../src/extension/dream-scope.js";

function store(id: string, name: string, scope: StoreRecord["scope"], scopeId: string): StoreRecord {
  return {
    id,
    name,
    description: `${name} memory`,
    scope,
    scopeId,
    lineageId: id,
    ref: `refs/pi-dream/${id}`,
    head: "abc123",
    state: "active",
    createdAt: "2026-08-04T00:00:00.000Z",
    updatedAt: "2026-08-04T00:00:00.000Z",
  };
}

function dream(id: string, targetStoreId: string, state: DreamManifest["state"] = "succeeded"): DreamManifest {
  return {
    schemaVersion: 1,
    id,
    state,
    targetStoreId,
    targetCommit: "abc123",
    candidateStoreId: `candidate_${id}`,
    sourceStores: [],
    sessionIds: ["session-1"],
    sessions: [],
    createdAt: "2026-08-04T00:00:00.000Z",
    updatedAt: "2026-08-04T00:00:00.000Z",
  };
}

test("dream browser includes the repository and its connected shared memories only", () => {
  const repository = store("store_api", "API", "repository", "github.com/example/api");
  const oldRepository = store("store_api_old", "API", "repository", repository.scopeId);
  const unrelated = store("store_weather", "Weather", "repository", "github.com/example/weather");
  const shared = store("store_shared", "API + Web", "workspace", "workspace_api_web");
  const otherShared = store("store_other_shared", "Weather + Mobile", "workspace", "workspace_weather_mobile");
  const stores = Object.fromEntries([repository, oldRepository, unrelated, shared, otherShared].map((item) => [item.id, item]));
  const registry: Registry = { schemaVersion: 1, stores, activeMappings: {}, repositoryAliases: {}, attachments: {} };
  const workspace: WorkspaceManifest = {
    schemaVersion: 1,
    id: "workspace_api_web",
    name: "API + Web",
    targetStore: shared.id,
    repositories: [{ repositoryIdentity: repository.scopeId, storeId: repository.id }],
    connections: [{ from: repository.id, to: shared.id }],
  };
  const dreams = [
    dream("current-repository", repository.id),
    dream("older-repository-version", oldRepository.id, "promoted"),
    dream("connected-shared", shared.id),
    dream("unrelated-repository", unrelated.id),
    dream("unrelated-shared", otherShared.id),
  ];

  assert.deepEqual(
    dreamsForRepository(dreams, registry, repository, [{ manifest: workspace, primary: true }]).map((item) => item.id),
    ["current-repository", "older-repository-version", "connected-shared"],
  );
});

test("dream browser does not expose dreams whose target Store is unknown", () => {
  const repository = store("store_api", "API", "repository", "github.com/example/api");
  const registry: Registry = {
    schemaVersion: 1,
    stores: { [repository.id]: repository },
    activeMappings: {},
    repositoryAliases: {},
    attachments: {},
  };

  assert.deepEqual(dreamsForRepository([dream("missing", "store_missing")], registry, repository, []), []);
});

test("workspace scope choices map overlapping names to the selected Workspace", () => {
  const payments = { manifest: workspace("workspace_payments", "Payments"), primary: false };
  const corePayments = { manifest: workspace("workspace_core_payments", "Core Payments"), primary: false };
  const options = workspaceScopeOptions([payments, corePayments]);

  assert.equal(options.find((item) => item.label === "Shared memory: Core Payments")?.membership.manifest.id, corePayments.manifest.id);
  assert.equal(resolveWorkspaceMembership([payments, corePayments], "Core Payments")?.manifest.id, corePayments.manifest.id);
});

test("duplicate Workspace names require an ID and receive distinct UI labels", () => {
  const first = { manifest: workspace("workspace_first", "Payments"), primary: false };
  const second = { manifest: workspace("workspace_second", "Payments"), primary: false };
  const options = workspaceScopeOptions([first, second]);

  assert.deepEqual(options.map((item) => item.label), ["Shared memory: Payments · 1", "Shared memory: Payments · 2"]);
  assert.throws(() => resolveWorkspaceMembership([first, second], "Payments"), /More than one connected shared memory/);
  assert.equal(resolveWorkspaceMembership([first, second], second.manifest.id)?.manifest.id, second.manifest.id);
});

function workspace(id: string, name: string): WorkspaceManifest {
  return { schemaVersion: 1, id, name, targetStore: `store_${id}`, repositories: [], connections: [] };
}
