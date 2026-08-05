import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  memorySourceReference,
  parseSourceReference,
  sessionSourceReference,
  sourceMarker,
} from "../../src/provenance/source-reference.ts";
import { prepareTranscript } from "../../src/sessions/sanitizer.ts";

test("source references have one shared construction and parsing contract", () => {
  const session = sessionSourceReference("session-one", "entry-one");
  assert.equal(session, "session://session-one/entry-one");
  assert.deepEqual(parseSourceReference(session), { kind: "session", sessionId: "session-one", entryId: "entry-one" });
  assert.deepEqual(parseSourceReference("session://legacy-session"), { kind: "session", sessionId: "legacy-session" });

  const memory = memorySourceReference("store-one", "nested/decision.md", "abc123");
  assert.equal(memory, "memory://store-one/nested/decision.md@abc123");
  assert.deepEqual(parseSourceReference(memory), { kind: "memory", storeId: "store-one", path: "nested/decision.md", commit: "abc123" });
  assert.equal(sourceMarker(session), "<!-- pi-dream-source: session://session-one/entry-one -->");
  assert.equal(parseSourceReference("session://session-one/entry/extra"), undefined);
});

test("prepared transcripts expose exact sources and accept only entries actually rendered", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-provenance-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "session.jsonl");
  const entries = [
    { type: "message", id: "entry-one", message: { role: "user", content: "First durable fact. token=abcdefghijklmnop" } },
    { type: "message", id: "entry-two", message: { role: "assistant", content: "Second durable fact." } },
    { type: "message", message: { role: "assistant", content: "Uncitable content." } },
  ];
  await writeFile(path, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);

  const complete = await prepareTranscript(path, "session-one");
  assert.deepEqual(complete.entryIds, ["entry-one", "entry-two"]);
  assert.match(complete.content, /pi-dream-source: session:\/\/session-one\/entry-one/);
  assert.match(complete.content, /pi-dream-source: session:\/\/session-one\/entry-two/);
  assert.doesNotMatch(complete.content, /abcdefghijklmnop/);
  assert.match(complete.content, /\[REDACTED\]/);
  assert.doesNotMatch(complete.content, /Uncitable content/);

  const truncated = await prepareTranscript(path, "session-one", 150);
  assert.deepEqual(truncated.entryIds, ["entry-one"]);
  assert.match(truncated.content, /entry-one/);
  assert.doesNotMatch(truncated.content, /entry-two/);
});
