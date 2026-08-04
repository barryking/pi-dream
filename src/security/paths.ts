import { lstat, readdir, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { DreamError } from "../core/errors.js";

export function assertInside(root: string, candidate: string): string {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  const relativePath = relative(resolvedRoot, resolvedCandidate);
  if (relativePath.startsWith(`..${sep}`) || relativePath === ".." || relativePath === "" && resolvedRoot !== resolvedCandidate) {
    throw new DreamError(`Path escapes Pi Dream root: ${candidate}`, "PATH_ESCAPE");
  }
  return resolvedCandidate;
}

export function assertSafeRelativePath(value: string): string {
  if (!value || value.startsWith("/") || value.split(/[\\/]/).some((part) => !part || part === "." || part === "..")) {
    throw new DreamError(`Unsafe store path: ${value}`, "UNSAFE_PATH");
  }
  return value;
}

export async function assertNoSymlinks(root: string): Promise<void> {
  async function walk(current: string): Promise<void> {
    const info = await lstat(current);
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw new DreamError(`Forbidden filesystem entry: ${current}`, "FORBIDDEN_FILE");
    if (!info.isDirectory()) return;
    for (const item of await readdir(current)) await walk(resolve(current, item));
  }
  await realpath(root).catch(() => undefined);
  await walk(root);
}
