import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

const requested = process.argv[2] ?? "all";
const valid = new Set(["all", "unit", "integration", "e2e"]);
if (!valid.has(requested)) throw new Error(`Unknown test suite: ${requested}`);

const groups = [];
if (requested === "all" || requested === "unit") groups.push(await testFiles("unit"));
if (requested === "all" || requested === "integration") groups.push(await testFiles("integration"));
if (requested === "all" || requested === "e2e") {
  for (const file of await testFiles("e2e")) groups.push([file]);
}

const children = new Set();
let interrupted;
const forwardSignal = (signal) => {
  interrupted = signal;
  terminateChildren(signal);
};
const onInterrupt = () => forwardSignal("SIGINT");
const onTerminate = () => forwardSignal("SIGTERM");
process.once("SIGINT", onInterrupt);
process.once("SIGTERM", onTerminate);

const runs = groups.map((files) => run(files));
try {
  await Promise.all(runs);
} catch (error) {
  terminateChildren("SIGTERM");
  await Promise.allSettled(runs);
  if (!interrupted) throw error;
} finally {
  process.removeListener("SIGINT", onInterrupt);
  process.removeListener("SIGTERM", onTerminate);
}
if (interrupted) process.exitCode = interrupted === "SIGINT" ? 130 : 143;

async function testFiles(directory) {
  const root = join("test", directory);
  return (await readdir(root))
    .filter((name) => name.endsWith(".test.ts"))
    .sort()
    .map((name) => join(root, name));
}

function run(files) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--test", ...files], {
      stdio: "inherit",
    });
    children.add(child);
    child.on("error", (error) => { children.delete(child); reject(error); });
    child.on("close", (code, signal) => {
      children.delete(child);
      if (code === 0) resolve();
      else reject(new Error(`Test process failed${signal ? ` with ${signal}` : ` with exit code ${String(code)}`}`));
    });
  });
}

function terminateChildren(signal) {
  for (const child of children) child.kill(signal);
}
