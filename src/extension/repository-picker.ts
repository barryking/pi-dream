import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { RepositoryCandidate } from "../services/repository-discovery-service.js";

const PAGE_SIZE = 10;
const SEARCH = "⌕ Search repositories";
const SHOW_ALL = "Show all repositories";
const PREVIOUS = "← Previous page";
const NEXT = "Next page →";
const ENTER_PATH = "Enter another path";
const BACK = "Back";

export type RepositoryPickerResult =
  | { kind: "repository"; candidate: RepositoryCandidate }
  | { kind: "enter_path" }
  | { kind: "back" };

export async function chooseRepositoryCandidate(
  candidates: RepositoryCandidate[],
  ctx: ExtensionCommandContext,
  allowPathEntry = true,
): Promise<RepositoryPickerResult> {
  let query = "";
  let page = 0;
  while (true) {
    const matching = filterRepositoryCandidates(candidates, query);
    const pageCount = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
    page = Math.min(page, pageCount - 1);
    const visible = matching.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const options = [
      query ? SHOW_ALL : SEARCH,
      ...visible.map(repositoryCandidateLabel),
      ...(page > 0 ? [PREVIOUS] : []),
      ...(page + 1 < pageCount ? [NEXT] : []),
      ...(allowPathEntry ? [ENTER_PATH] : []),
      BACK,
    ];
    const title = `Connect repository\n\n${matching.length} repositor${matching.length === 1 ? "y" : "ies"}${query ? ` matching “${query}”` : ""}${pageCount > 1 ? ` · page ${page + 1} of ${pageCount}` : ""}`;
    const selected = await ctx.ui.select(title, options);
    if (!selected || selected === BACK) return { kind: "back" };
    if (selected === ENTER_PATH) return { kind: "enter_path" };
    if (selected === PREVIOUS) { page -= 1; continue; }
    if (selected === NEXT) { page += 1; continue; }
    if (selected === SHOW_ALL) { query = ""; page = 0; continue; }
    if (selected === SEARCH) {
      const value = await ctx.ui.input("Search repositories", "Repository name or path");
      if (value?.trim()) { query = value.trim(); page = 0; }
      continue;
    }
    const candidate = visible.find((item) => repositoryCandidateLabel(item) === selected);
    if (candidate) return { kind: "repository", candidate };
  }
}

export function filterRepositoryCandidates(candidates: RepositoryCandidate[], query: string): RepositoryCandidate[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return candidates;
  return candidates.filter((candidate) => `${candidate.name}\n${candidate.root}\n${candidate.identity}`.toLowerCase().includes(normalized));
}

export function repositoryCandidateLabel(candidate: RepositoryCandidate): string {
  return `${candidate.name} · ${candidate.root}`;
}
