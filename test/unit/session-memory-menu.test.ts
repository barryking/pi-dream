import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Runtime } from "../../src/extension/runtime.ts";
import type { StoreRecord } from "../../src/domain/store.ts";
import { configureSessionMemory } from "../../src/extension/session-memory-menu.ts";

test("repository-only mode explains isolation and preserves the shared connection", async () => {
  const modes: string[] = [];
  const notifications: string[] = [];
  let confirmation = "";
  const repository = store("repository", "Agent Bench", "repository");
  const shared = store("shared", "Agent Bench + Atlas", "workspace");
  const runtime = {
    workspaces: { primaryStore: async () => shared },
    sessionMemory: {
      mode: () => "repository_and_shared",
      setMode: async (_sessionId: string, mode: string) => { modes.push(mode); return []; },
    },
  } as unknown as Runtime;
  const ctx = {
    mode: "rpc",
    sessionManager: { getSessionId: () => "session-one" },
    ui: {
      select: async () => "Repository memory only",
      confirm: async (_title: string, message: string) => { confirmation = message; return true; },
      notify: (message: string) => notifications.push(message),
    },
  } as unknown as ExtensionCommandContext;

  await configureSessionMemory(runtime, repository, ctx);

  assert.deepEqual(modes, ["repository_only"]);
  assert.match(confirmation, /Anything Pi already read remains/);
  assert.match(notifications[0] ?? "", /connection is unchanged/);
});

test("declining a session-memory confirmation returns to its menu", async () => {
  const repository = store("repository", "Agent Bench", "repository");
  const shared = store("shared", "Agent Bench + Atlas", "workspace");
  const answers = ["Repository memory only", "Back"];
  let menuVisits = 0;
  const runtime = {
    workspaces: { primaryStore: async () => shared },
    sessionMemory: { mode: () => "repository_and_shared", setMode: async () => { throw new Error("should not change"); } },
  } as unknown as Runtime;
  const ctx = {
    sessionManager: { getSessionId: () => "session-one" },
    ui: {
      select: async () => { menuVisits += 1; return answers.shift(); },
      confirm: async () => false,
    },
  } as unknown as ExtensionCommandContext;

  await configureSessionMemory(runtime, repository, ctx);

  assert.equal(menuVisits, 2);
});

function store(id: string, name: string, scope: StoreRecord["scope"]): StoreRecord {
  return { id, name, description: `${name} memory`, scope, scopeId: id, lineageId: id, ref: `refs/${id}`, head: "abc123", state: "active", createdAt: "2026-08-04T00:00:00.000Z", updatedAt: "2026-08-04T00:00:00.000Z" };
}
