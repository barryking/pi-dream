import { appendFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createId, now } from "../core/ids.js";
import { DreamError } from "../core/errors.js";
import { GitStoreBackend } from "../git/backend.js";
import { assertNoSymlinks, assertSafeRelativePath } from "../security/paths.js";
import { findSecret } from "../security/secrets.js";

export const STORE_METADATA_DIRECTORY = ".pi-dream";

const MAX_DOCUMENT_BYTES = 100 * 1024;

/** Owns Store document policy and managed metadata, independent of Store refs. */
export class StoreContentService {
  constructor(private readonly git: GitStoreBackend) {}

  async validateWorktree(worktree: string, expectedStoreId?: string): Promise<void> {
    await assertNoSymlinks(worktree);
    const metadata = JSON.parse(await readFile(join(worktree, STORE_METADATA_DIRECTORY, "store.json"), "utf8")) as { schemaVersion?: number; id?: string };
    if (metadata.schemaVersion !== 1 || !metadata.id || (expectedStoreId && metadata.id !== expectedStoreId)) throw new DreamError("Reserved Store metadata was modified", "METADATA_TAMPERED");
    const paths = await listFiles(worktree);
    const documents = paths.filter((path) => !path.startsWith(`${STORE_METADATA_DIRECTORY}/`));
    if (documents.length > 2000) throw new DreamError("Store exceeds 2,000 documents", "STORE_LIMIT");
    for (const path of paths) {
      assertSafeRelativePath(path);
      if (path.length > 512) throw new DreamError(`Store path is too long: ${path}`, "PATH_LIMIT");
      if (path.split("/").length > 16) throw new DreamError(`Store path is too deep: ${path}`, "PATH_DEPTH");
      const content = await readFile(join(worktree, path));
      if (content.byteLength > MAX_DOCUMENT_BYTES) throw new DreamError(`Document is too large: ${path}`, "DOCUMENT_LIMIT");
      const text = content.toString("utf8");
      if (Buffer.from(text, "utf8").compare(content) !== 0) throw new DreamError(`Document is not UTF-8: ${path}`, "INVALID_ENCODING");
      if (findSecret(text)) throw new DreamError(`Potential secret found in ${path}`, "SECRET_DETECTED");
    }
  }

  async writeStoreMetadata(worktree: string, store: { id: string; lineageId: string; parentStoreId?: string; originatingDreamId?: string }, initialize = true): Promise<void> {
    await mkdir(join(worktree, STORE_METADATA_DIRECTORY), { recursive: true, mode: 0o700 });
    await writeFile(join(worktree, STORE_METADATA_DIRECTORY, "store.json"), `${JSON.stringify({ schemaVersion: 1, id: store.id, lineageId: store.lineageId, parentStoreId: store.parentStoreId, originatingDreamId: store.originatingDreamId }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    if (!initialize) return;
    await writeFile(join(worktree, STORE_METADATA_DIRECTORY, "memories.json"), "{\n  \"schemaVersion\": 1,\n  \"paths\": {},\n  \"retired\": {}\n}\n", { encoding: "utf8", mode: 0o600 });
    await writeFile(join(worktree, STORE_METADATA_DIRECTORY, "provenance.jsonl"), "", { encoding: "utf8", mode: 0o600 });
  }

  async prepareDreamMetadata(worktree: string, dreamId: string): Promise<void> {
    await this.git.run(["add", "-A"], { cwd: worktree });
    await this.updateMemoryMetadata(worktree, { dreamId });
  }

  async prepareAttachmentMetadata(worktree: string, sessionId: string, turnIndex: number): Promise<void> {
    await this.updateMemoryMetadata(worktree, { sessionId, turnIndex });
  }

  private async updateMemoryMetadata(worktree: string, source: { sessionId: string; turnIndex: number } | { dreamId: string }): Promise<void> {
    if (!await this.git.status(worktree)) return;
    const metadataPath = join(worktree, STORE_METADATA_DIRECTORY, "memories.json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8")) as { schemaVersion: 1; paths: Record<string, string>; retired?: Record<string, string> };
    metadata.retired ??= {};
    const nameStatus = (await this.git.run(["diff", "--cached", "--name-status", "--find-renames", "HEAD"], { cwd: worktree })).stdout.split("\n").filter(Boolean);
    for (const line of nameStatus) {
      const [statusCode, oldPath, newPath] = line.split("\t");
      if (statusCode?.startsWith("R") && oldPath && newPath && metadata.paths[oldPath]) {
        metadata.paths[newPath] = metadata.paths[oldPath];
        delete metadata.paths[oldPath];
      }
    }
    const currentDocuments = (await listFiles(worktree)).filter((path) => path !== ".git" && !path.startsWith(`${STORE_METADATA_DIRECTORY}/`));
    const current = new Set(currentDocuments);
    for (const path of currentDocuments) metadata.paths[path] ??= createId("memory");
    for (const [path, id] of Object.entries(metadata.paths)) {
      if (!current.has(path)) { metadata.retired[path] = id; delete metadata.paths[path]; }
    }
    await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    const changedPaths = [...new Set(nameStatus.flatMap((line) => {
      const [statusCode, first, second] = line.split("\t");
      return statusCode?.startsWith("R") ? [second ?? first] : [first];
    }))].filter((path): path is string => Boolean(path && path !== ".git" && !path.startsWith(`${STORE_METADATA_DIRECTORY}/`)));
    for (const path of changedPaths) {
      await appendFile(join(worktree, STORE_METADATA_DIRECTORY, "provenance.jsonl"), `${JSON.stringify({ memoryId: metadata.paths[path] ?? metadata.retired[path], path, ...source, recordedAt: now() })}\n`, { encoding: "utf8", mode: 0o600 });
    }
  }
}

async function listFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current)) {
      const absolute = join(current, entry);
      const info = await stat(absolute);
      if (info.isDirectory()) await walk(absolute);
      else if (info.isFile()) files.push(relative(root, absolute));
    }
  }
  await walk(root);
  return files;
}
