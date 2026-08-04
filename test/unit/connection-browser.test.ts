import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { StoreRecord } from "../../src/domain/store.ts";
import type { Runtime } from "../../src/extension/runtime.ts";
import { chooseConnectionAction } from "../../src/extension/connection-browser.ts";

const repository: StoreRecord = {
  id: "store_agent_bench",
  name: "Agent Bench",
  description: "Agent Bench memory",
  scope: "repository",
  scopeId: "repo_agent_bench",
  lineageId: "lineage_agent_bench",
  ref: "refs/pi-dream/store_agent_bench",
  head: "abc123",
  state: "active",
  createdAt: "2026-08-04T00:00:00.000Z",
  updatedAt: "2026-08-04T00:00:00.000Z",
};

test("empty connection management explains independent memory and offers a next step", async () => {
  let title = "";
  let options: string[] = [];
  const runtime = { workspaces: { memberships: async () => [] } } as unknown as Runtime;
  const ctx = { ui: { select: async (value: string, choices: string[]) => { title = value; options = choices; return "Back"; } } } as unknown as ExtensionCommandContext;

  assert.deepEqual(await chooseConnectionAction(runtime, repository, ctx), { kind: "back" });
  assert.match(title, /remembers on its own/);
  assert.match(title, /No shared memory is connected yet/);
  assert.deepEqual(options, ["Connect a repository", "Back"]);
});

test("connection management opens friendly details and returns a disconnect action", async () => {
  const workspace = {
    manifest: {
      schemaVersion: 1 as const,
      id: "workspace_product",
      name: "Product memory",
      targetStore: "store_workspace",
      repositories: [
        { repositoryIdentity: "agent-bench", storeId: repository.id },
        { repositoryIdentity: "docs", storeId: "store_docs" },
      ],
      connections: [
        { from: repository.id, to: "store_workspace" },
        { from: "store_docs", to: "store_workspace" },
      ],
    },
    primary: true,
  };
  const runtime = {
    workspaces: { memberships: async () => [workspace] },
    registry: { read: async () => ({ stores: { [repository.id]: repository, store_docs: { name: "Docs" } } }) },
  } as unknown as Runtime;
  const answers = ["Primary · Product memory · 2 repositories", "Disconnect this repository"];
  const titles: string[] = [];
  const ctx = { ui: { select: async (title: string) => { titles.push(title); return answers.shift(); } } } as unknown as ExtensionCommandContext;

  assert.deepEqual(await chooseConnectionAction(runtime, repository, ctx), { kind: "disconnect", workspaceId: "workspace_product" });
  assert.match(titles[1] ?? "", /Agent Bench \+ Docs remember together/);
  assert.doesNotMatch(titles.join("\n"), /workspace_product|store_docs/);
});
