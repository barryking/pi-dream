import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Runtime } from "./runtime.js";
import { notify } from "./ui.js";
import type { RecoveryItem } from "../services/recovery-service.js";

export function registerMemoryCommand(pi: ExtensionAPI, runtime: Runtime): void {
  pi.registerCommand("memory", {
    description: "Inspect Pi Dream memory stores",
    handler: async (args, ctx) => {
      const [command = "status", ...rest] = args.trim().split(/\s+/).filter(Boolean);
      if (command === "status") return memoryStatus(runtime, ctx);
      if (command === "stores") {
        const registry = await runtime.registry.read();
        return notify(ctx, Object.values(registry.stores).map((store) => `${store.id}  ${store.scope}  ${store.state}  ${store.name}`).join("\n") || "No Pi Dream stores.");
      }
      if (command === "diff" && rest[0]) return notify(ctx, await diffStore(runtime, rest[0], rest[1]));
      if (command === "recover") {
        const items = await runtime.recovery.scan(ctx.sessionManager.getSessionId());
        return notify(ctx, items.length ? items.map(formatRecoveryItem).join("\n\n") : "No recovery items.");
      }
      notify(ctx, "Usage: /memory [status|stores|diff <store-id> [from..to]|recover]");
    },
  });
}

function formatRecoveryItem(item: RecoveryItem): string {
  if (item.kind === "dirty_attachment") return `Unsaved memory from interrupted session ${item.sessionId}\n${item.worktreePath}`;
  if (item.kind === "missing_attachment_worktree") return `Missing memory attachment from session ${item.sessionId}\n${item.worktreePath}`;
  if (item.kind === "interrupted_dream") return `Interrupted Dream ${item.dreamId} · ${item.state}`;
  if (item.kind === "interrupted_promotion") return `Promotion needs completion for Dream ${item.dreamId}\nRun /dream promote ${item.dreamId} to resume it safely.`;
  if (item.kind === "store_head_mismatch") return `Store version mismatch ${item.storeId}\nRegistry: ${item.registryHead}\nGit: ${item.gitHead ?? "missing"}`;
  if (item.kind === "orphan_candidate") return `Candidate Store without a Dream record\n${item.storeId} · ${item.dreamId}`;
  if (item.kind === "orphan_workspace_store") return `Workspace Store without a Workspace manifest\n${item.storeId} · ${item.workspaceId}`;
  return `Lock requires review\n${item.path}\n${item.owner}`;
}

async function memoryStatus(runtime: Runtime, ctx: ExtensionCommandContext): Promise<void> {
  const registry = await runtime.registry.read();
  const attachments = registry.attachments[ctx.sessionManager.getSessionId()] ?? [];
  if (!attachments.length) return notify(ctx, "No Pi Dream Store is attached to this session.");
  notify(ctx, attachments.map((attachment) => {
    const store = registry.stores[attachment.storeId];
    return store ? `${store.name} · ${store.scope} · ${attachment.access} · ${store.head.slice(0, 7)}\n${attachment.worktreePath}` : attachment.storeId;
  }).join("\n\n"));
}

async function diffStore(runtime: Runtime, storeId: string, range?: string): Promise<string> {
  const store = await runtime.registry.store(storeId);
  const [from, to] = range?.split("..") ?? [undefined, undefined];
  if (!from || !to) return `Current Store head: ${store.head}\nPass a range: /memory diff ${storeId} <from>..<to>`;
  return runtime.git.diff(runtime.stores.lineagePath(store.lineageId), from, to);
}
