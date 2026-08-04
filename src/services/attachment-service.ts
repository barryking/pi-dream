import { chmod, lstat, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { AccessMode, Attachment, StoreRecord } from "../domain/store.js";
import { DreamError } from "../core/errors.js";
import { StoreService } from "./store-service.js";
import { RegistryService } from "./registry-service.js";

export class AttachmentService {
  constructor(private readonly root: string, private readonly stores: StoreService, private readonly registry: RegistryService) {}

  async attach(sessionId: string, store: StoreRecord, access: AccessMode): Promise<Attachment> {
    const worktreePath = join(this.root, "mounts", `session_${sessionId}`, `${store.scope}-${store.id}`);
    await mkdir(join(this.root, "mounts", `session_${sessionId}`), { recursive: true, mode: 0o700 });
    await this.stores.materialize(store, worktreePath);
    if (access === "read_only") await makeReadOnly(worktreePath);
    const attachment: Attachment = { sessionId, storeId: store.id, access, worktreePath, attachedHead: store.head, attachedAt: new Date().toISOString() };
    await this.registry.update((registry) => { registry.attachments[sessionId] = [...(registry.attachments[sessionId] ?? []).filter((item) => item.storeId !== store.id), attachment]; });
    return attachment;
  }

  async detachSession(sessionId: string): Promise<void> {
    const attachments = (await this.registry.read()).attachments[sessionId] ?? [];
    for (const attachment of attachments) {
      await this.removeWorktree(attachment);
    }
    await this.registry.update((registry) => { delete registry.attachments[sessionId]; });
  }

  async detach(sessionId: string, storeId: string): Promise<void> {
    const attachment = ((await this.registry.read()).attachments[sessionId] ?? []).find((item) => item.storeId === storeId);
    if (!attachment) return;
    await this.removeWorktree(attachment);
    await this.registry.update((registry) => {
      const remaining = (registry.attachments[sessionId] ?? []).filter((item) => item.storeId !== storeId);
      if (remaining.length) registry.attachments[sessionId] = remaining;
      else delete registry.attachments[sessionId];
    });
  }

  async refresh(attachment: Attachment): Promise<Attachment> {
    const store = await this.registry.store(attachment.storeId);
    if (store.head === attachment.attachedHead) return attachment;
    const worktreeStatus = await this.stores.materializedStatus(attachment.worktreePath);
    if (worktreeStatus) throw new DreamError(`Attachment has uncommitted changes: ${attachment.worktreePath}`, "DIRTY_ATTACHMENT");
    if (attachment.access === "read_only") await makeWritable(attachment.worktreePath);
    await this.stores.refreshMaterialized(attachment.worktreePath, store.head);
    if (attachment.access === "read_only") await makeReadOnly(attachment.worktreePath);
    const refreshed = { ...attachment, attachedHead: store.head };
    await this.registry.update((registry) => { registry.attachments[attachment.sessionId] = (registry.attachments[attachment.sessionId] ?? []).map((item) => item.storeId === attachment.storeId ? refreshed : item); });
    return refreshed;
  }

  descriptor(store: StoreRecord, attachment: Attachment): string {
    return `<persistent-memory>\nStore: ${store.name}\nScope: ${store.scope}\nAccess: ${attachment.access}\nPath: ${attachment.worktreePath}\nDescription: ${store.description}\nInstructions: Consult this store when prior project knowledge may help. Record only durable information in focused Markdown files. Do not edit .pi-dream metadata.\n</persistent-memory>`;
  }

  private async removeWorktree(attachment: Attachment): Promise<void> {
    const store = await this.registry.store(attachment.storeId);
    if (attachment.access === "read_only") await makeWritable(attachment.worktreePath);
    await this.stores.removeMaterialized(store, attachment.worktreePath);
  }
}

async function makeReadOnly(root: string): Promise<void> {
  const info = await lstat(root);
  if (!info.isDirectory()) return chmod(root, 0o400);
  for (const entry of await readdir(root)) await makeReadOnly(join(root, entry));
  await chmod(root, 0o500);
}

async function makeWritable(root: string): Promise<void> {
  const info = await lstat(root);
  await chmod(root, info.isDirectory() ? 0o700 : 0o600);
  if (info.isDirectory()) for (const entry of await readdir(root)) await makeWritable(join(root, entry));
}
