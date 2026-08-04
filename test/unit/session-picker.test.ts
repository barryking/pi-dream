import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionCommandContext, SessionInfo } from "@earendil-works/pi-coding-agent";
import { chooseDreamSessions, sessionLabel } from "../../src/extension/session-picker.ts";

function session(id: string, firstMessage: string, modified: string, name?: string): SessionInfo {
  return {
    id,
    path: `/sessions/${id}.jsonl`,
    cwd: "/repository",
    ...(name ? { name } : {}),
    created: new Date(modified),
    modified: new Date(modified),
    messageCount: 4,
    firstMessage,
    allMessagesText: firstMessage,
  };
}

test("session labels are human-readable and omit technical IDs", () => {
  const value = session("019fcb61-fafa-7db0-89d5-0f077a5ebe8c", "Discuss the Rayed interview", "2026-08-04T09:30:00.000Z", "Rayed interview");
  assert.match(sessionLabel(value), /^Rayed interview · /);
  assert.doesNotMatch(sessionLabel(value), /019fcb61/);
});

test("guided session selection toggles sessions without copied comma-separated IDs", async () => {
  const first = session("session-one-guid", "First conversation", "2026-08-04T09:30:00.000Z");
  const second = session("session-two-guid", "Second conversation", "2026-08-04T10:30:00.000Z");
  const answers = [`✓ ${sessionLabel(first)}`, "Continue with selected sessions"];
  const seenOptions: string[][] = [];
  const ctx = {
    ui: {
      select: async (_title: string, options: string[]) => { seenOptions.push(options); return answers.shift(); },
      input: async () => undefined,
    },
  } as unknown as ExtensionCommandContext;

  const selected = await chooseDreamSessions(ctx, [first, second]);
  assert.deepEqual(selected?.map((item) => item.id), [second.id]);
  assert.equal(seenOptions.flat().some((option) => option.includes("session-one-guid")), false);
});

test("session selection presents Back and treats Escape as back navigation", async () => {
  const candidate = session("session-one", "A conversation", "2026-08-04T09:30:00.000Z");
  let options: string[] = [];
  const ctx = {
    ui: {
      select: async (_title: string, choices: string[]) => { options = choices; return undefined; },
      input: async () => undefined,
    },
  } as unknown as ExtensionCommandContext;

  assert.equal(await chooseDreamSessions(ctx, [candidate]), undefined);
  assert.ok(options.includes("Back"));
  assert.equal(options.includes("Cancel dream"), false);
});
