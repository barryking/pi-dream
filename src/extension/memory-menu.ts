export interface MemoryDocument {
  path: string;
  title: string;
  content: string;
}

export type MemoryMenuEntry =
  | { kind: "directory"; label: string; path: string }
  | { kind: "document"; label: string; document: MemoryDocument };

export function memoryDirectoryEntries(documents: MemoryDocument[], directory = ""): MemoryMenuEntry[] {
  const prefix = directory ? `${directory}/` : "";
  const directories = new Set<string>();
  const entries: MemoryMenuEntry[] = [];
  for (const document of documents) {
    if (!document.path.startsWith(prefix)) continue;
    const remainder = document.path.slice(prefix.length);
    const separator = remainder.indexOf("/");
    if (separator >= 0) {
      directories.add(remainder.slice(0, separator));
      continue;
    }
    entries.push({ kind: "document", label: document.title === document.path ? document.path : `${document.title} · ${document.path}`, document });
  }
  return [
    ...[...directories].sort().map((name): MemoryMenuEntry => ({ kind: "directory", label: `${name}/`, path: `${prefix}${name}` })),
    ...entries.sort((left, right) => left.label.localeCompare(right.label)),
  ];
}

export function searchMemory(documents: MemoryDocument[], query: string): MemoryMenuEntry[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  return documents
    .filter((document) => `${document.title}\n${document.path}\n${document.content}`.toLowerCase().includes(normalized))
    .sort((left, right) => left.title.localeCompare(right.title))
    .map((document) => ({ kind: "document", label: document.title === document.path ? document.path : `${document.title} · ${document.path}`, document }));
}
