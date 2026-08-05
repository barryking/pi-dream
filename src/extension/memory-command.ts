import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Runtime } from "./runtime.js";
import type { StoreRecord } from "../domain/store.js";
import { currentRepositoryStore, notify } from "./ui.js";
import type { RecoveryItem } from "../services/recovery-service.js";
import { browseAvailableMemory } from "./memory-browser.js";
import { browseStores } from "./store-browser.js";

export function registerMemoryCommand(pi: ExtensionAPI, runtime: Runtime): void {
  pi.registerCommand("memory", {
    description: "Open Pi Dream memory or check interrupted work",
    handler: async (args, ctx) => {
      const [command, ...rest] = args.trim().split(/\s+/).filter(Boolean);
      if (!command) return openMemory(runtime, ctx);
      if (command === "status") return memoryStatus(runtime, ctx);
      if (command === "stores") return listStores(runtime, rest, ctx);
      if (command === "diff" && rest[0]) return notify(ctx, await diffStore(runtime, rest[0], rest[1]));
      if (command === "recover" || command === "recovery") return recoveryCheck(runtime, ctx);
      notify(ctx, "Usage: /memory [status|stores [--all]|diff <store-id> [from..to]|recover]");
    },
  });
}

function formatRecoveryItem(item: RecoveryItem): string {
  if (item.kind === "dirty_attachment") return `Unsaved memory from interrupted session ${item.sessionId}\n${item.worktreePath}\n\nPi Dream preserved it without changing or deleting anything. Inspect it before deciding what to keep.`;
  if (item.kind === "missing_attachment_worktree") return `Missing prior-session attachment ${item.sessionId}\n${item.worktreePath}\n\nNo memory was deleted. Its session record needs technical review before it can be cleaned up.`;
  if (item.kind === "interrupted_dream") return `Dream ${item.dreamId} was interrupted while ${item.state}\n\nIts inputs and candidate memory were preserved. Review or discard it deliberately.`;
  if (item.kind === "interrupted_promotion") return `Remembering dream ${item.dreamId} was interrupted\n\nRun /dream promote ${item.dreamId} to resume it safely.`;
  if (item.kind === "store_head_mismatch") return `Memory version needs review: ${item.storeId}\nRecorded: ${item.registryHead}\nGit: ${item.gitHead ?? "missing"}\n\nPi Dream preserved both recorded versions and will not choose one automatically.`;
  if (item.kind === "orphan_candidate") return `Candidate memory needs review: ${item.storeId}\nDream: ${item.dreamId}\n\nPi Dream kept it for technical review rather than deleting it.`;
  if (item.kind === "orphan_workspace_store") return `Shared memory needs review: ${item.storeId}\nWorkspace: ${item.workspaceId}\n\nPi Dream kept it for technical review rather than deleting it.`;
  return `Memory operation lock needs review\n${item.path}\n${item.owner}\n\nPi Dream leaves ambiguous locks untouched to avoid losing work.`;
}

