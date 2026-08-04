import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

export class AuditService {
  constructor(private readonly root: string) {}
  async record(type: string, details: Record<string, unknown>): Promise<void> {
    const directory = join(this.root, "logs");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await appendFile(join(directory, "audit.jsonl"), `${JSON.stringify({ timestamp: new Date().toISOString(), type, ...details })}\n`, { mode: 0o600 });
  }
}
