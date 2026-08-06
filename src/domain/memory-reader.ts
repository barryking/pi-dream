export type MemoryStoreScope = "repository" | "workspace";

export interface MemoryStoreVersion {
  storeId: string;
  name: string;
  scope: MemoryStoreScope;
  commit: string;
}

export interface MemoryDocumentReference {
  storeId: string;
  storeName: string;
  storeScope: MemoryStoreScope;
  commit: string;
  path: string;
  sha256: string;
}

export interface MemoryHit extends MemoryDocumentReference {
  excerpt: string;
  score: number;
}

export interface MemoryDocument extends MemoryDocumentReference {
  content: string;
}

export interface MemorySearchContext {
  repositoryIdentity: string;
  stores: MemoryStoreVersion[];
}

export interface DreamMemoryReader {
  discover(cwd: string): Promise<MemorySearchContext>;
  search(context: MemorySearchContext, query: string): Promise<MemoryHit[]>;
  read(reference: MemoryDocumentReference): Promise<MemoryDocument>;
}

export type DreamMemoryErrorCode =
  | "DREAM_NOT_INITIALIZED"
  | "DREAM_PROVIDER_UNHEALTHY"
  | "REPOSITORY_NOT_FOUND"
  | "REPOSITORY_NOT_MANAGED"
  | "INVALID_CONTEXT"
  | "INVALID_QUERY"
  | "INVALID_REFERENCE"
  | "STORE_VERSION_NOT_FOUND"
  | "DOCUMENT_NOT_FOUND"
  | "UNSAFE_DOCUMENT";

export class DreamMemoryError extends Error {
  constructor(message: string, public readonly code: DreamMemoryErrorCode, options?: ErrorOptions) {
    super(message, options);
    this.name = "DreamMemoryError";
  }
}
