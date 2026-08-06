import { homedir } from "node:os";
import { resolve } from "node:path";
import { GitStoreBackend } from "./src/git/backend.js";
import { MemoryReaderService } from "./src/services/memory-reader-service.js";

export type {
  DreamMemoryReader,
  DreamMemoryErrorCode,
  MemoryDocument,
  MemoryDocumentReference,
  MemoryHit,
  MemorySearchContext,
  MemoryStoreScope,
  MemoryStoreVersion,
} from "./src/domain/memory-reader.js";
export { DreamMemoryError } from "./src/domain/memory-reader.js";

export async function createMemoryReader(): Promise<import("./src/domain/memory-reader.js").DreamMemoryReader> {
  const root = resolve(process.env.PI_DREAM_HOME ?? `${homedir()}/.pi/dream`);
  const reader = new MemoryReaderService(root, new GitStoreBackend());
  await reader.assertAvailable();
  return reader;
}
