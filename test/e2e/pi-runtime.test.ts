import assert from "node:assert/strict";
import test from "node:test";
import { execFile, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";

const execute = promisify(execFile);

test("Pi Dream explains how to start when Pi is outside a Git repository", { timeout: 60_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-e2e-no-repository-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plainFolder = join(root, "notes");
  const dataRoot = join(root, "dream");
  await mkdir(plainFolder, { recursive: true });
  const extension = resolve(process.cwd(), "extensions", "pi-dream.ts");
  const input = `${JSON.stringify({ id: "run", type: "prompt", message: "/dream run --yes" })}\n`;

  const stdout = await runPi(plainFolder, dataRoot, extension, input);

  assert.match(stdout, /This folder is not a Git repository/);
  assert.match(stdout, /Start Pi from a Git repository folder/);
  assert.doesNotMatch(stdout, /store-id|--target/);
});

test("Pi loads the package extension, attaches a Store, and serves its command through RPC", { timeout: 60_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-dream-e2e-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repositoryPath = join(root, "repository");
  const otherRepositoryPath = join(root, "other-repository");
  const dataRoot = join(root, "dream");
  await mkdir(repositoryPath, { recursive: true });
  await mkdir(otherRepositoryPath, { recursive: true });
  const repository = await realpath(repositoryPath);
  const otherRepository = await realpath(otherRepositoryPath);
  await execute("git", ["init", "-q"], { cwd: repository });
  await execute("git", ["init", "-q"], { cwd: otherRepository });
  const extension = resolve(process.cwd(), "extensions", "pi-dream.ts");
  const input = `${JSON.stringify({ id: "commands", type: "get_commands" })}\n${JSON.stringify({ id: "status", type: "prompt", message: "/memory status" })}\n`;
  const stdout = await runPi(repository, dataRoot, extension, input);
  assert.match(stdout, /"name":"memory"/);
  assert.match(stdout, /persistent-memory|repository/);
  const registry = JSON.parse(await readFile(join(dataRoot, "registry.json"), "utf8")) as { stores: Record<string, { scope: string }>; attachments: Record<string, unknown> };
  assert.equal(Object.values(registry.stores).length, 1);
  assert.equal(Object.values(registry.stores)[0]?.scope, "repository");
  assert.deepEqual(registry.attachments, {});

  const connectInput = `${JSON.stringify({ id: "connect", type: "prompt", message: "/dream connect other-repository --yes" })}\n`;
  const connectOutput = await runPi(repository, dataRoot, extension, connectInput);
  assert.match(connectOutput, /Connected repository and other-repository/);
  const invalidWorkspaceOutput = await runPi(repository, dataRoot, extension, `${JSON.stringify({ id: "invalid-workspace", type: "prompt", message: "/dream run --workspace missing-shared-memory --yes" })}\n`);
  assert.match(invalidWorkspaceOutput, /No connected shared memory matches/);
  assert.doesNotMatch(invalidWorkspaceOutput, /A dream is taking shape/);
  const reconnectOutput = await runPi(repository, dataRoot, extension, `${JSON.stringify({ id: "status", type: "prompt", message: "/memory status" })}\n`);
  assert.match(reconnectOutput, /read_only/);
  const workspaceFiles = await import("node:fs/promises").then(({ readdir }) => readdir(join(dataRoot, "workspaces")));
  assert.equal(workspaceFiles.length, 1);
  const workspaceState = JSON.parse(await readFile(join(dataRoot, "workspaces", "state.json"), "utf8")) as { workspaces: Record<string, { id: string; targetStore: string }> };
  const workspace = Object.values(workspaceState.workspaces)[0]!;
  const agentRoot = join(root, "agent");
  await createCompletedSession(repository, agentRoot, "Remember the API release contract.");
  await createCompletedSession(otherRepository, agentRoot, "Remember the client rollout contract.");
  const fakeWorker = await createFakeWorker(root);
  const environment = { PI_CODING_AGENT_DIR: agentRoot, PI_DREAM_WORKER_COMMAND: fakeWorker };
  let workspaceDream = "";
  await runPi(repository, dataRoot, extension, `${JSON.stringify({ id: "workspace-dream", type: "prompt", message: `/dream run --workspace ${workspace.id} --yes --model local/test` })}\n`, environment, async () => { workspaceDream = await waitForDream(dataRoot, "succeeded"); });
  const workspaceManifest = JSON.parse(await readFile(join(dataRoot, "runs", workspaceDream, "job.json"), "utf8")) as { targetStoreId: string; sourceStores: unknown[]; sessionIds: string[] };
  assert.equal(workspaceManifest.targetStoreId, workspace.targetStore);
  assert.equal(workspaceManifest.sourceStores.length, 2);
  assert.equal(workspaceManifest.sessionIds.length, 2);
});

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
  const extension = resolve(process.cwd(), "extensions", "pi-dream.ts");
  const environment = { PI_CODING_AGENT_DIR: agentRoot, PI_DREAM_WORKER_COMMAND: fakeWorker };

  let firstDream = "";
  const runOutput = await runPi(repository, dataRoot, extension, `${JSON.stringify({ id: "run", type: "prompt", message: "/dream run --yes --model local/test" })}\n`, environment, async () => { firstDream = await waitForDream(dataRoot, "succeeded"); });
  assert.match(runOutput, /A dream is taking shape/);
  assert.ok(firstDream);
  const firstManifest = JSON.parse(await readFile(join(dataRoot, "runs", firstDream, "job.json"), "utf8")) as { candidateStoreId: string; state: string };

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

function runPi(cwd: string, dataRoot: string, extension: string, input: string, environment: NodeJS.ProcessEnv = {}, settle?: () => Promise<void>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("pi", ["--offline", "--no-session", "--mode", "rpc", "--no-extensions", "--no-skills", "-e", extension], { cwd, env: { ...process.env, ...environment, PI_DREAM_HOME: dataRoot } });
    let stdout = "";
    let stderr = "";
    let responsesComplete = false;
    let readyToClose = false;
    const expectedIds = input.split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { id?: string }).id).filter((id): id is string => Boolean(id));
    child.stdout.on("data", (value: Buffer) => {
      stdout += value;
      if (!responsesComplete && expectedIds.every((id) => stdout.includes(`\"id\":\"${id}\",\"type\":\"response\"`))) {
        responsesComplete = true;
        void Promise.resolve(settle?.()).then(() => {
          readyToClose = true;
          child.stdin.end();
          setTimeout(() => child.kill("SIGTERM"), 3_000).unref();
        }, (error: unknown) => {
          child.kill("SIGTERM");
          reject(error);
        });
      }
    });
    child.stderr.on("data", (value: Buffer) => { stderr += value; });
    child.on("error", reject);
    child.on("close", (code) => responsesComplete && readyToClose || code === 0 ? resolve(stdout) : reject(new Error(`Pi exited ${String(code)}: ${stderr}\n${stdout}`)));
    setTimeout(() => {
      if (responsesComplete) return;
      child.kill("SIGTERM");
      reject(new Error(`Pi RPC timed out.\n${stderr}\n${stdout}`));
    }, 20_000).unref();
    child.stdin.write(input);
  });
}

