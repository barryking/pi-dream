export type DreamState = "created" | "queued" | "running" | "verifying" | "succeeded" | "promoting" | "promoted" | "discarded" | "cancel_requested" | "cancelled" | "failed";

export interface PinnedSource {
  storeId: string;
  commit: string;
}

export interface DreamManifest {
  schemaVersion: 1;
  id: string;
  state: DreamState;
  targetStoreId: string;
  targetCommit: string;
  candidateStoreId: string;
  sourceStores: PinnedSource[];
  sessionIds: string[];
  sessions: DreamSessionEvidence[];
  displayName?: string;
  instructions?: string;
  model?: string;
  failure?: DreamFailure;
  promotion?: {
    allowStale: boolean;
    startedAt: string;
    previousStoreId?: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface DreamFailure {
  code: string;
  message: string;
  occurredAt: string;
}

export interface DreamSessionEvidence {
  id: string;
  sourcePath: string;
  preparedPath: string;
  sha256: string;
  entryIds: string[];
}

export interface VerificationFinding {
  severity: "info" | "warning" | "error";
  code: string;
  message: string;
  path?: string;
}

export interface VerificationReport {
  schemaVersion: 1;
  findings: VerificationFinding[];
  verifiedAt: string;
}

export type DreamChangeKind = "added" | "modified" | "deleted" | "renamed";

export interface DreamChange {
  kind: DreamChangeKind;
  path: string;
  previousPath?: string;
}

export const terminalDreamStates = new Set<DreamState>(["promoted", "discarded", "cancelled", "failed"]);
