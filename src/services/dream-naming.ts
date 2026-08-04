import { basename, extname } from "node:path";

export interface DreamNamingDocument {
  path: string;
  content: string;
}

export function provisionalDreamName(memoryName: string): string { return `A dream for ${memoryName}`; }

export function completedDreamName(memoryName: string, documents: DreamNamingDocument[], deletedCount = 0): string {
  if (documents.length > 1) return `${memoryName}, gathered`;
  if (!documents.length) return deletedCount ? `${memoryName}, reconsidered` : `A quiet dream for ${memoryName}`;
  const subject = documentSubject(documents[0]!);
  return `${subject || memoryName}, ${verbFor(subject)}`;
}

function documentSubject(document: DreamNamingDocument): string {
  const heading = document.content.split("\n").map((line) => line.trim()).find((line) => /^#\s+\S/.test(line))?.replace(/^#\s+/, "");
  const fallback = basename(document.path, extname(document.path)).replace(/[-_]+/g, " ");
  return concise((heading ?? fallback)
    .replace(/\b(?:candidate\s+)?(?:evaluation|assessment|interview notes|notes|memory)$/i, "")
    .replace(/[.!?:;,]+$/, "")
    .trim());
}

function concise(value: string): string {
  const words = value.split(/\s+/).filter(Boolean).slice(0, 6);
  const joined = words.join(" ");
  return joined.length > 60 ? `${joined.slice(0, 57).trim()}…` : joined;
}

function verbFor(subject: string): string {
  if (/\b(?:decision|policy|rule|contract)\b/i.test(subject)) return "clarified";
  if (/\b(?:lesson|learning|finding)\b/i.test(subject)) return "gathered";
  return "remembered";
}
