export type StoreScope = "personal" | "company" | "workspace" | "repository" | "path";
export type StoreState = "active" | "candidate" | "inactive" | "archived" | "discarded";
export type AccessMode = "read_only" | "read_write";

export interface StoreRecord {
  id: string;
  name: string;
  description: string;
  instructions?: string;
  scope: StoreScope;
  scopeId: string;
  lineageId: string;
  ref: string;
  head: string;
  state: StoreState;
  parentStoreId?: string;
  originatingDreamId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ActiveMapping {
  scope: StoreScope;
  scopeId: string;
  storeId: string;
  updatedAt: string;
}

export interface Attachment {
  sessionId: string;
  storeId: string;
  access: AccessMode;
  worktreePath: string;
  attachedHead: string;
  attachedAt: string;
}

export interface Registry {
  schemaVersion: 1;
  stores: Record<string, StoreRecord>;
  activeMappings: Record<string, ActiveMapping>;
  repositoryAliases: Record<string, string>;
  attachments: Record<string, Attachment[]>;
}

export const mappingKey = (scope: StoreScope, scopeId: string) => `${scope}:${scopeId}`;