async function createCompletedSession(cwd: string, agentRoot: string, message: string): Promise<void> {
  const previousAgentRoot = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentRoot;
  try {
    const manager = SessionManager.create(cwd);
    manager.appendMessage({ role: "user", content: message, timestamp: Date.now() });
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "I will keep that durable deployment decision." }],
      provider: "local",
      model: "test",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop",
      timestamp: Date.now(),
    });
  } finally {
    if (previousAgentRoot === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentRoot;
  }
}

async function listCompletedSessions(cwd: string, agentRoot: string) {
  const previousAgentRoot = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentRoot;
  try { return await SessionManager.list(cwd); }
  finally {
    if (previousAgentRoot === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentRoot;
  }
}

async function createFakeWorker(root: string): Promise<string> {
  const path = join(root, "fake-pi.mjs");
  await writeFile(path, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const candidate = process.env.PI_DREAM_CANDIDATE;
const run = process.env.PI_DREAM_RUN;
if (!candidate || !run) process.exit(2);
const manifest = JSON.parse(readFileSync(join(run, "job.json"), "utf8"));
const entry = manifest.sessions?.[0]?.entryIds?.[0];
const sessionSource = entry ? \`session://\${manifest.sessionIds[0]}/\${entry}\` : \`session://\${manifest.sessionIds[0]}\`;
writeFileSync(join(candidate, "deployments.md"), "# Deployment rhythm\\n\\nReleases use blue-green deployment and require healthy checks.\\n");
writeFileSync(join(candidate, ".pi-dream", "provenance.jsonl"), JSON.stringify({ path: "deployments.md", sources: [sessionSource], dreamId: manifest.id }) + "\\n");
`, { mode: 0o700 });
  await chmod(path, 0o700);
  return path;
}

async function waitForDream(dataRoot: string, state: string, excluded = new Set<string>()): Promise<string> {
  const deadline = Date.now() + 30_000;
  const observed = new Map<string, string>();
  while (Date.now() < deadline) {
    const names = await readdir(join(dataRoot, "runs")).catch(() => []);
    for (const name of names.filter((value) => value.startsWith("dream_") && !excluded.has(value))) {
      const manifest = JSON.parse(await readFile(join(dataRoot, "runs", name, "job.json"), "utf8")) as { state: string };
      observed.set(name, manifest.state);
      if (manifest.state === state) return name;
      if (manifest.state === "failed" || manifest.state === "cancelled") throw new Error(`Dream ${name} ended as ${manifest.state}`);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  const details = await Promise.all([...observed.keys()].map(async (name) => {
    const workerLog = await readFile(join(dataRoot, "runs", name, "worker.log"), "utf8").catch(() => "<no worker log>");
    const errorLog = await readFile(join(dataRoot, "runs", name, "error.log"), "utf8").catch(() => "<no error log>");
    return `${name}: ${observed.get(name)}\nworker: ${workerLog}\nerror: ${errorLog}`;
  }));
  throw new Error(`Timed out waiting for a dream to reach ${state}.\n${details.join("\n")}`);
}
