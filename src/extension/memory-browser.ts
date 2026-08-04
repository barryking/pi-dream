import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { StoreRecord } from "../domain/store.js";
import type { Runtime } from "./runtime.js";
import { notify } from "./ui.js";
import { memoryDirectoryEntries, searchMemory, type MemoryDocument, type MemoryMenuEntry } from "./memory-menu.js";

const PAGE_SIZE = 10;
const SEARCH = "⌕ Search memory";
const PREVIOUS = "← Previous page";
const NEXT = "Next page →";
const UP = "← Up one folder";
const BACK = "Back";

export async function browseMemory(runtime: Runtime, store: StoreRecord, ctx: ExtensionCommandContext): Promise<void> {
  const canonical = await canonicalStore(runtime, store);
  const paths = await runtime.stores.listMemoryDocuments(store);
  if (!paths.length) {
    const message = `☾ ${canonical.name} memory\n\nNothing has been remembered here yet.`;
    if (ctx.hasUI) { await ctx.ui.select(message, ["Back"]); return; }
    return notify(ctx, message);
  }
  const documents = await Promise.all(paths.map(async (path) => {
    const content = await runtime.stores.readMemoryDocument(store, path);
    return { path, content, title: memoryTitle(path, content) };
  }));
  if (!ctx.hasUI) return notify(ctx, `☾ ${canonical.name} memory\n\n${documents.map((document) => `${document.title}\n  ${document.path}`).join("\n\n")}`);
  await browseDirectory(documents, canonical.name, ctx);
}

export async function browseAvailableMemory(runtime: Runtime, repository: StoreRecord, ctx: ExtensionCommandContext): Promise<void> {
  const shared = await runtime.workspaces.primaryStore(repository);
  if (!shared || !ctx.hasUI) return browseMemory(runtime, repository, ctx);
  const repositoryLabel = `${repository.name} · This repository`;
  const sharedLabel = `${shared.name} · Shared memory (read-only)`;
  while (true) {
    const selected = await ctx.ui.select("Which memory would you like to visit?", [repositoryLabel, sharedLabel, BACK]);
    if (!selected || selected === BACK) return;
    if (selected === repositoryLabel) await browseMemory(runtime, repository, ctx);
    if (selected === sharedLabel) await browseMemory(runtime, shared, ctx);
  }
}

async function browseDirectory(documents: MemoryDocument[], storeName: string, ctx: ExtensionCommandContext): Promise<void> {
  let directory = "";
  let page = 0;
  while (true) {
    const entries = memoryDirectoryEntries(documents, directory);
    const pageCount = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
    page = Math.min(page, pageCount - 1);
    const visible = entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const choices = [SEARCH, ...visible.map((entry) => entry.label), ...(page > 0 ? [PREVIOUS] : []), ...(page + 1 < pageCount ? [NEXT] : []), directory ? UP : BACK];
    const location = directory ? ` / ${directory}` : "";
    const selected = await ctx.ui.select(`☾ ${storeName} memory${location}\n\n${documents.length} memories${pageCount > 1 ? ` · page ${page + 1} of ${pageCount}` : ""}`, choices);
    if (!selected) {
      if (!directory) return;
      directory = directory.includes("/") ? directory.slice(0, directory.lastIndexOf("/")) : "";
      page = 0;
      continue;
    }
    if (selected === BACK) return;
    if (selected === UP) { directory = directory.includes("/") ? directory.slice(0, directory.lastIndexOf("/")) : ""; page = 0; continue; }
    if (selected === PREVIOUS) { page -= 1; continue; }
    if (selected === NEXT) { page += 1; continue; }
    if (selected === SEARCH) { await browseSearch(documents, storeName, ctx); continue; }
    const entry = visible.find((candidate) => candidate.label === selected);
    if (entry?.kind === "directory") { directory = entry.path; page = 0; }
    if (entry?.kind === "document") await showDocument(entry, ctx);
  }
}

async function browseSearch(documents: MemoryDocument[], storeName: string, ctx: ExtensionCommandContext): Promise<void> {
  const query = await ctx.ui.input("Search memory", "Words in a title, path, or memory");
  if (!query?.trim()) return;
  const entries = searchMemory(documents, query);
  if (!entries.length) { await ctx.ui.select(`Nothing in ${storeName} memory matched “${query.trim()}”.`, [BACK]); return; }
  let page = 0;
  while (true) {
    const pageCount = Math.ceil(entries.length / PAGE_SIZE);
    const visible = entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const choices = [...visible.map((entry) => entry.label), ...(page > 0 ? [PREVIOUS] : []), ...(page + 1 < pageCount ? [NEXT] : []), BACK];
    const selected = await ctx.ui.select(`Memory matching “${query.trim()}”\n\n${entries.length} result${entries.length === 1 ? "" : "s"}${pageCount > 1 ? ` · page ${page + 1} of ${pageCount}` : ""}`, choices);
    if (!selected || selected === BACK) return;
    if (selected === PREVIOUS) { page -= 1; continue; }
    if (selected === NEXT) { page += 1; continue; }
    const entry = visible.find((candidate) => candidate.label === selected);
    if (entry?.kind === "document") await showDocument(entry, ctx);
  }
}

async function showDocument(entry: Extract<MemoryMenuEntry, { kind: "document" }>, ctx: ExtensionCommandContext): Promise<void> {
  await ctx.ui.select(`${entry.document.title}\n\n${entry.document.content}`, [BACK]);
}

export function memoryTitle(path: string, content: string): string {
  return content.split("\n").map((line) => line.trim()).find((line) => /^#\s+\S/.test(line))?.replace(/^#\s+/, "") ?? path;
}

async function canonicalStore(runtime: Runtime, store: StoreRecord): Promise<StoreRecord> {
  if (!store.parentStoreId) return store;
  return runtime.registry.store(store.parentStoreId).catch(() => store);
}
