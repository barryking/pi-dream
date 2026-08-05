import assert from "node:assert/strict";
import test from "node:test";
import type { DreamManifest, VerificationReport } from "../../src/domain/dream.ts";
import { changeLabel, dreamCancellationMessage, dreamFailureMessage, jobDetails, reviewSummary } from "../../src/extension/dream-review.ts";

const report: VerificationReport = { schemaVersion: 1, findings: [], verifiedAt: "2026-08-04T00:00:00.000Z" };

test("dream review summary is user-facing and omits technical identifiers", () => {
  const summary = reviewSummary("Rayed, remembered", "Interview notes", [
    { kind: "added", path: "people/rayed.md" },
    { kind: "modified", path: "hiring/assessment.md" },
  ], report);
  assert.match(summary, /dream is ready/i);
  assert.match(summary, /☾ Rayed, remembered/);
  assert.match(summary, /1 added · 1 modified/);
  assert.match(summary, /Verification Passed/);
  assert.doesNotMatch(summary, /store_|dream_|commit/i);
});

test("change labels explain renames without Git status codes", () => {
  assert.equal(changeLabel({ kind: "renamed", previousPath: "old.md", path: "new.md" }), "Renamed: old.md → new.md");
});

test("dream failures use the dream metaphor instead of exposing an internal state", () => {
  const message = dreamFailureMessage();
  assert.equal(message, "☾ We awoke abruptly from the dream, unable to remember it. Try /dream again.");
  assert.doesNotMatch(message, /failed/i);
});

test("cancelled dreams do not tell the user to retry a failure", () => {
  const message = dreamCancellationMessage();
  assert.equal(message, "☾ The dream was cancelled. Your memory remains untouched.");
  assert.doesNotMatch(message, /failed|try \/dream/i);
});

test("technical job details retain identifiers on demand", () => {
  const manifest: DreamManifest = {
    schemaVersion: 1,
    id: "dream_123",
    state: "succeeded",
    targetStoreId: "store_target",
    targetCommit: "abc123",
    candidateStoreId: "store_candidate",
    sourceStores: [],
    sessionIds: ["session_1"],
    sessions: [],
    model: "local/model",
    createdAt: "2026-08-04T00:00:00.000Z",
    updatedAt: "2026-08-04T00:01:00.000Z",
  };
  const details = jobDetails(manifest);
  assert.match(details, /dream_123/);
  assert.match(details, /store_candidate/);
  assert.match(details, /abc123/);
});
