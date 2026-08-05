import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Runtime } from "../../src/extension/runtime.ts";
import { browseStores } from "../../src/extension/store-browser.ts";
import type { StoreRecord } from "../../src/domain/store.ts";

test("An empty store search clears the current query", async () => {
  const titles: string[] = [];
  const selections = ["⌕ Search memories", "⌕ Search memories", "Back"];
  const inputs = ["alpha", ""];
  const ctx = {
    hasUI: true,
    ui: {
      select: async (title: string) => { titles.push(title); return selections.shift(); },
      input: async () => inputs.shift(),
    },
  } as unknown as ExtensionCommandContext;

  await browseStores({} as Runtime, [store("Alpha memory"), store("Beta memory")], "All known memories", ctx);

  assert.match(titles[1] ?? "", /1 memory · matching “alpha”/);
  assert.match(titles[2] ?? "", /2 memories/);
  assert.doesNotMatch(titles[2] ?? "", /matching/);
});

function store(name: string): StoreRecord {
  return { id: name, name, description: name, scope: "repository", scopeId: "repo_project", lineageId: "lineage_project", ref: `refs/${name}`, head: "abc123", state: "active", createdAt: "2026-08-05T00:00:00.000Z", updatedAt: "2026-08-05T00:00:00.000Z" };
}
