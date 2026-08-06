import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { DreamError } from "../core/errors.js";

export interface GitResult { stdout: string; stderr: string; }
export interface GitTreeEntry { mode: string; type: string; hash: string; size: number; path: string; }

export class GitStoreBackend {
  async run(args: string[], options: { cwd?: string } = {}): Promise<GitResult> {
    const result = await this.runRaw(args, options);
    return { stdout: result.stdout.toString("utf8").trim(), stderr: result.stderr };
  }

  async ensureBareRepository(path: string): Promise<void> {
    await mkdir(path, { recursive: true, mode: 0o700 });
    try { await this.run(["--git-dir", path, "rev-parse", "--is-bare-repository"]); }
    catch { await this.run(["init", "--bare", path]); }
  }

  async writeRef(barePath: string, ref: string, commit: string, expected?: string): Promise<void> {
    const args = ["--git-dir", barePath, "update-ref", ref, commit];
    if (expected) args.push(expected);
    await this.run(args);
  }

  async readRef(barePath: string, ref: string): Promise<string> {
    return (await this.run(["--git-dir", barePath, "rev-parse", ref])).stdout;
  }

  async listTree(barePath: string, commit: string): Promise<GitTreeEntry[]> {
    const { stdout } = await this.runRaw(["--git-dir", barePath, "ls-tree", "-r", "-l", "-z", commit]);
    return stdout.toString("utf8").split("\0").filter(Boolean).map((line) => {
      const separator = line.indexOf("\t");
      const header = separator >= 0 ? line.slice(0, separator) : "";
      const path = separator >= 0 ? line.slice(separator + 1) : "";
      const [mode = "", type = "", hash = "", sizeText = ""] = header.split(/ +/);
      return { mode, type, hash, size: Number(sizeText), path };
    });
  }

  async readBlob(barePath: string, commit: string, path: string): Promise<Buffer> {
    return (await this.runRaw(["--git-dir", barePath, "show", `${commit}:${path}`])).stdout;
  }

  async addWorktree(barePath: string, worktree: string, commit: string): Promise<void> {
    await rm(worktree, { recursive: true, force: true });
    await mkdir(join(worktree, ".."), { recursive: true, mode: 0o700 });
    await this.run(["--git-dir", barePath, "worktree", "add", "--detach", worktree, commit]);
  }

  async removeWorktree(barePath: string, worktree: string): Promise<void> {
    await this.run(["--git-dir", barePath, "worktree", "remove", "--force", worktree]).catch(async () => rm(worktree, { recursive: true, force: true }));
  }

  async status(worktree: string): Promise<string> { return (await this.run(["status", "--porcelain"], { cwd: worktree })).stdout; }

  async resetWorktree(worktree: string, commit: string): Promise<void> {
    await this.run(["reset", "--hard", commit], { cwd: worktree });
  }

  async commitAll(worktree: string, message: string, trailers: Record<string, string>): Promise<string | undefined> {
    if (!(await this.status(worktree))) return undefined;
    await this.run(["add", "-A"], { cwd: worktree });
    const trailerArgs = Object.entries(trailers).flatMap(([key, value]) => ["--trailer", `${key}: ${value}`]);
    await this.run(["commit", "-m", message, ...trailerArgs], { cwd: worktree });
    return (await this.run(["rev-parse", "HEAD"], { cwd: worktree })).stdout;
  }

  async diff(barePath: string, from: string, to: string): Promise<string> {
    return (await this.run(["--git-dir", barePath, "diff", "--no-ext-diff", from, to])).stdout;
  }

  private async runRaw(args: string[], options: { cwd?: string } = {}): Promise<{ stdout: Buffer; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn("git", ["-c", "core.hooksPath=/dev/null", ...args], {
        cwd: options.cwd,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_AUTHOR_NAME: "Pi Dream",
          GIT_AUTHOR_EMAIL: "pi-dream@localhost",
          GIT_COMMITTER_NAME: "Pi Dream",
          GIT_COMMITTER_EMAIL: "pi-dream@localhost",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const chunks: Buffer[] = [];
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => { chunks.push(chunk); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("error", reject);
      child.on("close", (code) => code === 0
        ? resolve({ stdout: Buffer.concat(chunks), stderr: stderr.trim() })
        : reject(new DreamError(`git ${args.join(" ")} failed: ${stderr.trim()}`, "GIT_FAILED")));
    });
  }
}
