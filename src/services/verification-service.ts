import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DreamManifest, VerificationFinding, VerificationReport } from "../domain/dream.js";
import type { StoreRecord } from "../domain/store.js";
import { GitStoreBackend } from "../git/backend.js";
import { assertSafeRelativePath } from "../security/paths.js";
import { StoreService } from "./store-service.js";
import { parseSourceReference } from "../provenance/source-reference.js";

interface PinnedEvidenceStore {
  store: StoreRecord;
  commit: string;
}

interface ProvenanceRecord {
  path?: unknown;
  dreamId?: unknown;
  sources?: unknown;
}

export class VerificationService {
  constructor(private readonly stores: StoreService, private readonly git: GitStoreBackend) {}

  async verify(
    worktree: string,
    changedPaths: string[],
    baseDocumentCount: number,
    deletedDocumentCount: number,
    manifest: DreamManifest,
    evidenceStores: PinnedEvidenceStore[],
  ): Promise<VerificationReport> {
    const findings: VerificationFinding[] = [];
    try { await this.stores.validateWorktree(worktree); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      findings.push({ severity: "error", code: "STRUCTURAL_INVALID", message });
    }
    const provenance = (await this.readProvenance(worktree)).split("\n").filter(Boolean).flatMap((line) => {
      try {
        const parsed = JSON.parse(line) as unknown;
        return isProvenanceRecord(parsed) ? [parsed] : [];
      }
      catch { return []; }
    });
    for (const path of changedPaths) {
      const records = provenance.filter((record) => record.path === path && record.dreamId === manifest.id);
      const declared = records.filter((record) => Array.isArray(record.sources) && record.sources.length);
      if (!declared.length) {
        const invalid = records.some((record) => Object.hasOwn(record, "sources"));
        findings.push(invalid
          ? { severity: "error", code: "INVALID_PROVENANCE", message: `Changed memory refers to evidence that was not supplied to this dream: ${path}`, path }
          : { severity: "error", code: "MISSING_PROVENANCE", message: `Changed memory has no evidence recorded by this dream: ${path}`, path });
        continue;
      }
      const results = await Promise.all(declared.map(async (record) => {
        if (!Array.isArray(record.sources) || !record.sources.length || record.sources.some((source) => typeof source !== "string")) return false;
        const sources = record.sources as string[];
        return (await Promise.all(sources.map((source) => this.validSource(source, manifest, evidenceStores)))).every(Boolean);
      }));
      if (!results.some(Boolean)) findings.push({ severity: "error", code: "INVALID_PROVENANCE", message: `Changed memory refers to evidence that was not supplied to this dream: ${path}`, path });
    }
    if (changedPaths.length > 200) findings.push({ severity: "warning", code: "LARGE_CHANGE", message: `Dream changes ${changedPaths.length} files.` });
    if (baseDocumentCount > 0 && changedPaths.length > baseDocumentCount * 0.75) findings.push({ severity: "warning", code: "BROAD_REWRITE", message: "Dream rewrites a large part of the target Store." });
    if (baseDocumentCount > 0 && deletedDocumentCount / baseDocumentCount > 0.25) findings.push({ severity: "error", code: "EXCESSIVE_DELETION", message: `Dream removes ${deletedDocumentCount} of ${baseDocumentCount} Target documents.` });
    return { schemaVersion: 1, findings, verifiedAt: new Date().toISOString() };
  }

  async hasErrors(report: VerificationReport): Promise<boolean> { return report.findings.some((finding) => finding.severity === "error"); }

  async readProvenance(worktree: string): Promise<string> {
    return readFile(join(worktree, ".pi-dream", "provenance.jsonl"), "utf8").catch(() => "");
  }

  private async validSource(source: string, manifest: DreamManifest, evidenceStores: PinnedEvidenceStore[]): Promise<boolean> {
    const reference = parseSourceReference(source);
    if (!reference) return false;
    if (reference.kind === "session") {
      if (!manifest.sessionIds.includes(reference.sessionId)) return false;
      const prepared = manifest.sessions.find((item) => item.id === reference.sessionId);
      if (!prepared) return reference.entryId === undefined;
      return reference.entryId !== undefined && prepared.entryIds.includes(reference.entryId);
    }

    const pinned = evidenceStores.find((item) => item.store.id === reference.storeId && item.commit === reference.commit);
    if (!pinned) return false;
    try {
      assertSafeRelativePath(reference.path);
      await this.git.run(["--git-dir", this.stores.lineagePath(pinned.store.lineageId), "show", `${pinned.commit}:${reference.path}`]);
      return true;
    } catch {
      return false;
    }
  }
}

function isProvenanceRecord(value: unknown): value is ProvenanceRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
