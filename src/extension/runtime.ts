import { chmod, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { GitStoreBackend } from "../git/backend.js";
import { RegistryService } from "../services/registry-service.js";
import { StoreService } from "../services/store-service.js";
import { AttachmentService } from "../services/attachment-service.js";
import { AuditService } from "../services/audit-service.js";
import { VerificationService } from "../services/verification-service.js";
import { DreamService } from "../services/dream-service.js";
import { WorkspaceService } from "../services/workspace-service.js";
import { SessionCatalog } from "../sessions/catalog.js";
import { RecoveryService } from "../services/recovery-service.js";
import { RepositoryDiscoveryService } from "../services/repository-discovery-service.js";
import { PiDreamWorker } from "../worker/pi-dream-worker.js";
import { SessionMemoryService } from "../services/session-memory-service.js";

export interface Runtime {
  root: string;
  registry: RegistryService;
  stores: StoreService;
  attachments: AttachmentService;
  sessionMemory: SessionMemoryService;
  dreams: DreamService;
  workspaces: WorkspaceService;
  sessions: SessionCatalog;
  recovery: RecoveryService;
  repositories: RepositoryDiscoveryService;
  git: GitStoreBackend;
}

export async function createRuntime(_pi: ExtensionAPI): Promise<Runtime> {
  const root = resolve(process.env.PI_DREAM_HOME ?? `${process.env.HOME ?? process.cwd()}/.pi/dream`);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  const git = new GitStoreBackend();
  const registry = new RegistryService(root);
  const audit = new AuditService(root);
  const stores = new StoreService(root, registry, git, audit);
  const attachments = new AttachmentService(root, stores, registry);
  const dreams = new DreamService(root, registry, stores, git, new VerificationService(stores, git), audit, new PiDreamWorker());
  const workspaces = new WorkspaceService(root, registry, stores, audit);
  const sessionMemory = new SessionMemoryService(attachments, workspaces);
  const sessions = new SessionCatalog();
  const recovery = new RecoveryService(root, registry, git, dreams, stores);
  const repositories = new RepositoryDiscoveryService(registry, git);
  await registry.initialize();
  return { root, registry, stores, attachments, sessionMemory, dreams, workspaces, sessions, recovery, repositories, git };
}
