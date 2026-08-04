import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createRuntime, type Runtime } from "../src/extension/runtime.js";
import { registerCommands } from "../src/extension/commands.js";

export default async function piDream(pi: ExtensionAPI): Promise<void> {
  const runtime = await createRuntime(pi);
  let sessionId = "";

  registerCommands(pi, runtime);

  pi.on("session_start", async (_event, ctx) => {
    sessionId = ctx.sessionManager.getSessionId();
    const repositoryRoot = await runtime.git.run(["-C", ctx.cwd, "rev-parse", "--show-toplevel"]).then((result) => result.stdout).catch(() => undefined);
    if (!repositoryRoot) return;
    const store = await runtime.stores.resolveRepositoryStore(repositoryRoot);
    await runtime.sessionMemory.start(sessionId, store);
    const recoveryItems = await runtime.recovery.scan(sessionId);
    if (recoveryItems.length && ctx.hasUI) ctx.ui.notify(`Pi Dream found ${recoveryItems.length} uncommitted recovery item${recoveryItems.length === 1 ? "" : "s"}. Run /memory recover.`, "warning");
  });

  pi.on("before_agent_start", async (event, ctx) => {
    if (!runtime.sessionMemory.attachments(sessionId).length) return;
    let attached = runtime.sessionMemory.attachments(sessionId);
    try { attached = await runtime.sessionMemory.refresh(sessionId); }
    catch (error) { if (ctx.hasUI) ctx.ui.notify(`Pi Dream attachment needs recovery: ${error instanceof Error ? error.message : String(error)}`, "warning"); }
    const registry = await runtime.registry.read();
    const descriptors = attached.flatMap((attachment) => {
      const store = registry.stores[attachment.storeId];
      return store ? [runtime.attachments.descriptor(store, attachment)] : [];
    });
    return { systemPrompt: `${event.systemPrompt}\n\n${descriptors.join("\n\n")}` };
  });

  pi.on("turn_end", async (event, ctx) => {
    for (const attachment of runtime.sessionMemory.attachments(sessionId)) {
      const store = await runtime.registry.store(attachment.storeId);
      if (attachment.access !== "read_write") continue;
      try { await runtime.stores.commitAttachment(store, attachment.worktreePath, sessionId, event.turnIndex, ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "unknown", attachment.attachedHead); }
      catch (error) { if (ctx.hasUI) ctx.ui.notify(`Pi Dream could not persist memory: ${error instanceof Error ? error.message : String(error)}`, "error"); }
    }
  });

  pi.on("session_shutdown", async () => {
    await runtime.sessionMemory.stop(sessionId);
  });
}
