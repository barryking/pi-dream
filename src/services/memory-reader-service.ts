import { createHash } from "node:crypto";
import { join } from "node:path";
import type {
  DreamMemoryReader,
  MemoryDocument,
  MemoryDocumentReference,
  MemoryHit,
  MemorySearchContext,
} from "../domain/memory-reader.js";
import { DreamMemoryError } from "../domain/memory-reader.js";
import type { StoreRecord } from "../domain/store.js";
import type { GitStoreBackend, GitTreeEntry } from "../git/backend.js";
import { assertSafeRelativePath } from "../security/paths.js";
import { findSecret } from "../security/secrets.js";
import { STORE_METADATA_DIRECTORY } from "./store-content-service.js";
import { compareMemoryHits, MAX_DOCUMENT_BYTES, MAX_SEARCH_BYTES, MAX_SEARCH_RESULTS, scoreMemoryDocument } from "./memory-search.js";
import { ReadOnlyDreamState } from "./read-only-dream-state.js";

const STORE_METADATA_PATH = `${STORE_METADATA_DIRECTORY}/store.json`;
const decoder = new TextDecoder("utf-8", { fatal: true });

export class MemoryReaderService implements DreamMemoryReader {
  private readonly state: ReadOnlyDreamState;

  constructor(private readonly root: string, private readonly git: GitStoreBackend) {
    this.state = new ReadOnlyDreamState(root, git);
  }

  async assertAvailable(): Promise<void> { return this.state.assertAvailable(); }
  async discover(cwd: string): Promise<MemorySearchContext> { return this.state.discover(cwd); }

  async search(context: MemorySearchContext, query: string): Promise<MemoryHit[]> {
    if (typeof query !== "string" || !query.trim()) throw new DreamMemoryError("Memory search query must not be empty", "INVALID_QUERY");
    const stores = await this.state.validateContext(context);
    const hits: MemoryHit[] = [];
    let scannedBytes = 0;

    for (const { version, record } of stores) {
      const entries = await this.documentsAt(record, version.commit);
      for (const entry of entries) {
        if (scannedBytes + entry.size > MAX_SEARCH_BYTES) continue;
        const bytes = await this.readEntry(record, version.commit, entry);
        scannedBytes += bytes.byteLength;
        const content = decodeDocument(bytes, entry.path);
        assertNoSecret(content, entry.path);
        const sha256 = hash(bytes);
        const hit = scoreMemoryDocument(version, entry.path, content, sha256, query);
        if (hit) hits.push(hit);
      }
    }
    return hits.sort(compareMemoryHits).slice(0, MAX_SEARCH_RESULTS);
  }

  async read(reference: MemoryDocumentReference): Promise<MemoryDocument> {
    assertReference(reference);
    const record = await this.state.store(reference);
    const entries = await this.documentsAt(record, reference.commit);
    const entry = entries.find((candidate) => candidate.path === reference.path);
    if (!entry) throw new DreamMemoryError(`Memory document does not exist at the referenced Store version: ${reference.path}`, "DOCUMENT_NOT_FOUND");
    const bytes = await this.readEntry(record, reference.commit, entry);
    const content = decodeDocument(bytes, entry.path);
    assertNoSecret(content, entry.path);
    const sha256 = hash(bytes);
    if (sha256 !== reference.sha256) throw new DreamMemoryError("Memory document hash does not match its immutable reference", "INVALID_REFERENCE");
    return { ...reference, content };
  }

  private async documentsAt(record: StoreRecord, commit: string): Promise<GitTreeEntry[]> {
    assertRegistryToken(record.lineageId);
    const barePath = join(this.root, "repositories", `lineage_${record.lineageId}.git`);
    let entries: GitTreeEntry[];
    try { entries = await this.git.listTree(barePath, commit); }
    catch (error) { throw new DreamMemoryError("The referenced Store version is unavailable", "STORE_VERSION_NOT_FOUND", { cause: error }); }
    for (const entry of entries) validateTreeEntry(entry);
    const metadataEntry = entries.find((entry) => entry.path === STORE_METADATA_PATH);
    if (!metadataEntry) throw new DreamMemoryError("Store metadata is missing from the referenced version", "UNSAFE_DOCUMENT");
    const metadataBytes = await this.readEntry(record, commit, metadataEntry);
    const metadataText = decodeDocument(metadataBytes, STORE_METADATA_PATH);
    let metadata: { schemaVersion?: number; id?: string };
    try { metadata = JSON.parse(metadataText) as { schemaVersion?: number; id?: string }; }
    catch (error) { throw new DreamMemoryError("Store metadata is malformed", "UNSAFE_DOCUMENT", { cause: error }); }
    if (metadata.schemaVersion !== 1 || metadata.id !== record.id) {
      throw new DreamMemoryError("Store metadata does not match the referenced Store", "UNSAFE_DOCUMENT");
    }
    const documents = entries.filter((entry) => !entry.path.startsWith(`${STORE_METADATA_DIRECTORY}/`));
    if (documents.length > 2000) throw new DreamMemoryError("Store exceeds 2,000 documents", "UNSAFE_DOCUMENT");
    return documents.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  }

