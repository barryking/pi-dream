import type { DreamChange, DreamManifest, VerificationReport } from "../domain/dream.js";

const LABELS: Record<DreamChange["kind"], string> = {
  added: "Added",
  modified: "Updated",
  deleted: "Removed",
  renamed: "Renamed",
};

export function changeLabel(change: DreamChange): string {
  if (change.kind === "renamed") return `${LABELS[change.kind]}: ${change.previousPath ?? "unknown"} → ${change.path}`;
  return `${LABELS[change.kind]}: ${change.path}`;
}

export function dreamName(manifest: DreamManifest): string { return manifest.displayName ?? "An unnamed dream"; }

export function dreamFailureMessage(): string {
  return "☾ We awoke abruptly from the dream, unable to remember it. Try /dream again.";
}

export function dreamCancellationMessage(): string {
  return "☾ The dream was cancelled. Your memory remains untouched.";
}

export function reviewSummary(displayName: string, memoryName: string, changes: DreamChange[], report: VerificationReport): string {
  const counts = new Map<DreamChange["kind"], number>();
  for (const change of changes) counts.set(change.kind, (counts.get(change.kind) ?? 0) + 1);
  const changeSummary = (["added", "modified", "deleted", "renamed"] as const)
    .flatMap((kind) => counts.has(kind) ? [`${counts.get(kind)} ${kind}`] : [])
    .join(" · ");
  const warnings = report.findings.filter((finding) => finding.severity === "warning").length;
  const errors = report.findings.filter((finding) => finding.severity === "error").length;
  const verification = errors ? `${errors} verification error${errors === 1 ? "" : "s"}`
    : warnings ? `Passed with ${warnings} warning${warnings === 1 ? "" : "s"}`
      : "Passed";
  const preview = changes.slice(0, 8).map((change) => `  ${changeLabel(change)}`).join("\n");
  const remaining = changes.length > 8 ? `\n  …and ${changes.length - 8} more` : "";
  return `☾ ${displayName}\n\nThe dream is ready.\n\nMemory       ${memoryName}\nChanges      ${changeSummary || "No memory changes"}\nVerification ${verification}${preview ? `\n\n${preview}${remaining}` : ""}`;
}

export function jobDetails(manifest: DreamManifest): string {
  return `Name           ${dreamName(manifest)}\nDream ID       ${manifest.id}\nTarget Store   ${manifest.targetStoreId}\nTarget commit  ${manifest.targetCommit}\nCandidate      ${manifest.candidateStoreId}\nSessions       ${manifest.sessionIds.join(", ")}\nSources        ${manifest.sourceStores.map((source) => `${source.storeId}@${source.commit}`).join(", ") || "None"}\nModel          ${manifest.model ?? "Pi default"}\nState          ${manifest.state}`;
}
