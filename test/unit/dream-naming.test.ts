import assert from "node:assert/strict";
import test from "node:test";
import { completedDreamName, provisionalDreamName } from "../../src/services/dream-naming.ts";

test("Dream names are grounded in a single resulting memory", () => {
  assert.equal(completedDreamName("Interview notes", [{ path: "rayed-candidate.md", content: "# Rayed Candidate Evaluation\n\nStrong communicator." }]), "Rayed, remembered");
  assert.equal(completedDreamName("Payments", [{ path: "retry-policy.md", content: "# Retry Policy\n\nUse idempotency keys." }]), "Retry Policy, clarified");
});

test("Dream naming has quiet deterministic fallbacks", () => {
  assert.equal(provisionalDreamName("Agent Bench"), "A dream for Agent Bench");
  assert.equal(completedDreamName("Agent Bench", [
    { path: "one.md", content: "# One" },
    { path: "two.md", content: "# Two" },
  ]), "Agent Bench, gathered");
  assert.equal(completedDreamName("Agent Bench", [], 1), "Agent Bench, reconsidered");
});
