import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCompletedSession, createFakeWorker, execute, listCompletedSessions, runPi, waitForDream } from "./pi-runtime-helpers.js";

test("Pi runs, reviews, promotes, and discards dreams across real sessions", { timeout: 90_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-e2e-lifecycle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repositoryPath = join(root, "repository");
  const dataRoot = join(root, "dream");
  const agentRoot = join(root, "agent");
  await mkdir(repositoryPath, { recursive: true });
  const repository = await realpath(repositoryPath);
  await execute("git", ["init", "-q"], { cwd: repository });
  await createCompletedSession(repository, agentRoot, "Remember that releases use blue-green deployment.");
  assert.equal((await listCompletedSessions(repository, agentRoot)).length, 1);
  const fakeWorker = await createFakeWorker(root);
  const extension = resolve(process.cwd(), "index.ts");
  const environment = { PI_CODING_AGENT_DIR: agentRoot, PI_DREAM_WORKER_COMMAND: fakeWorker };

  let firstDream = "";
  const runOutput = await runPi(repository, dataRoot, extension, `${JSON.stringify({ id: "run", type: "prompt", message: "/dream run --yes --model local/test" })}\n`, environment, async () => { firstDream = await waitForDream(dataRoot, "succeeded"); });
  assert.match(runOutput, /A dream is taking shape/);
  assert.ok(firstDream);
  const firstManifest = JSON.parse(await readFile(join(dataRoot, "runs", firstDream, "job.json"), "utf8")) as { candidateStoreId: string };

  const reviewInput = [
    { id: "diff", type: "prompt", message: `/dream diff ${firstDream}` },
    { id: "provenance", type: "prompt", message: `/dream provenance ${firstDream}` },
    { id: "promote", type: "prompt", message: `/dream promote ${firstDream}` },
  ].map((value) => JSON.stringify(value)).join("\n") + "\n";
  const reviewOutput = await runPi(repository, dataRoot, extension, reviewInput, environment);
  assert.match(reviewOutput, /blue-green deployment/);
  assert.match(reviewOutput, /session:\/\//);
  assert.match(reviewOutput, /part of your memory/);
  const registryAfterPromotion = JSON.parse(await readFile(join(dataRoot, "registry.json"), "utf8")) as { activeMappings: Record<string, { storeId: string }> };
  assert.equal(Object.values(registryAfterPromotion.activeMappings)[0]?.storeId, firstManifest.candidateStoreId);

  await createCompletedSession(repository, agentRoot, "Remember that deployment health checks must pass before traffic moves.");
  let secondDream = "";
  await runPi(repository, dataRoot, extension, `${JSON.stringify({ id: "run-two", type: "prompt", message: "/dream run --yes --model local/test" })}\n`, environment, async () => { secondDream = await waitForDream(dataRoot, "succeeded", new Set([firstDream])); });
  assert.ok(secondDream);
  const secondManifest = JSON.parse(await readFile(join(dataRoot, "runs", secondDream, "job.json"), "utf8")) as { candidateStoreId: string };
  const discardOutput = await runPi(repository, dataRoot, extension, `${JSON.stringify({ id: "discard", type: "prompt", message: `/dream discard ${secondDream}` })}\n`, environment);
  assert.match(discardOutput, /set aside/);
  const registryAfterDiscard = JSON.parse(await readFile(join(dataRoot, "registry.json"), "utf8")) as { stores: Record<string, { state: string }>; activeMappings: Record<string, { storeId: string }> };
  assert.equal(Object.values(registryAfterDiscard.activeMappings)[0]?.storeId, firstManifest.candidateStoreId);
  assert.equal(registryAfterDiscard.stores[secondManifest.candidateStoreId]?.state, "discarded");
});
