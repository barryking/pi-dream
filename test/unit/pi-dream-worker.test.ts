import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DreamManifest } from "../../src/domain/dream.ts";
import { buildPiWorkerInvocation, PiDreamWorker } from "../../src/worker/pi-dream-worker.ts";

function manifest(model?: string): DreamManifest {
  return {
    schemaVersion: 1,
    id: "dream_test",
    state: "queued",
    targetStoreId: "store_target",
    targetCommit: "abc123",
    candidateStoreId: "store_candidate",
    sourceStores: [],
    sessionIds: ["session_one"],
    sessions: [],
    ...(model ? { model } : {}),
    createdAt: "2026-08-04T00:00:00.000Z",
    updatedAt: "2026-08-04T00:00:00.000Z",
  };
}

test("Pi dream worker inherits Pi's default model when no model is requested", () => {
  const invocation = buildPiWorkerInvocation({ candidatePath: "/candidate", runPath: "/run", manifest: manifest() }, {});
  assert.equal(invocation.command, "pi");
  assert.equal(invocation.args.includes("--model"), false);
  assert.deepEqual(invocation.args.slice(0, 7), ["--no-session", "--no-extensions", "--no-skills", "--no-context-files", "--tools", "read,write,edit,grep,find,ls", "-e"]);
  assert.equal(invocation.cwd, "/candidate");
  assert.equal(invocation.env.PI_DREAM_CANDIDATE, "/candidate");
  assert.equal(invocation.env.PI_DREAM_RUN, "/run");
});

test("Pi dream worker passes an explicitly selected model without changing process isolation", () => {
  const invocation = buildPiWorkerInvocation({ candidatePath: "/candidate", runPath: "/run", manifest: manifest("spark/qwen3.6-35b") }, {});
  const modelIndex = invocation.args.indexOf("--model");
  assert.equal(invocation.args[modelIndex + 1], "spark/qwen3.6-35b");
  assert.match(invocation.args.at(-1) ?? "", /Candidate Store at \/candidate/);
  assert.match(invocation.args.at(-1) ?? "", /Dream dream_test/);
  assert.match(invocation.args.at(-1) ?? "", /Copy source URIs exactly/);
  assert.match(invocation.args.at(-1) ?? "", /never guess, number, derive, or construct/);
  assert.match(invocation.args.at(-1) ?? "", /never use job\.json/);
});

test("Pi dream worker command can be replaced for deterministic end-to-end tests", () => {
  const invocation = buildPiWorkerInvocation({ candidatePath: "/candidate", runPath: "/run", manifest: manifest() }, { PI_DREAM_WORKER_COMMAND: "/test/fake-pi" });
  assert.equal(invocation.command, "/test/fake-pi");
});

test("Pi dream worker writes combined output securely and clears completed processes", async (t) => {
  const runPath = await mkdtemp(join(tmpdir(), "pi-dream-worker-"));
  t.after(() => rm(runPath, { recursive: true, force: true }));
  const worker = new PiDreamWorker(() => spawn(process.execPath, ["-e", "process.stdout.write('hello '); process.stderr.write('dream')"], { stdio: ["ignore", "pipe", "pipe"] }), {});
  await worker.execute({ candidatePath: runPath, runPath, manifest: manifest() });
  assert.equal(await readFile(join(runPath, "worker.log"), "utf8"), "hello dream");
  assert.equal((await stat(join(runPath, "worker.log"))).mode & 0o777, 0o600);
  assert.equal(worker.isRunning("dream_test"), false);
});

test("Pi dream worker reports process failure, clears state, and supports cancellation", async (t) => {
  const runPath = await mkdtemp(join(tmpdir(), "pi-dream-worker-"));
  t.after(() => rm(runPath, { recursive: true, force: true }));
  const failed = new PiDreamWorker(() => spawn(process.execPath, ["-e", "process.exit(7)"], { stdio: ["ignore", "pipe", "pipe"] }), {});
  await assert.rejects(() => failed.execute({ candidatePath: runPath, runPath, manifest: manifest() }), /exited 7/);
  assert.equal(failed.isRunning("dream_test"), false);

  const cancellable = new PiDreamWorker(() => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "pipe"] }), {});
  const running = cancellable.execute({ candidatePath: runPath, runPath, manifest: manifest() });
  assert.equal(cancellable.isRunning("dream_test"), true);
  assert.equal(cancellable.cancel("dream_test"), true);
  await assert.rejects(() => running, /exited null/);
  assert.equal(cancellable.isRunning("dream_test"), false);
});
