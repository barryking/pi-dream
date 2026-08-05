import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sessionSourceReference, sourceMarker } from "../provenance/source-reference.js";

const REDACTIONS = [
  /((?:api[_-]?key|secret|token|password)\s*[:=]\s*)[^\s"']{8,}/gi,
  /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
];

export interface PreparedTranscript {
  content: string;
  sha256: string;
  entryIds: string[];
}

export async function prepareTranscript(path: string, sessionId: string, maxBytes = 512_000): Promise<PreparedTranscript> {
  const source = await readFile(path, "utf8");
  const output: string[] = [
    "# Pi session evidence",
    "",
    "Each entry includes an exact provenance source. Copy that source unchanged when citing this evidence.",
    "",
  ];
  const entryIds: string[] = [];
  let used = 0;
  for (const line of source.split("\n")) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try { entry = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (entry.type !== "message" && entry.type !== "compaction" && entry.type !== "branch_summary") continue;
    if (typeof entry.id !== "string") continue;
    const rendered = renderEntry(entry);
    if (!rendered) continue;
    const redacted = redact(`${sourceMarker(sessionSourceReference(sessionId, entry.id))}\n${rendered}`).slice(0, 32_000);
    const bytes = Buffer.byteLength(redacted);
    if (used + bytes > maxBytes) break;
    output.push(redacted, "");
    entryIds.push(entry.id);
    used += bytes;
  }
  const content = `${output.join("\n").trim()}\n`;
  return { content, sha256: createHash("sha256").update(source).digest("hex"), entryIds };
}

function renderEntry(entry: Record<string, unknown>): string | undefined {
  if (entry.type === "compaction" || entry.type === "branch_summary") return `## ${String(entry.type)}\n${String(entry.summary ?? "")}`;
  const message = entry.message as Record<string, unknown> | undefined;
  if (!message) return undefined;
  const role = String(message.role ?? "unknown");
  const content = Array.isArray(message.content)
    ? message.content.filter((part): part is { type: string; text?: string; name?: string; arguments?: unknown } => typeof part === "object" && part !== null)
      .map((part) => part.type === "text" ? part.text ?? "" : part.type === "toolCall" ? `[tool ${part.name ?? "unknown"}: ${JSON.stringify(part.arguments ?? {})}]` : "")
      .filter(Boolean).join("\n")
    : String(message.content ?? "");
  return content ? `## ${role}\n${content}` : undefined;
}

function redact(value: string): string {
  return REDACTIONS.reduce((text, pattern) => text.replace(pattern, "$1[REDACTED]"), value);
}
