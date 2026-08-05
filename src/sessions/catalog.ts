import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager, type SessionInfo } from "@earendil-works/pi-coding-agent";
import type { DreamSessionEvidence } from "../domain/dream.js";
import { DreamError } from "../core/errors.js";
import { prepareTranscript } from "./sanitizer.js";

export class SessionCatalog {
  constructor(private readonly sessionDir?: string) {}

  async eligible(cwds: string[], currentSessionId?: string): Promise<SessionInfo[]> {
    const byId = new Map<string, SessionInfo>();
    for (const cwd of [...new Set(cwds)]) {
      for (const session of await SessionManager.list(cwd, this.sessionDir)) {
        if (session.id !== currentSessionId && session.messageCount >= 2) byId.set(session.id, session);
      }
    }
    return [...byId.values()].sort((left, right) => right.modified.getTime() - left.modified.getTime()).slice(0, 100);
  }

  select(eligible: SessionInfo[], selectors?: string[]): SessionInfo[] {
    if (!selectors?.length) return eligible;
    return selectors.map((selector) => {
      const matches = eligible.filter((session) => session.id === selector || session.id.startsWith(selector));
      if (matches.length !== 1) throw new DreamError(`Session selector '${selector}' matched ${matches.length} sessions`, "SESSION_SELECTOR");
      return matches[0]!;
    });
  }

  async prepare(sessions: SessionInfo[], runPath: string): Promise<DreamSessionEvidence[]> {
    const directory = join(runPath, "transcripts");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    return Promise.all(sessions.map(async (session) => {
      const prepared = await prepareTranscript(session.path, session.id);
      const preparedPath = join(directory, `${session.id}.md`);
      await writeFile(preparedPath, prepared.content, { encoding: "utf8", mode: 0o600 });
      return { id: session.id, sourcePath: session.path, preparedPath, sha256: prepared.sha256, entryIds: prepared.entryIds };
    }));
  }
}
