import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SessionCatalog } from "../../src/sessions/catalog.ts";

test("completed sessions are discovered, selected, sanitized, and pinned", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-sessions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "repository");
  const sessionDir = join(root, "sessions");
  const manager = SessionManager.create(cwd, sessionDir);
  manager.appendMessage({ role: "user", content: "Remember the retry policy. token=abcdefghijklmnop", timestamp: Date.now() });
  manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "Retries use stable idempotency keys." }], api: "openai-completions", provider: "local", model: "test", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() });
  const catalog = new SessionCatalog(sessionDir);
  const eligible = await catalog.eligible([cwd]);
  assert.equal(eligible.length, 1);
  assert.equal(catalog.select(eligible, [manager.getSessionId().slice(0, 8)])[0]?.id, manager.getSessionId());
  const evidence = await catalog.prepare(eligible, join(root, "run"));
  assert.equal(evidence[0]?.id, manager.getSessionId());
  assert.equal(evidence[0]?.sha256.length, 64);
  const transcript = await readFile(evidence[0]!.preparedPath, "utf8");
  assert.match(transcript, /idempotency keys/);
  assert.doesNotMatch(transcript, /abcdefghijklmnop/);
  assert.match(transcript, /\[REDACTED\]/);
  assert.ok(evidence[0]!.entryIds.length >= 2);
  for (const entryId of evidence[0]!.entryIds) {
    assert.match(transcript, new RegExp(`pi-dream-source: session://${manager.getSessionId()}/${entryId}`));
  }
});
