import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DreamManifest, VerificationFinding } from "../domain/dream.js";
import { writeTextAtomic } from "../persistence/atomic-json.js";
import { sessionSourceReference } from "./source-reference.js";

interface ProvenanceRecord extends Record<string, unknown> {
  dreamId?: unknown;
  path?: unknown;
  sources?: unknown;
}

export interface ProvenanceNormalizationResult {
  findings: VerificationFinding[];
}

/**
 * Constrains worker-authored provenance to exact evidence references supplied by
 * the host. Unsupported references are removed, never repaired or invented.
 */
export async function normalizeDreamProvenance(
  worktree: string,
  manifest: DreamManifest,
  memorySources: Iterable<string>,
): Promise<ProvenanceNormalizationResult> {
  const provenancePath = join(worktree, ".pi-dream", "provenance.jsonl");
  const content = await readFile(provenancePath, "utf8").catch(() => "");
  const allowed = allowedSources(manifest, memorySources);
  const findings: VerificationFinding[] = [];
  let changed = false;
  const lines = content.split("\n").map((line) => {
    if (!line.trim()) return line;
    let parsed: unknown;
    try { parsed = JSON.parse(line) as unknown; }
    catch { return line; }
    if (!isProvenanceRecord(parsed)) return line;
    const record = parsed;
    if (record.dreamId !== manifest.id || !Object.hasOwn(record, "sources")) return line;

    const sources: string[] = [];
    const seen = new Set<string>();
    let unsupported = 0;
    let duplicates = 0;
    const declared = Array.isArray(record.sources) ? record.sources : [record.sources];
    for (const source of declared) {
      if (typeof source !== "string" || !allowed.has(source)) { unsupported += 1; continue; }
      if (seen.has(source)) { duplicates += 1; continue; }
      seen.add(source);
      sources.push(source);
    }
    if (!unsupported && !duplicates) return line;

    changed = true;
    const path = typeof record.path === "string" ? record.path : undefined;
    const removals = [
      ...(unsupported ? [`${unsupported} unsupported evidence reference${unsupported === 1 ? "" : "s"}`] : []),
      ...(duplicates ? [`${duplicates} duplicate evidence reference${duplicates === 1 ? "" : "s"}`] : []),
    ].join(" and ");
    findings.push({
      severity: "warning",
      code: "PROVENANCE_NORMALIZED",
      message: `Removed ${removals} from worker provenance${path ? `: ${path}` : "."}`,
      ...(path ? { path } : {}),
    });
    return JSON.stringify({ ...record, sources });
  });
  if (changed) await writeTextAtomic(provenancePath, lines.join("\n"));
  return { findings };
}

function isProvenanceRecord(value: unknown): value is ProvenanceRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function allowedSources(manifest: DreamManifest, memorySources: Iterable<string>): Set<string> {
  const allowed = new Set(memorySources);
  for (const sessionId of manifest.sessionIds) {
    const prepared = manifest.sessions.find((session) => session.id === sessionId);
    if (!prepared) {
      allowed.add(`session://${sessionId}`);
      continue;
    }
    for (const entryId of prepared.entryIds) allowed.add(sessionSourceReference(sessionId, entryId));
  }
  return allowed;
}