async function memoryStatus(runtime: Runtime, ctx: ExtensionCommandContext): Promise<void> {
  const registry = await runtime.registry.read();
  const attachments = registry.attachments[ctx.sessionManager.getSessionId()] ?? [];
  if (!attachments.length) return notify(ctx, "No Pi Dream Store is attached to this session.");
  const attached = attachments.map((attachment) => registry.stores[attachment.storeId]).filter((store): store is StoreRecord => Boolean(store));
  const repository = attached.find((store) => store.scope === "repository");
  const active = repository ? await currentRepositoryStore(runtime, ctx) : undefined;
  const changed = active && repository && active.id !== repository.id;
  const attachmentSummary = supportsMenus(ctx)
    ? attached.map((store) => store.name).join(" and ")
    : attachments.map((attachment) => `${registry.stores[attachment.storeId]?.name ?? attachment.storeId} (${attachment.access})`).join(" and ");
  const summary = `Memory for this session\n\nThis conversation started with ${attachmentSummary}.\n\n${changed
    ? `${active.name} is the latest remembered memory. It will be used automatically when you start your next Pi session. This conversation keeps its original memory snapshot, so Pi's context does not change partway through.`
    : "Dreams you remember are used automatically when you start your next Pi session. This conversation keeps its original memory snapshot, so Pi's context does not change partway through."}`;
  if (!supportsMenus(ctx)) return notify(ctx, summary);
  const selected = await ctx.ui.select(summary, ["View memory", "Close"]);
  if (selected === "View memory" && active) await browseAvailableMemory(runtime, active, ctx);
}

async function openMemory(runtime: Runtime, ctx: ExtensionCommandContext): Promise<void> {
  const repository = await currentRepositoryStore(runtime, ctx);
  if (!repository) return notify(ctx, "No repository memory is available in this session. Start Pi from a Git repository, then try /memory again.");
  await browseAvailableMemory(runtime, repository, supportsMenus(ctx) ? ctx : withoutMenus(ctx));
}

async function listStores(runtime: Runtime, args: string[], ctx: ExtensionCommandContext): Promise<void> {
  const registry = await runtime.registry.read();
  const includeAll = args.includes("--all");
  const repository = await currentRepositoryStore(runtime, ctx);
  const shared = repository ? await runtime.workspaces.primaryStore(repository) : undefined;
  const stores = includeAll
    ? Object.values(registry.stores)
    : [repository, shared].filter((store): store is StoreRecord => Boolean(store));
  if (!stores.length) return notify(ctx, "No Pi Dream memories are available here yet.");
  if (!supportsMenus(ctx)) return notify(ctx, `${includeAll ? "All known memories" : "Memories available here"}\n\n${stores.slice(0, 10).map((store) => `${store.name} · ${store.scope}${store.state === "active" ? "" : ` · ${store.state}`}`).join("\n")}${stores.length > 10 ? "\n\nUse Pi's interactive UI to search the remaining memories." : ""}`);
  await browseStores(runtime, stores, includeAll ? "All known memories" : "Memories available here", ctx);
}

async function recoveryCheck(runtime: Runtime, ctx: ExtensionCommandContext): Promise<void> {
  const items = await runtime.recovery.scan(ctx.sessionManager.getSessionId());
  if (!items.length) {
    const message = "Recovery check\n\nEverything looks safe. Pi Dream found no interrupted or inconsistent memory work.";
    if (supportsMenus(ctx)) { await ctx.ui.select(message, ["Close"]); return; }
    return notify(ctx, message);
  }
  if (!supportsMenus(ctx)) return notify(ctx, `Recovery check\n\n${items.map(formatRecoveryItem).join("\n\n")}`);
  while (true) {
    const entries = recoveryEntries(items);
    const selected = await ctx.ui.select(`Recovery check\n\n${items.length} item${items.length === 1 ? "" : "s"} need${items.length === 1 ? "s" : ""} attention. Pi Dream never removes ambiguous work automatically.`, [...entries.map((entry) => entry.label), "Close"]);
    if (!selected || selected === "Close") return;
    const item = entries.find((entry) => entry.label === selected)?.item;
    if (!item) continue;
    if (item.kind === "interrupted_promotion") {
      const action = await ctx.ui.select(formatRecoveryItem(item), ["Resume remembering", "Back"]);
      if (action === "Resume remembering") {
        await runtime.dreams.promote(item.dreamId);
        await ctx.ui.select("Remembering resumed safely. Start a new Pi session to use the remembered memory.", ["Close"]);
        return;
      }
      continue;
    }
    await ctx.ui.select(formatRecoveryItem(item), ["Close"]);
  }
}

function recoveryLabel(item: RecoveryItem): string {
  if (item.kind === "dirty_attachment") return "Unsaved memory from an interrupted session";
  if (item.kind === "missing_attachment_worktree") return "Missing prior-session attachment";
  if (item.kind === "interrupted_dream") return "Interrupted dream";
  if (item.kind === "interrupted_promotion") return "Remembering a dream was interrupted";
  if (item.kind === "store_head_mismatch") return "Memory version needs review";
  if (item.kind === "orphan_candidate") return "Candidate memory needs review";
  if (item.kind === "orphan_workspace_store") return "Shared memory needs review";
  return "Memory operation lock needs review";
}

function recoveryEntries(items: RecoveryItem[]): Array<{ label: string; item: RecoveryItem }> {
  const labels = items.map(recoveryLabel);
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  const occurrences = new Map<string, number>();
  return items.map((item, index) => {
    const label = labels[index]!;
    const occurrence = (occurrences.get(label) ?? 0) + 1;
    occurrences.set(label, occurrence);
    return { label: counts.get(label) === 1 ? label : `${label} (${occurrence})`, item };
  });
}

function supportsMenus(ctx: ExtensionCommandContext): boolean { return ctx.hasUI && ctx.mode !== "rpc"; }

function withoutMenus(ctx: ExtensionCommandContext): ExtensionCommandContext {
  return { ...ctx, hasUI: false } as ExtensionCommandContext;
}

async function diffStore(runtime: Runtime, storeId: string, range?: string): Promise<string> {
  const store = await runtime.registry.store(storeId);
  const [from, to] = range?.split("..") ?? [undefined, undefined];
  if (!from || !to) return `Current Store head: ${store.head}\nPass a range: /memory diff ${storeId} <from>..<to>`;
  return runtime.git.diff(runtime.stores.lineagePath(store.lineageId), from, to);
}
