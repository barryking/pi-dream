export interface WorkspaceMembership {
  repositoryIdentity: string;
  storeId: string;
}

export interface Connection {
  from: string;
  to: string;
}

export interface WorkspaceManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  targetStore: string;
  repositories: WorkspaceMembership[];
  connections: Connection[];
}

export interface WorkspaceState {
  schemaVersion: 1;
  workspaces: Record<string, WorkspaceManifest>;
  primaryByRepositoryScope: Record<string, string>;
}
