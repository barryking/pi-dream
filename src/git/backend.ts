import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { DreamError } from "../core/errors.js";

export interface GitResult { stdout: string; stderr: string; }

export class GitStoreBackend {
  async run(args: string[], options: { cwd?: string } = {}): Promise<GitResult> {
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
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("error", reject);
      child.on("close", (code) => code === 0 ? resolve({ stdout: stdout.trim(), stderr: stderr.trim() }) : reject(new DreamError(`git ${args.join(" ")} failed: ${stderr.trim()}`, "GIT_FAILED")));
    });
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
}
