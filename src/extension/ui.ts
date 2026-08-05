import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { StoreRecord } from "../domain/store.js";
import type { Runtime } from "./runtime.js";

export function notify(ctx: ExtensionCommandContext, message: string, type: "info" | "warning" | "error" = "info"): void {
  ctx.ui.notify(message || "No changes.", type);
}

export function notifySuccess(ctx: ExtensionCommandContext, message: string): void {
  const display = ctx.mode === "tui" ? ctx.ui.theme.fg("success", message) : message;
  ctx.ui.notify(display, "info");
}

export async function currentRepositoryStore(runtime: Runtime, ctx: ExtensionCommandContext): Promise<StoreRecord | undefined> {
  const registry = await runtime.registry.read();
  for (const attachment of registry.attachments[ctx.sessionManager.getSessionId()] ?? []) {
    const store = registry.stores[attachment.storeId];
    if (store?.scope === "repository") return activeStore(runtime, store);
  }
  return undefined;
}

/**
 * A session keeps its original attachment, while the active mapping selects
 * what a newly started session will use. Guided surfaces should show the
 * latter so a remembered dream is visible straight away.
 */
export async function activeStore(runtime: Runtime, store: StoreRecord): Promise<StoreRecord> {
  const registry = runtime.registry as { active?: (scope: StoreRecord["scope"], scopeId: string) => Promise<StoreRecord | undefined> };
  return registry.active ? await registry.active(store.scope, store.scopeId) ?? store : store;
}

export function parseFlags(words: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (!word?.startsWith("--")) continue;
    const key = word.slice(2);
    const value = words[index + 1];
    if (value && !value.startsWith("--")) { flags[key] = value; index += 1; }
    else flags[key] = "true";
  }
  return flags;
}
