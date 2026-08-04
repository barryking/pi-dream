import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { StoreRecord } from "../domain/store.js";
import type { Runtime } from "./runtime.js";

const CONNECT = "Connect a repository";
const CONNECT_ANOTHER = "Connect another repository";
const DISCONNECT = "Disconnect this repository";
const BACK = "Back";

export type ConnectionAction =
  | { kind: "connect" }
  | { kind: "disconnect"; workspaceId: string }
  | { kind: "back" };

export async function chooseConnectionAction(
  runtime: Runtime,
  repository: StoreRecord,
  ctx: ExtensionCommandContext,
): Promise<ConnectionAction> {
  const memberships = await runtime.workspaces.memberships(repository);
  if (!memberships.length) {
    const title = `☾ ${repository.name} remembers on its own\n\nNo shared memory is connected yet.\nConnect another repository when you want them to dream together.`;
    return await ctx.ui.select(title, [CONNECT, BACK]) === CONNECT ? { kind: "connect" } : { kind: "back" };
  }

  const labels = uniqueMembershipLabels(memberships);
  while (true) {
    const title = `☾ Shared memory for ${repository.name}\n\nConnected to ${memberships.length} shared memor${memberships.length === 1 ? "y" : "ies"}. Each repository still keeps its own memory.`;
    const selected = await ctx.ui.select(title, [...labels.map((item) => item.label), CONNECT_ANOTHER, BACK]);
    if (!selected || selected === BACK) return { kind: "back" };
    if (selected === CONNECT_ANOTHER) return { kind: "connect" };
    const membership = labels.find((item) => item.label === selected)?.membership;
    if (!membership) continue;
    const registry = await runtime.registry.read();
    const repositoryNames = membership.manifest.repositories.map((item) => registry.stores[item.storeId]?.name ?? "A repository");
    const detail = `☾ ${membership.manifest.name}\n\n${repositoryNames.join(" + ")} remember together.\n\n${repository.name} memory  read/write\n${membership.manifest.name} shared memory  read-only${membership.primary ? " (Primary)" : ""}`;
    const action = await ctx.ui.select(detail, [DISCONNECT, BACK]);
    if (action === DISCONNECT) return { kind: "disconnect", workspaceId: membership.manifest.id };
  }
}

function uniqueMembershipLabels(memberships: Awaited<ReturnType<Runtime["workspaces"]["memberships"]>>) {
  const bases = memberships.map((item) => `${item.primary ? "Primary · " : ""}${item.manifest.name} · ${item.manifest.repositories.length} repositories`);
  const counts = new Map<string, number>();
  for (const base of bases) counts.set(base, (counts.get(base) ?? 0) + 1);
  const occurrences = new Map<string, number>();
  return memberships.map((membership, index) => {
    const base = bases[index]!;
    const occurrence = (occurrences.get(base) ?? 0) + 1;
    occurrences.set(base, occurrence);
    return { label: counts.get(base) === 1 ? base : `${base} · ${occurrence}`, membership };
  });
}
