import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { DreamManifest } from "../../src/domain/dream.ts";
import type { StoreRecord } from "../../src/domain/store.ts";
import { registerDreamCommand } from "../../src/extension/dream-command.ts";
import type { Runtime } from "../../src/extension/runtime.ts";

test("leaving View memory returns to the Dream home", async () => {
  const repository: StoreRecord = {
    id: "store_repository",
    name: "Agent Bench",
    description: "Agent Bench memory",
    scope: "repository",
    scopeId: "repo_agent_bench",
    lineageId: "lineage_agent_bench",
    ref: "refs/pi-dream/store_repository",
    head: "abc123",
    state: "active",
    createdAt: "2026-08-04T00:00:00.000Z",
    updatedAt: "2026-08-04T00:00:00.000Z",
  };
  const registry = {
    schemaVersion: 1 as const,
    stores: { [repository.id]: repository },
    activeMappings: {},
    repositoryAliases: {},
    attachments: { "session-one": [{ storeId: repository.id }] },
  };
  const runtime = {
    registry: { read: async () => registry, store: async () => repository, active: async () => repository },
    workspaces: { memberships: async () => [], primaryStore: async () => undefined },
    sessions: { eligible: async () => [] },
    dreams: { list: async () => [], lastPromotedAt: async () => undefined },
    sessionMemory: { mode: () => "repository_only" },
    stores: { listMemoryDocuments: async () => [] },
  } as unknown as Runtime;
  let handler: ((args: string, ctx: ExtensionCommandContext) => Promise<void>) | undefined;
  const pi = {
    registerCommand: (_name: string, command: { handler: typeof handler }) => { handler = command.handler; },
  } as unknown as ExtensionAPI;
  registerDreamCommand(pi, runtime);
  const answers = ["View memory", "Back", undefined];
  const titles: string[] = [];
  const ctx = {
    hasUI: true,
    cwd: "/repository",
    sessionManager: { getSessionId: () => "session-one" },
    ui: { select: async (title: string) => { titles.push(title); return answers.shift(); } },
  } as unknown as ExtensionCommandContext;

  await handler?.("", ctx);

  assert.equal(titles.filter((title) => title.startsWith("☾ Pi Dream — Agent Bench")).length, 2);
});

test("Dream home distinguishes completed sessions from sessions new to remember", async () => {
  const repository: StoreRecord = {
    id: "store_repository", name: "Agent Bench", description: "Agent Bench memory", scope: "repository", scopeId: "repo_agent_bench",
    lineageId: "lineage_agent_bench", ref: "refs/pi-dream/store_repository", head: "abc123", state: "active",
    createdAt: "2026-08-04T00:00:00.000Z", updatedAt: "2026-08-04T00:00:00.000Z",
  };
  const registry = { schemaVersion: 1 as const, stores: { [repository.id]: repository }, activeMappings: {}, repositoryAliases: {}, attachments: { "session-one": [{ storeId: repository.id }] } };
  const runtime = {
    registry: { read: async () => registry, store: async () => repository, active: async () => repository },
    workspaces: { memberships: async () => [], primaryStore: async () => undefined },
    sessions: { eligible: async () => [{ id: "session-old", modified: new Date("2026-08-04T00:00:00.000Z") }] },
    dreams: { list: async () => [], lastPromotedAt: async () => new Date("2026-08-05T00:00:00.000Z") },
    sessionMemory: { mode: () => "repository_only" },
  } as unknown as Runtime;
  let handler: ((args: string, ctx: ExtensionCommandContext) => Promise<void>) | undefined;
  const pi = { registerCommand: (_name: string, command: { handler: typeof handler }) => { handler = command.handler; } } as unknown as ExtensionAPI;
  registerDreamCommand(pi, runtime);
  let title = "";
  let options: string[] = [];
  const ctx = {
    hasUI: true,
    cwd: "/repository",
    sessionManager: { getSessionId: () => "session-one" },
    ui: { select: async (nextTitle: string, nextOptions: string[]) => { title = nextTitle; options = nextOptions; return "Close"; } },
  } as unknown as ExtensionCommandContext;

  await handler?.("", ctx);

  assert.match(title, /1 completed · none new to remember/);
  assert.doesNotMatch(title, /eligible/);
  assert.ok(options.includes("Close"));
  assert.ok(!options.includes("Later"));
});

test("a caught dream failure is presented as information rather than a UI error", async () => {
  const repository: StoreRecord = {
    id: "store_repository", name: "Agent Bench", description: "Agent Bench memory", scope: "repository", scopeId: "repo_agent_bench",
    lineageId: "lineage_agent_bench", ref: "refs/pi-dream/store_repository", head: "abc123", state: "active",
    createdAt: "2026-08-04T00:00:00.000Z", updatedAt: "2026-08-04T00:00:00.000Z",
  };
  const failed: DreamManifest = {
    schemaVersion: 1, id: "dream_failed", state: "failed", targetStoreId: repository.id, targetCommit: repository.head,
    candidateStoreId: "store_candidate", sourceStores: [], sessionIds: ["session-new"], sessions: [],
    failure: { code: "VERIFICATION_FAILED", message: "Candidate did not pass verification", occurredAt: "2026-08-05T00:01:00.000Z" },
    createdAt: "2026-08-05T00:00:00.000Z", updatedAt: "2026-08-05T00:01:00.000Z",
  };
  const registry = { schemaVersion: 1 as const, stores: { [repository.id]: repository }, activeMappings: {}, repositoryAliases: {}, attachments: { "session-one": [{ storeId: repository.id }] } };
  const runtime = {
    registry: { read: async () => registry, store: async () => repository, active: async () => repository },
    workspaces: { memberships: async () => [] },
    sessions: {
      eligible: async () => [{ id: "session-new", modified: new Date("2026-08-05T00:00:00.000Z") }],
      select: (sessions: unknown[]) => sessions,
      prepare: async () => [],
    },
    dreams: {
      lastPromotedAt: async () => undefined,
      start: async () => failed,
      runPath: () => "/tmp/dream_failed",
      setSessionEvidence: async () => failed,
      launchPiWorker: async () => undefined,
      status: async () => failed,
    },
    stores: { repositoryRootsForStore: async () => [] },
  } as unknown as Runtime;
  let handler: ((args: string, ctx: ExtensionCommandContext) => Promise<void>) | undefined;
  const pi = { registerCommand: (_name: string, command: { handler: typeof handler }) => { handler = command.handler; } } as unknown as ExtensionAPI;
  registerDreamCommand(pi, runtime);
  const notifications: Array<{ message: string; type: string }> = [];
  const ctx = {
    hasUI: true,
    cwd: "/repository",
    sessionManager: { getSessionId: () => "session-one" },
    ui: { notify: (message: string, type: string) => { notifications.push({ message, type }); } },
  } as unknown as ExtensionCommandContext;

  assert.ok(handler, "registerDreamCommand should register the /dream handler");
  await handler("run --yes", ctx);
  await new Promise<void>((resolve) => setImmediate(resolve));

  const failure = notifications.find((notification) => notification.message.includes("awoke abruptly"));
  assert.deepEqual(failure, {
    message: "☾ We awoke abruptly from the dream, unable to remember it. Try /dream again.",
    type: "info",
  });
});
