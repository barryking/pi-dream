import type { Attachment, StoreRecord } from "../domain/store.js";
import { DreamError } from "../core/errors.js";
import { AttachmentService } from "./attachment-service.js";
import { WorkspaceService } from "./workspace-service.js";

export type SessionMemoryMode = "repository_and_shared" | "repository_only";

interface SessionMemoryState {
  repository: StoreRecord;
  mode: SessionMemoryMode;
  attachments: Attachment[];
}

export class SessionMemoryService {
  private readonly sessions = new Map<string, SessionMemoryState>();

  constructor(
    private readonly attachmentService: AttachmentService,
    private readonly workspaces: WorkspaceService,
  ) {}

  async start(sessionId: string, repository: StoreRecord): Promise<Attachment[]> {
    const repositoryAttachment = await this.attachmentService.attach(sessionId, repository, "read_write");
    const shared = await this.workspaces.primaryStore(repository);
    const sharedAttachment = shared ? await this.attachmentService.attach(sessionId, shared, "read_only") : undefined;
    const attachments = [repositoryAttachment, ...(sharedAttachment ? [sharedAttachment] : [])];
    this.sessions.set(sessionId, { repository, mode: sharedAttachment ? "repository_and_shared" : "repository_only", attachments });
    return [...attachments];
  }

  mode(sessionId: string): SessionMemoryMode | undefined {
    return this.sessions.get(sessionId)?.mode;
  }

  attachments(sessionId: string): Attachment[] {
    return [...(this.sessions.get(sessionId)?.attachments ?? [])];
  }

  async setMode(sessionId: string, mode: SessionMemoryMode): Promise<Attachment[]> {
    const state = this.sessions.get(sessionId);
    if (!state) throw new DreamError("No repository memory is attached to this session", "NO_SESSION_MEMORY");
    if (mode === "repository_only") {
      const sharedAttachments = state.attachments.filter((attachment) => attachment.access === "read_only");
      for (const attachment of sharedAttachments) await this.attachmentService.detach(sessionId, attachment.storeId);
      state.attachments = state.attachments.filter((attachment) => attachment.access === "read_write");
      state.mode = mode;
      return [...state.attachments];
    }

    const shared = await this.workspaces.primaryStore(state.repository);
    if (!shared) throw new DreamError("This repository has no Primary shared memory", "NO_SHARED_MEMORY");
    for (const attachment of state.attachments.filter((item) => item.access === "read_only" && item.storeId !== shared.id)) {
      await this.attachmentService.detach(sessionId, attachment.storeId);
    }
    const current = state.attachments.find((attachment) => attachment.storeId === shared.id);
    const sharedAttachment = current ?? await this.attachmentService.attach(sessionId, shared, "read_only");
    state.attachments = [...state.attachments.filter((attachment) => attachment.access === "read_write"), sharedAttachment];
    state.mode = mode;
    return [...state.attachments];
  }

  async refresh(sessionId: string): Promise<Attachment[]> {
    const state = this.sessions.get(sessionId);
    if (!state) return [];
    state.attachments = await Promise.all(state.attachments.map((attachment) => this.attachmentService.refresh(attachment)));
    return [...state.attachments];
  }

  async stop(sessionId: string): Promise<void> {
    await this.attachmentService.detachSession(sessionId);
    this.sessions.delete(sessionId);
  }
}