  private async readEntry(record: StoreRecord, commit: string, entry: GitTreeEntry): Promise<Buffer> {
    try {
      const bytes = await this.git.readBlob(this.lineagePath(record), commit, entry.path);
      if (bytes.byteLength !== entry.size) throw new Error("Git blob size changed while reading");
      return bytes;
    } catch (error) {
      if (error instanceof DreamMemoryError) throw error;
      throw new DreamMemoryError(`Unable to read memory document: ${entry.path}`, "STORE_VERSION_NOT_FOUND", { cause: error });
    }
  }

  private lineagePath(record: StoreRecord): string {
    assertRegistryToken(record.lineageId);
    return join(this.root, "repositories", `lineage_${record.lineageId}.git`);
  }
}

function validateTreeEntry(entry: GitTreeEntry): void {
  try { assertSafeRelativePath(entry.path); }
  catch (error) { throw new DreamMemoryError(`Store contains an unsafe path: ${entry.path}`, "UNSAFE_DOCUMENT", { cause: error }); }
  if (entry.mode !== "100644" && entry.mode !== "100755") throw new DreamMemoryError(`Store contains a symlink or special file: ${entry.path}`, "UNSAFE_DOCUMENT");
  if (entry.type !== "blob") throw new DreamMemoryError(`Store contains a non-document entry: ${entry.path}`, "UNSAFE_DOCUMENT");
  if (entry.path.length > 512) throw new DreamMemoryError(`Store path is too long: ${entry.path}`, "UNSAFE_DOCUMENT");
  if (entry.path.split("/").length > 16) throw new DreamMemoryError(`Store path is too deep: ${entry.path}`, "UNSAFE_DOCUMENT");
  if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_DOCUMENT_BYTES) {
    throw new DreamMemoryError(`Store document is too large: ${entry.path}`, "UNSAFE_DOCUMENT");
  }
}

function assertReference(reference: MemoryDocumentReference): void {
  if (!reference || typeof reference.storeId !== "string" || typeof reference.storeName !== "string"
    || (reference.storeScope !== "repository" && reference.storeScope !== "workspace")
    || typeof reference.commit !== "string" || !/^[0-9a-f]{40,64}$/.test(reference.commit)
    || typeof reference.path !== "string" || typeof reference.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(reference.sha256)) {
    throw new DreamMemoryError("Memory document reference is invalid", "INVALID_REFERENCE");
  }
  try { assertSafeRelativePath(reference.path); }
  catch (error) { throw new DreamMemoryError("Memory document reference contains an unsafe path", "INVALID_REFERENCE", { cause: error }); }
  if (reference.path.startsWith(`${STORE_METADATA_DIRECTORY}/`)) throw new DreamMemoryError("Reserved Store metadata cannot be read through the memory API", "INVALID_REFERENCE");
}

function assertRegistryToken(value: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(value)) throw new DreamMemoryError("Store registry metadata is unsafe", "DREAM_PROVIDER_UNHEALTHY");
}

function decodeDocument(bytes: Buffer, path: string): string {
  try { return decoder.decode(bytes); }
  catch (error) { throw new DreamMemoryError(`Store document is not UTF-8: ${path}`, "UNSAFE_DOCUMENT", { cause: error }); }
}

function assertNoSecret(content: string, path: string): void {
  if (findSecret(content)) throw new DreamMemoryError(`Potential secret found in ${path}`, "UNSAFE_DOCUMENT");
}

function hash(bytes: Buffer): string { return createHash("sha256").update(bytes).digest("hex"); }
