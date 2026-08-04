import { realpath } from "node:fs/promises";
import { basename } from "node:path";
import type { GitStoreBackend } from "../git/backend.js";

export interface RepositoryIdentity {
  name: string;
  root: string;
  identity: string;
}

export async function identifyRepository(path: string, git: GitStoreBackend): Promise<RepositoryIdentity | undefined> {
  const reportedRoot = await git.run(["-C", path, "rev-parse", "--show-toplevel"]).then((result) => result.stdout).catch(() => undefined);
  if (!reportedRoot) return undefined;
  const root = await realpath(reportedRoot).catch(() => undefined);
  if (!root) return undefined;
  const remote = await git.run(["-C", root, "remote", "get-url", "origin"]).then((result) => result.stdout).catch(() => "");
  return { name: basename(root), root, identity: remote ? `remote:${normaliseRemote(remote)}` : `path:${root}` };
}

export function normaliseRemote(remote: string): string {
  return remote.trim().replace(/^git@([^:]+):/, "$1/").replace(/^https?:\/\//, "").replace(/\.git$/, "").replace(/\/$/, "").toLowerCase();
}

export function repositoryNameFromIdentity(identity: string): string | undefined {
  if (!identity.startsWith("remote:")) return undefined;
  const value = identity.slice(7);
  return value.slice(value.lastIndexOf("/") + 1) || undefined;
}
