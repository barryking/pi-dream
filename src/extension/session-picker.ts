import type { ExtensionCommandContext, SessionInfo } from "@earendil-works/pi-coding-agent";

const PAGE_SIZE = 8;
const CONTINUE = "Continue with selected sessions";
const FIND = "Find a session";
const SHOW_ALL = "Show all sessions";
const SELECT_ALL = "Select all";
const CLEAR_ALL = "Clear all";
const PREVIOUS = "← Previous page";
const NEXT = "Next page →";
const BACK = "Back";

export async function chooseDreamSessions(
  ctx: ExtensionCommandContext,
  eligible: SessionInfo[],
): Promise<SessionInfo[] | undefined> {
  const selectedIds = new Set(eligible.map((session) => session.id));
  let query = "";
  let page = 0;

  while (true) {
    const matching = query ? eligible.filter((session) => sessionSearchText(session).includes(query.toLowerCase())) : eligible;
    const pageCount = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
    page = Math.min(page, pageCount - 1);
    const visible = matching.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const options = sessionOptions(visible, selectedIds);
    const actions = [
      ...(selectedIds.size ? [CONTINUE] : []),
      query ? SHOW_ALL : FIND,
      selectedIds.size === eligible.length ? CLEAR_ALL : SELECT_ALL,
      ...options.map((option) => option.label),
      ...(page > 0 ? [PREVIOUS] : []),
      ...(page + 1 < pageCount ? [NEXT] : []),
      BACK,
    ];
    const title = `Sessions for this dream\n\n${selectedIds.size} of ${eligible.length} selected${query ? ` · matching “${query}”` : ""}${pageCount > 1 ? ` · page ${page + 1} of ${pageCount}` : ""}`;
    const choice = await ctx.ui.select(title, actions);
    if (!choice || choice === BACK) return undefined;
    if (choice === CONTINUE) return eligible.filter((session) => selectedIds.has(session.id));
    if (choice === CLEAR_ALL) { selectedIds.clear(); continue; }
    if (choice === SELECT_ALL) { for (const session of eligible) selectedIds.add(session.id); continue; }
    if (choice === PREVIOUS) { page -= 1; continue; }
    if (choice === NEXT) { page += 1; continue; }
    if (choice === SHOW_ALL) { query = ""; page = 0; continue; }
    if (choice === FIND) {
      const value = await ctx.ui.input("Find a session", "Search names and conversation text");
      if (value?.trim()) { query = value.trim(); page = 0; }
      continue;
    }
    const option = options.find((candidate) => candidate.label === choice);
    if (!option) continue;
    if (selectedIds.has(option.session.id)) selectedIds.delete(option.session.id);
    else selectedIds.add(option.session.id);
  }
}

export function sessionLabel(session: SessionInfo): string {
  const summary = compact(session.name ?? session.firstMessage ?? "Untitled session", 64) || "Untitled session";
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(session.modified);
  return `${summary} · ${date}`;
}

function sessionOptions(sessions: SessionInfo[], selectedIds: ReadonlySet<string>): Array<{ label: string; session: SessionInfo }> {
  const baseLabels = sessions.map(sessionLabel);
  const counts = new Map<string, number>();
  for (const label of baseLabels) counts.set(label, (counts.get(label) ?? 0) + 1);
  const occurrences = new Map<string, number>();
  return sessions.map((session, index) => {
    const base = baseLabels[index]!;
    const occurrence = (occurrences.get(base) ?? 0) + 1;
    occurrences.set(base, occurrence);
    const unique = counts.get(base) === 1 ? base : `${base} · ${occurrence}`;
    return { label: `${selectedIds.has(session.id) ? "✓" : "○"} ${unique}`, session };
  });
}

function sessionSearchText(session: SessionInfo): string {
  return `${session.name ?? ""}\n${session.firstMessage}\n${session.allMessagesText}`.toLowerCase();
}

function compact(value: string, length: number): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  return singleLine.length <= length ? singleLine : `${singleLine.slice(0, length - 1).trimEnd()}…`;
}
