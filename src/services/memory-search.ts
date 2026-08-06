import type { MemoryHit, MemoryStoreVersion } from "../domain/memory-reader.js";

export const MAX_SEARCH_RESULTS = 8;
export const MAX_DOCUMENT_BYTES = 100 * 1024;
export const MAX_SEARCH_BYTES = 1024 * 1024;

const MAX_EXCERPT_CHARACTERS = 480;

export function scoreMemoryDocument(
  store: MemoryStoreVersion,
  path: string,
  content: string,
  sha256: string,
  query: string,
): MemoryHit | undefined {
  const terms = queryTerms(query);
  if (!terms.length) return undefined;

  const pathText = path.toLocaleLowerCase("en");
  const contentText = content.toLocaleLowerCase("en");
  const phrase = query.trim().toLocaleLowerCase("en");
  let score = phrase && contentText.includes(phrase) ? 24 : 0;
  if (phrase && pathText.includes(phrase)) score += 40;

  let firstMatch = Number.POSITIVE_INFINITY;
  for (const term of terms) {
    const pathMatches = occurrences(pathText, term);
    const contentMatches = occurrences(contentText, term);
    score += Math.min(pathMatches, 3) * 12 + Math.min(contentMatches, 8) * 2;
    const index = contentText.indexOf(term);
    if (index >= 0) firstMatch = Math.min(firstMatch, index);
  }
  if (score === 0) return undefined;

  return {
    storeId: store.storeId,
    storeName: store.name,
    storeScope: store.scope,
    commit: store.commit,
    path,
    sha256,
    excerpt: excerpt(content, Number.isFinite(firstMatch) ? firstMatch : 0),
    score,
  };
}

export function compareMemoryHits(left: MemoryHit, right: MemoryHit): number {
  return right.score - left.score
    || compareText(left.storeScope, right.storeScope)
    || compareText(left.storeName, right.storeName)
    || compareText(left.path, right.path)
    || compareText(left.sha256, right.sha256);
}

function queryTerms(query: string): string[] {
  return [...new Set(query.toLocaleLowerCase("en").match(/[\p{L}\p{N}]+/gu) ?? [])].sort();
}

function occurrences(value: string, term: string): number {
  let count = 0;
  let offset = 0;
  while (count < 8) {
    const next = value.indexOf(term, offset);
    if (next < 0) break;
    count += 1;
    offset = next + term.length;
  }
  return count;
}

function excerpt(content: string, matchIndex: number): string {
  const start = Math.max(0, matchIndex - Math.floor(MAX_EXCERPT_CHARACTERS / 3));
  const end = Math.min(content.length, start + MAX_EXCERPT_CHARACTERS);
  const value = content.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${value}${end < content.length ? "…" : ""}`;
}

function compareText(left: string, right: string): number { return left < right ? -1 : left > right ? 1 : 0; }
