import { execFile, spawn } from "node:child_process";
import { chmod, readFile, readdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";

export const execute = promisify(execFile);

export function runPi(cwd: string, dataRoot: string, extension: string, input: string, environment: NodeJS.ProcessEnv = {}, settle?: () => Promise<void>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("pi", ["--offline", "--no-session", "--mode", "rpc", "--no-extensions", "--no-skills", "-e", extension], { cwd, env: { ...process.env, ...environment, PI_DREAM_HOME: dataRoot } });
    let stdout = "";
    let stderr = "";
    let responsesComplete = false;
    let readyToClose = false;
    let terminationTimer: ReturnType<typeof setTimeout> | undefined;
    const expectedIds = input.split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { id?: string }).id).filter((id): id is string => Boolean(id));
    child.stdout.on("data", (value: Buffer) => {
      stdout += value;
      if (!responsesComplete && expectedIds.every((id) => stdout.includes(`\"id\":\"${id}\",\"type\":\"response\"`))) {
        responsesComplete = true;
        void Promise.resolve(settle?.()).then(() => {
          readyToClose = true;
          child.stdin.end();
          terminationTimer = setTimeout(() => child.kill("SIGTERM"), 3_000);
          terminationTimer.unref();
        }, (error: unknown) => {
          child.kill("SIGTERM");
          reject(error);
        });
      }
    });
    child.stderr.on("data", (value: Buffer) => { stderr += value; });
    child.on("error", reject);
    const timeoutTimer = setTimeout(() => {
      if (responsesComplete) return;
      child.kill("SIGTERM");
      reject(new Error(`Pi RPC timed out.\n${stderr}\n${stdout}`));
    }, 20_000);
    timeoutTimer.unref();
    child.on("close", (code) => {
      if (terminationTimer) clearTimeout(terminationTimer);
      clearTimeout(timeoutTimer);
      if (responsesComplete && readyToClose || code === 0) resolve(stdout);
      else reject(new Error(`Pi exited ${String(code)}: ${stderr}\n${stdout}`));
    });
    child.stdin.write(input);
  });
}

export async function createCompletedSession(cwd: string, agentRoot: string, message: string): Promise<void> {
  const previousAgentRoot = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentRoot;
  try {
    const manager = SessionManager.create(cwd);
    manager.appendMessage({ role: "user", content: message, timestamp: Date.now() });
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "I will keep that durable deployment decision." }],
      api: "openai-completions",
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

export async function listCompletedSessions(cwd: string, agentRoot: string) {
  const previousAgentRoot = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentRoot;
  try { return await SessionManager.list(cwd); }
  finally {
    if (previousAgentRoot === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentRoot;
  }
}

export async function createFakeWorker(root: string): Promise<string> {
  const path = join(root, "fake-pi.mjs");
  await writeFile(path, `#!/usr/bin/env node
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const candidate = process.env.PI_DREAM_CANDIDATE;
const run = process.env.PI_DREAM_RUN;
if (!candidate || !run) process.exit(2);
const transcriptName = readdirSync(join(run, "transcripts")).find((name) => name.endsWith(".md"));
if (!transcriptName) process.exit(3);
const transcript = readFileSync(join(run, "transcripts", transcriptName), "utf8");
const sessionSource = transcript.match(/pi-dream-source: (session:\\/\\/[^ ]+)/)?.[1];
const dreamId = process.argv.at(-1)?.match(/Dream (dream_[^:]+):/)?.[1];
if (!sessionSource || !dreamId) process.exit(4);
writeFileSync(join(candidate, "deployments.md"), "# Deployment rhythm\\n\\nReleases use blue-green deployment and require healthy checks.\\n");
writeFileSync(join(candidate, ".pi-dream", "provenance.jsonl"), JSON.stringify({ path: "deployments.md", sources: [sessionSource], dreamId }) + "\\n");
`, { mode: 0o700 });
  await chmod(path, 0o700);
  return path;
}

export async function waitForDream(dataRoot: string, state: string, excluded = new Set<string>()): Promise<string> {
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
