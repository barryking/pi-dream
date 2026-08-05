import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Runtime } from "../../src/extension/runtime.ts";
import { registerMemoryCommand } from "../../src/extension/memory-command.ts";
import type { StoreRecord } from "../../src/domain/store.ts";

test("/memory opens the readable memory browser instead of a technical status block", async () => {
  const repository = store("store_repository", "Project memory");
  const runtime = memoryRuntime(repository, repository);
  const titles: string[] = [];
  const handler = registerHandler(runtime);
  const ctx = context(["Back"], titles);

  await handler("", ctx);

  assert.match(titles[0] ?? "", /Project memory memory/);
  assert.doesNotMatch(titles[0] ?? "", /worktree|read_write|Store/i);
});

test("/memory status explains that a remembered dream is used in the next session", async () => {
  const attached = store("store_original", "Project memory");
  const remembered = { ...store("store_remembered", "Project memory"), parentStoreId: attached.id };
  const runtime = memoryRuntime(attached, remembered);
  const titles: string[] = [];
  const handler = registerHandler(runtime);

  await handler("status", context(["Close"], titles));

  assert.match(titles[0] ?? "", /next Pi session/);
  assert.match(titles[0] ?? "", /original memory snapshot/);
});

test("Recovery check distinguishes duplicate item summaries and shows the selected item", async () => {
  const handler = registerHandler({
    recovery: { scan: async () => [
      { kind: "interrupted_dream", dreamId: "dream-first", state: "running" },
      { kind: "interrupted_dream", dreamId: "dream-second", state: "queued" },
    ] },
  } as unknown as Runtime);
  const titles: string[] = [];

  await handler("recover", context(["Interrupted dream (2)", "Close", "Close"], titles));

  assert.match(titles[1] ?? "", /dream-second/);
});

test("Non-interactive recovery gives an exact command to resume remembering", async () => {
  const handler = registerHandler({
    recovery: { scan: async () => [{ kind: "interrupted_promotion", dreamId: "dream-resume" }] },
  } as unknown as Runtime);
  let message = "";
  const ctx = {
    hasUI: false,
    sessionManager: { getSessionId: () => "session-one" },
    ui: { notify: async (value: string) => { message = value; } },
  } as unknown as ExtensionCommandContext;

  await handler("recover", ctx);

  assert.match(message, /\/dream promote dream-resume/);
});

function registerHandler(runtime: Runtime): (args: string, ctx: ExtensionCommandContext) => Promise<void> {
  let handler: ((args: string, ctx: ExtensionCommandContext) => Promise<void>) | undefined;
  const pi = { registerCommand: (_name: string, command: { handler: typeof handler }) => { handler = command.handler; } } as unknown as ExtensionAPI;
  registerMemoryCommand(pi, runtime);
  if (!handler) throw new Error("Memory command was not registered");
  return handler;
}

function memoryRuntime(attached: StoreRecord, active: StoreRecord): Runtime {
  const registry = {
    schemaVersion: 1 as const,
    stores: { [attached.id]: attached, [active.id]: active },
    activeMappings: {},
    repositoryAliases: {},
    attachments: { "session-one": [{ storeId: attached.id }] },
  };
  return {
    registry: { read: async () => registry, active: async () => active },
    workspaces: { primaryStore: async () => undefined },
    stores: { listMemoryDocuments: async () => [] },
  } as unknown as Runtime;
}

function context(answers: Array<string | undefined>, titles: string[]): ExtensionCommandContext {
  return {
    hasUI: true,
    sessionManager: { getSessionId: () => "session-one" },
    ui: { select: async (title: string) => { titles.push(title); return answers.shift(); } },
  } as unknown as ExtensionCommandContext;
}

function store(id: string, name: string): StoreRecord {
  return { id, name, description: `${name} description`, scope: "repository", scopeId: "repo_project", lineageId: "lineage_project", ref: `refs/${id}`, head: "abc123", state: "active", createdAt: "2026-08-05T00:00:00.000Z", updatedAt: "2026-08-05T00:00:00.000Z" };
}
