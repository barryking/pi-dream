import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { StoreRecord } from "../domain/store.js";
import type { Runtime } from "./runtime.js";
import { notify, notifySuccess } from "./ui.js";

const REPOSITORY_AND_SHARED = "Repository + shared memory";
const REPOSITORY_ONLY = "Repository memory only";
const BACK = "Back";

export async function configureSessionMemory(runtime: Runtime, repository: StoreRecord, ctx: ExtensionCommandContext): Promise<void> {
  const shared = await runtime.workspaces.primaryStore(repository);
  if (!shared) return notify(ctx, "This repository has no Primary shared memory. This session uses repository memory only.");
  const sessionId = ctx.sessionManager.getSessionId();
  while (true) {
    const current = runtime.sessionMemory.mode(sessionId) ?? "repository_and_shared";
    const currentLabel = current === "repository_and_shared" ? REPOSITORY_AND_SHARED : REPOSITORY_ONLY;
    const selected = await ctx.ui.select(
      `Memory for this session\n\nCurrently: ${currentLabel}\nThe repository connection will not be changed.`,
      [REPOSITORY_AND_SHARED, REPOSITORY_ONLY, BACK],
    );
    if (!selected || selected === BACK || selected === currentLabel) return;
    if (selected === REPOSITORY_ONLY) {
      const confirmed = await ctx.ui.confirm(
        "Use repository memory only?",
        `${shared.name} shared memory will be unavailable to future prompts in this session. Anything Pi already read remains in the conversation.`,
      );
      if (!confirmed) continue;
      await runtime.sessionMemory.setMode(sessionId, "repository_only");
      return notifySuccess(ctx, "This session now uses repository memory only. The shared-memory connection is unchanged.");
    }
    await runtime.sessionMemory.setMode(sessionId, "repository_and_shared");
    notifySuccess(ctx, `This session can now read ${repository.name} and ${shared.name} shared memory.`);
    return;
  }
}
