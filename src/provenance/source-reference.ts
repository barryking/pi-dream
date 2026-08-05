export interface SessionSourceReference {
  kind: "session";
  sessionId: string;
  entryId?: string;
}

export interface MemorySourceReference {
  kind: "memory";
  storeId: string;
  path: string;
  commit: string;
}

export type SourceReference = SessionSourceReference | MemorySourceReference;

export function sessionSourceReference(sessionId: string, entryId: string): string {
  return `session://${sessionId}/${entryId}`;
}

export function memorySourceReference(storeId: string, path: string, commit: string): string {
  return `memory://${storeId}/${path}@${commit}`;
}

export function sourceMarker(source: string): string {
  return `<!-- pi-dream-source: ${source} -->`;
}

export function parseSourceReference(source: string): SourceReference | undefined {
  const session = /^session:\/\/([^/]+)(?:\/([^/]+))?$/.exec(source);
  if (session?.[1]) {
    return {
      kind: "session",
      sessionId: session[1],
      ...(session[2] ? { entryId: session[2] } : {}),
    };
  }

  const memory = /^memory:\/\/([^/]+)\/(.+)@([^@]+)$/.exec(source);
  if (!memory?.[1] || !memory[2] || !memory[3]) return undefined;
  return { kind: "memory", storeId: memory[1], path: memory[2], commit: memory[3] };
}
