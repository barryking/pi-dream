import assert from "node:assert/strict";
import test from "node:test";
import { browseAvailableMemory, browseMemory, memoryTitle } from "../../src/extension/memory-browser.ts";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Runtime } from "../../src/extension/runtime.ts";
import type { StoreRecord } from "../../src/domain/store.ts";
import { memoryDirectoryEntries, searchMemory, type MemoryDocument } from "../../src/extension/memory-menu.ts";

test("memory browser uses a document heading as its human title", () => {
  assert.equal(memoryTitle("people/rayed.md", "# Rayed interview assessment\n\nCautiously positive."), "Rayed interview assessment");
  assert.equal(memoryTitle("people/rayed.md", "No heading here."), "people/rayed.md");
});

test("memory navigation groups large collections by folder and searches their contents", () => {
  const documents: MemoryDocument[] = Array.from({ length: 50 }, (_, index) => ({
    path: `${index < 25 ? "people" : "projects"}/memory-${index}.md`,
    title: `Memory ${index}`,
    content: index === 42 ? "The launch uses a blue-green deployment." : `Durable note ${index}.`,
  }));

  assert.deepEqual(memoryDirectoryEntries(documents).map((entry) => entry.label), ["people/", "projects/"]);
  assert.equal(memoryDirectoryEntries(documents, "people").length, 25);
  assert.deepEqual(searchMemory(documents, "blue-green").map((entry) => entry.label), ["Memory 42 · projects/memory-42.md"]);
});

test("View memory offers repository and Primary shared memory separately", async () => {
  const repository = memoryStore("store_repository", "Agent Bench", "repository");
  const shared = memoryStore("store_shared", "Agent Bench + Atlas", "workspace");
  let listedStore = "";
  const runtime = {
    workspaces: { primaryStore: async () => shared },
    stores: {
      listMemoryDocuments: async (store: StoreRecord) => { listedStore = store.id; return []; },
    },
  } as unknown as Runtime;
  const answers = ["Agent Bench + Atlas · Shared memory (read-only)", "Back"];
  const ctx = {
    hasUI: true,
    ui: { select: async () => answers.shift() },
  } as unknown as ExtensionCommandContext;

  await browseAvailableMemory(runtime, repository, ctx);
  assert.equal(listedStore, shared.id);
});

test("Escape from a memory folder goes up instead of closing the browser", async () => {
  const repository = memoryStore("store_repository", "Agent Bench", "repository");
  const titles: string[] = [];
  const answers = ["people/", undefined, "Back"];
  const runtime = {
    registry: { store: async () => repository },
    stores: {
      listMemoryDocuments: async () => ["people/rayed.md"],
      readMemoryDocument: async () => "# Rayed interview assessment\n\nCautiously positive.",
    },
  } as unknown as Runtime;
  const ctx = {
    hasUI: true,
    ui: { select: async (title: string) => { titles.push(title); return answers.shift(); } },
  } as unknown as ExtensionCommandContext;

  await browseMemory(runtime, repository, ctx);

  assert.match(titles[0] ?? "", /Agent Bench memory/);
  assert.doesNotMatch(titles[0] ?? "", /\/ people/);
  assert.match(titles[1] ?? "", /\/ people/);
  assert.match(titles[2] ?? "", /Agent Bench memory/);
  assert.doesNotMatch(titles[2] ?? "", /\/ people/);
});

function memoryStore(id: string, name: string, scope: StoreRecord["scope"]): StoreRecord {
  return { id, name, description: `${name} memory`, scope, scopeId: id, lineageId: id, ref: `refs/${id}`, head: "abc123", state: "active", createdAt: "2026-08-04T00:00:00.000Z", updatedAt: "2026-08-04T00:00:00.000Z" };
}
