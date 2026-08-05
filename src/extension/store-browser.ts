import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { StoreRecord } from "../domain/store.js";
import type { Runtime } from "./runtime.js";
import { browseMemory } from "./memory-browser.js";

const PAGE_SIZE = 10;
const SEARCH = "⌕ Search memories";
const PREVIOUS = "← Previous page";
const NEXT = "Next page →";
const BACK = "Back";

/** A bounded, searchable browser for the advanced Store inventory. */
export async function browseStores(runtime: Runtime, stores: StoreRecord[], title: string, ctx: ExtensionCommandContext): Promise<void> {
  let query = "";
  let page = 0;
  while (true) {
    const matching = query ? stores.filter((store) => storeSearchText(store).includes(query.toLowerCase())) : stores;
    const pageCount = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
    page = Math.min(page, pageCount - 1);
    const visible = matching.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const entries = storeEntries(visible);
    const choices = [
      SEARCH,
      ...entries.map((entry) => entry.label),
      ...(page > 0 ? [PREVIOUS] : []),
      ...(page + 1 < pageCount ? [NEXT] : []),
      BACK,
    ];
    const selected = await ctx.ui.select(`${title}\n\n${matching.length} memor${matching.length === 1 ? "y" : "ies"}${query ? ` · matching “${query}”` : ""}${pageCount > 1 ? ` · page ${page + 1} of ${pageCount}` : ""}`, choices);
    if (!selected || selected === BACK) return;
    if (selected === PREVIOUS) { page -= 1; continue; }
    if (selected === NEXT) { page += 1; continue; }
    if (selected === SEARCH) {
      const value = await ctx.ui.input("Search memories", "Search names and descriptions");
      if (value !== undefined) { query = value.trim(); page = 0; }
      continue;
    }
    const entry = entries.find((item) => item.label === selected);
    if (entry) await inspectStore(runtime, entry.store, ctx);
  }
}

function storeEntries(stores: StoreRecord[]): Array<{ label: string; store: StoreRecord }> {
  const base = stores.map((store) => `${store.name} · ${friendlyScope(store.scope)}${store.state === "active" ? "" : ` · ${store.state}`}`);
  const counts = new Map<string, number>();
  for (const label of base) counts.set(label, (counts.get(label) ?? 0) + 1);
  const occurrences = new Map<string, number>();
  return stores.map((store, index) => {
    const label = base[index]!;
    const occurrence = (occurrences.get(label) ?? 0) + 1;
    occurrences.set(label, occurrence);
    return { label: counts.get(label) === 1 ? label : `${label} (${occurrence})`, store };
  });
}

async function inspectStore(runtime: Runtime, store: StoreRecord, ctx: ExtensionCommandContext): Promise<void> {
  const selected = await ctx.ui.select(`${store.name}\n\n${store.description}\n\n${friendlyScope(store.scope)} memory${store.state === "active" ? "" : ` · ${store.state}`}`, ["View memory", BACK]);
  if (selected === "View memory") await browseMemory(runtime, store, ctx);
}

function friendlyScope(scope: StoreRecord["scope"]): string {
  if (scope === "repository") return "Repository";
  if (scope === "workspace") return "Shared";
  return scope[0]?.toUpperCase() + scope.slice(1);
}

function storeSearchText(store: StoreRecord): string {
  return `${store.name}\n${store.description}\n${store.scope}\n${store.state}`.toLowerCase();
}
