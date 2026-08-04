import { resolve, relative, isAbsolute, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const FILE_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls"]);
const WRITE_TOOLS = new Set(["write", "edit"]);

export default function dreamWorkerGuard(pi: ExtensionAPI): void {
  pi.on("tool_call", (event, ctx) => {
    if (!FILE_TOOLS.has(event.toolName)) return;
    const candidate = process.env.PI_DREAM_CANDIDATE;
    const run = process.env.PI_DREAM_RUN;
    if (!candidate || !run) return { block: true, reason: "Pi Dream worker paths are not configured." };
    const input = event.input as Record<string, unknown>;
    const rawPath = typeof input.path === "string" ? input.path : typeof input.cwd === "string" ? input.cwd : ".";
    const target = resolvePath(ctx.cwd, rawPath);
    const readable = inside(candidate, target) || inside(run, target);
    if (!readable) return { block: true, reason: "Dream workers may only read declared run evidence and the Candidate Store." };
    if (WRITE_TOOLS.has(event.toolName)) {
      if (!inside(candidate, target)) return { block: true, reason: "The Candidate Store is the dream's only writable location." };
      const metadata = join(resolve(candidate), ".pi-dream");
      if (inside(metadata, target) && target !== join(metadata, "provenance.jsonl")) return { block: true, reason: "Reserved Store metadata is managed by Pi Dream." };
    }
  });
}

function resolvePath(cwd: string, value: string): string { return resolve(isAbsolute(value) ? value : join(cwd, value)); }
function inside(root: string, value: string): boolean {
  const path = relative(resolve(root), resolve(value));
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}
