import { resolve } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { DreamManifest } from "../domain/dream.js";
import type { StoreRecord } from "../domain/store.js";
import type { WorkspaceManifest } from "../domain/workspace.js";
import { DreamError } from "../core/errors.js";
import type { Runtime } from "./runtime.js";
import { changeLabel, dreamName, jobDetails, reviewSummary } from "./dream-review.js";
import { currentRepositoryStore, notify, notifySuccess, parseFlags } from "./ui.js";
import { browseAvailableMemory, browseMemory } from "./memory-browser.js";
import { NO_ADDITIONAL_MEMORY, repositoryMemoryOptions, USE_REPOSITORY_MEMORY } from "./source-picker.js";
import { chooseDreamSessions } from "./session-picker.js";
import { chooseConnectionAction } from "./connection-browser.js";
import { chooseRepositoryCandidate } from "./repository-picker.js";
import { configureSessionMemory } from "./session-memory-menu.js";
import { dreamsForRepository, resolveWorkspaceMembership, workspaceScopeOptions } from "./dream-scope.js";

const NO_REPOSITORY_MESSAGE = "This folder is not a Git repository, so Pi Dream has no repository memory to use. Start Pi from a Git repository folder, then try again.";

export function registerDreamCommand(pi: ExtensionAPI, runtime: Runtime): void {
  pi.registerCommand("dream", {
    description: "Open Pi Dream or create, connect, review, and promote memory",
    handler: async (args, ctx) => {
      const words = args.trim().split(/\s+/).filter(Boolean);
      if (!words.length) return dreamHome(runtime, ctx);
      const action = words[0]!.startsWith("--") ? "run" : words.shift()!;
      if (action === "run") { await runDream(runtime, action === words[0] ? words.slice(1) : words, ctx); return; }
      if (action === "connect") return connect(runtime, words, ctx);
      if (action === "disconnect") return disconnect(runtime, words, ctx);
      if (action === "connections") return showConnections(runtime, ctx);
      if (action === "workspace") return workspaceCommand(runtime, words, ctx);
      if (action === "list") return listDreams(runtime, ctx, words.includes("--technical"), words.includes("--all"));
      if (action === "review") return review(runtime, words[0], ctx);
      if (action === "status" && words[0]) return notify(ctx, JSON.stringify(await runtime.dreams.status(words[0]), null, 2));
      if (action === "diff" && words[0]) return notify(ctx, await runtime.dreams.diff(words[0]));
      if (action === "verify" && words[0]) return notify(ctx, JSON.stringify(await runtime.dreams.report(words[0]), null, 2));
      if (action === "inspect" && words[0] && words[1]) return notify(ctx, await runtime.dreams.inspect(words[0], words[1]));
      if (action === "provenance" && words[0]) return notify(ctx, await runtime.dreams.provenance(words[0], words[1]));
      if (action === "refresh" && words[0]) { const stale = await runtime.dreams.status(words[0]); await runDream(runtime, ["--source", stale.candidateStoreId], ctx); return; }
      if (action === "promote" && words[0]) { const dream = await runtime.dreams.status(words[0]); await runtime.dreams.promote(words[0], words.includes("--allow-stale")); return notify(ctx, rememberedMessage(dreamName(dream))); }
      if (action === "discard" && words[0]) { const dream = await runtime.dreams.status(words[0]); await runtime.dreams.discard(words[0]); return notify(ctx, `${dreamName(dream)} was set aside. Your memory is unchanged.`); }
      if (action === "cancel" && words[0]) { await runtime.dreams.cancel(words[0]); return notify(ctx, "The dream is being cancelled. Your memory remains untouched."); }
      notify(ctx, "Usage: /dream [run|review|list|status|diff|inspect|provenance|verify|refresh|promote|discard|cancel|connect|disconnect|connections|workspace]");
    },
  });
}

async function dreamHome(runtime: Runtime, ctx: ExtensionCommandContext): Promise<void> {
  while (true) {
    const repository = await currentRepositoryStore(runtime, ctx);
    if (!repository) {
      const message = `☾ Pi Dream\n\n${NO_REPOSITORY_MESSAGE}`;
      if (!ctx.hasUI) return notify(ctx, message);
      await ctx.ui.select(message, ["Close"]);
      return;
    }
    const memberships = await runtime.workspaces.memberships(repository);
    const completedSessions = await runtime.sessions.eligible([ctx.cwd], ctx.sessionManager.getSessionId());
    const dreams = runtime.dreams as { lastPromotedAt?: (store: StoreRecord) => Promise<Date | undefined> };
    const lastPromotedAt = dreams.lastPromotedAt ? await dreams.lastPromotedAt(repository) : undefined;
    const newSessions = completedSessions.filter((session) => !lastPromotedAt || session.modified > lastPromotedAt);
    const candidates = (await scopedDreams(runtime, repository, memberships)).filter((dream) => dream.state === "succeeded");
    const primary = memberships.find((item) => item.primary);
    const sessionMode = runtime.sessionMemory.mode(ctx.sessionManager.getSessionId());
    const sessionMemory = primary && sessionMode !== "repository_only" ? "Repository + shared memory" : "Repository memory only";
    const sessionSummary = completedSessions.length
      ? `${completedSessions.length} completed · ${newSessions.length ? `${newSessions.length} new to remember` : "none new to remember"}`
      : "No completed sessions yet";
    const summary = `☾ Pi Dream — ${repository.name}\n\nMemory          ${repository.name}\nShared memory   ${primary?.manifest.name ?? "Not connected"}\nThis session    ${sessionMemory}\nSessions        ${sessionSummary}\nDreams          ${candidates.length} ready to review`;
    if (!ctx.hasUI) return notify(ctx, summary);
    const actions = ["Begin a dream", ...(candidates.length ? ["Review a dream"] : []), ...(primary ? ["Memory for this session"] : []), "Connect a repository", "View memory", "Manage connections", "Close"];
    const selected = await ctx.ui.select(summary, actions);
    if (!selected || selected === "Close") return;
    if (selected === "Begin a dream") {
      if (await runDream(runtime, [], ctx)) return;
      continue;
    }
    if (selected === "Review a dream") {
      if (candidates.length === 1) await review(runtime, candidates[0]?.id, ctx);
      else {
        const labels = candidates.map((dream) => `☾ ${dreamName(dream)}`);
        const chosen = await ctx.ui.select("Dreams ready to review", [...labels, "Back"]);
        if (chosen && chosen !== "Back") await review(runtime, candidates[labels.indexOf(chosen)]?.id, ctx);
      }
      continue;
    }
    if (selected === "Connect a repository") { await connect(runtime, [], ctx); continue; }
    if (selected === "View memory") { await browseAvailableMemory(runtime, repository, ctx); continue; }
    if (selected === "Memory for this session") { await configureSessionMemory(runtime, repository, ctx); continue; }
    if (selected === "Manage connections") { await showConnections(runtime, ctx); continue; }
  }
}

async function runDream(runtime: Runtime, words: string[], ctx: ExtensionCommandContext): Promise<boolean> {
  const flags = parseFlags(words);
  const repository = await currentRepositoryStore(runtime, ctx);
  if (!repository && !flags.target) { notify(ctx, NO_REPOSITORY_MESSAGE, "error"); return false; }
  const targetSelection = await chooseTarget(runtime, repository, flags, ctx);
  if (!targetSelection) return false;
  const { target, workspace } = targetSelection;
  const defaultSources = workspace ? await Promise.all(workspace.repositories.map(async (item) => {
    const member = await runtime.registry.store(item.storeId);
    return (await runtime.registry.active("repository", member.scopeId) ?? member).id;
  })) : [];
  const sourceStoreIds = [...new Set([...defaultSources, ...(flags.source?.split(",").filter(Boolean) ?? [])])].filter((id) => id !== target.id);
  if (ctx.hasUI && flags.yes !== "true" && !flags.source) {
    while (true) {
      const choice = await ctx.ui.select("Additional memory", [NO_ADDITIONAL_MEMORY, USE_REPOSITORY_MEMORY]);
      if (!choice) return false;
      if (choice === NO_ADDITIONAL_MEMORY) break;
      const registry = await runtime.registry.read();
      const options = repositoryMemoryOptions(registry, target.id, sourceStoreIds);
      if (!options.length) {
        notify(ctx, "No other repository memory is available yet. Open Pi in another repository first, or connect repositories with /dream connect.", "warning");
        break;
      }
      const selected = await ctx.ui.select("Memory to include for this dream", [...options.map((option) => option.label), "Back"]);
      if (!selected || selected === "Back") continue;
      const option = options.find((candidate) => candidate.label === selected);
      if (option) sourceStoreIds.push(option.store.id);
      break;
    }
  }
  const sourceStores = await Promise.all(sourceStoreIds.map((id) => runtime.registry.store(id)));
  const roots = [ctx.cwd, ...(await Promise.all(sourceStores.map((store) => runtime.stores.repositoryRootsForStore(store.id)))).flat()];
  const lastPromotedAt = await runtime.dreams.lastPromotedAt(target);
  const completedSessions = await runtime.sessions.eligible(roots, ctx.sessionManager.getSessionId());
  const eligible = completedSessions.filter((session) => !lastPromotedAt || session.modified > lastPromotedAt);
  let selectors = flags.sessions?.split(",").filter(Boolean);
  if (ctx.hasUI && flags.yes !== "true" && !selectors && eligible.length) {
    while (!selectors) {
      const selection = await ctx.ui.select("Sessions to remember", [`Use all ${eligible.length} eligible sessions`, "Choose sessions"]);
      if (!selection) return false;
      if (selection.startsWith("Use all ")) break;
      if (selection === "Choose sessions") {
        const chosen = await chooseDreamSessions(ctx, eligible);
        if (!chosen) continue;
        selectors = chosen.map((session) => session.id);
      }
    }
  }
  const sessions = runtime.sessions.select(eligible, selectors);
  if (!sessions.length) {
    const message = completedSessions.length
      ? "No new completed sessions were found since your last remembered dream. Finish another session, then run /dream again."
      : "No completed Pi sessions were found yet. Finish a session, then run /dream again.";
    notify(ctx, message, "warning");
    return false;
  }
  const model = flags.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);
  const preview = `Memory       ${target.name}\nSessions     ${sessions.length} completed session${sessions.length === 1 ? "" : "s"}\nAdditional memories  ${sourceStores.length ? sourceStores.map((store) => store.name).join(", ") : "None"}\nModel        ${model ?? "Pi default model"}\n\nA separate memory will take shape for you to review. Your current memory stays untouched.`;
  const confirmed = flags.yes === "true" || (ctx.hasUI && await ctx.ui.confirm("Let the memory settle?", preview));
  if (!confirmed) return false;
  const manifest = await runtime.dreams.start({ targetStoreId: target.id, sessionIds: sessions.map((session) => session.id), sourceStoreIds,
    ...(flags.instructions ? { instructions: flags.instructions } : {}), ...(model ? { model } : {}),
  });
  const evidence = await runtime.sessions.prepare(sessions, runtime.dreams.runPath(manifest.id));
  await runtime.dreams.setSessionEvidence(manifest.id, evidence);
  notify(ctx, `A dream is taking shape from ${sessions.length} completed session${sessions.length === 1 ? "" : "s"}. Your current memory stays untouched, and you can keep using Pi while it runs.`);
  void runtime.dreams.launchPiWorker(manifest.id).then(async () => {
    const complete = await runtime.dreams.status(manifest.id);
    if (!ctx.hasUI) return;
    if (complete.state === "succeeded") {
      notifySuccess(ctx, `☾ The dream has settled: ${dreamName(complete)}. Run /dream to see what it remembered.`);
    } else {
      ctx.ui.notify(`The dream did not complete: ${complete.state}`, "error");
    }
  });
  return true;
}

async function chooseTarget(runtime: Runtime, repository: StoreRecord | undefined, flags: Record<string, string>, ctx: ExtensionCommandContext): Promise<{ target: StoreRecord; workspace?: WorkspaceManifest } | undefined> {
  if (flags.target) return { target: await runtime.registry.store(flags.target) };
  if (!repository) return undefined;
  const memberships = await runtime.workspaces.memberships(repository);
  const requestedWorkspace = flags.workspace ? resolveWorkspaceMembership(memberships, flags.workspace) : undefined;
  if (flags.workspace && !requestedWorkspace) throw new DreamError(`No connected shared memory matches “${flags.workspace}”. Check /dream connections and try again.`, "UNKNOWN_WORKSPACE");
  if (requestedWorkspace) return { target: await runtime.workspaces.activeStore(requestedWorkspace.manifest), workspace: requestedWorkspace.manifest };
  if (!memberships.length || !ctx.hasUI) return { target: repository };
  const options = workspaceScopeOptions(memberships);
  const choices = ["Current repository", ...options.map((item) => item.label)];
  const selected = await ctx.ui.select("Dream scope", choices);
  if (!selected) return undefined;
  const membership = options.find((item) => item.label === selected)?.membership;
  return membership ? { target: await runtime.workspaces.activeStore(membership.manifest), workspace: membership.manifest } : { target: repository };
}

async function review(runtime: Runtime, id: string | undefined, ctx: ExtensionCommandContext): Promise<void> {
  const repository = id ? undefined : await currentRepositoryStore(runtime, ctx);
  const available = repository ? await scopedDreams(runtime, repository) : [];
  const candidate = id ? await runtime.dreams.status(id) : available.find((dream) => dream.state === "succeeded");
  if (!candidate) return notify(ctx, "No dream is ready to review yet.");
  const target = await runtime.registry.store(candidate.targetStoreId);
  const changes = await runtime.dreams.changes(candidate.id);
  const report = await runtime.dreams.report(candidate.id);
  const summary = reviewSummary(dreamName(candidate), target.name, changes, report);
  if (!ctx.hasUI) return notify(ctx, `${summary}\n\nUse /dream inspect ${candidate.id} <path> to read a memory, or /dream diff ${candidate.id} for technical details.`);
  while (true) {
    const action = await ctx.ui.select(summary, ["Review memory", "Remember this", "Keep for later", "Discard", "Technical details"]);
    if (!action || action === "Keep for later") return;
    if (action === "Review memory") await reviewMemories(runtime, candidate.id, changes, ctx);
    if (action === "Technical details") await reviewTechnicalDetails(runtime, candidate, report, ctx);
    if (action === "Remember this" && await ctx.ui.confirm("Remember this?", "This reviewed memory will be used automatically when you start your next Pi session. This session keeps the memory it started with, so its context does not change partway through.")) {
      await runtime.dreams.promote(candidate.id);
      const next = await ctx.ui.select(rememberedMessage(dreamName(candidate)), ["View remembered memory", "Done"]);
      if (next === "View remembered memory") await browseMemory(runtime, await runtime.registry.store(candidate.candidateStoreId), ctx);
      return;
    }
    if (action === "Discard" && await ctx.ui.confirm("Discard this dream?", "Your current memory will remain unchanged.")) {
      await runtime.dreams.discard(candidate.id);
      return notify(ctx, `${dreamName(candidate)} was set aside. Your memory is unchanged.`);
    }
  }
}

function rememberedMessage(name: string): string {
  return `${name} is now part of your memory.\n\nIt will be used automatically when you start your next Pi session. This session keeps the memory it started with, so Pi's context does not change partway through. You can view the remembered memory now.`;
}

async function reviewMemories(runtime: Runtime, id: string, changes: Awaited<ReturnType<Runtime["dreams"]["changes"]>>, ctx: ExtensionCommandContext): Promise<void> {
  if (!changes.length) { await ctx.ui.select("This dream contains no memory changes.", ["Back"]); return; }
  while (true) {
    const labels = changes.map(changeLabel);
    const selected = await ctx.ui.select("What the dream kept", [...labels, "Back"]);
    if (!selected || selected === "Back") return;
    const change = changes[labels.indexOf(selected)];
    if (!change) continue;
    const content = change.kind === "deleted" ? "This memory will be removed." : await runtime.dreams.inspect(id, change.path);
    await ctx.ui.select(`${changeLabel(change)}\n\n${content}`, ["Back"]);
  }
}

async function reviewTechnicalDetails(runtime: Runtime, candidate: Awaited<ReturnType<Runtime["dreams"]["status"]>>, report: Awaited<ReturnType<Runtime["dreams"]["report"]>>, ctx: ExtensionCommandContext): Promise<void> {
  while (true) {
    const selected = await ctx.ui.select("Technical details", ["Job and Store IDs", "Raw Git diff", "Verification report", "Provenance", "Back"]);
    if (!selected || selected === "Back") return;
    if (selected === "Job and Store IDs") await ctx.ui.select(jobDetails(candidate), ["Back"]);
    if (selected === "Raw Git diff") await ctx.ui.select((await runtime.dreams.diff(candidate.id)) || "No content changes.", ["Back"]);
    if (selected === "Verification report") await ctx.ui.select(JSON.stringify(report, null, 2), ["Back"]);
    if (selected === "Provenance") await ctx.ui.select((await runtime.dreams.provenance(candidate.id)) || "No provenance records.", ["Back"]);
  }
}

async function connect(runtime: Runtime, words: string[], ctx: ExtensionCommandContext): Promise<void> {
  const flags = parseFlags(words);
  const requested = words.find((word) => !word.startsWith("--") && word !== flags.name);
  const currentRoot = await runtime.git.run(["-C", ctx.cwd, "rev-parse", "--show-toplevel"]).then((value) => value.stdout, () => undefined);
  if (!currentRoot) return notify(ctx, "Pi Dream can connect memories only from inside a Git repository. Start Pi from a repository folder, then try again.", "error");
  const otherRoot = await chooseRepository(runtime, currentRoot, requested, ctx);
  if (!otherRoot) {
    if (requested) notify(ctx, `No repository named “${requested}” was found. Use /dream connect with a repository name or path.`);
    return;
  }
  let workspaceName = flags.name;
  const suggestedName = runtime.workspaces.preview(currentRoot, otherRoot).workspaceName;
  if (!workspaceName && ctx.hasUI && flags.yes !== "true") {
    const choice = await ctx.ui.select("Shared memory name", [suggestedName, "Choose another name"]);
    if (!choice) return;
    workspaceName = choice === "Choose another name" ? await ctx.ui.input("Shared memory name", suggestedName) : suggestedName;
    if (!workspaceName) return;
  }
  const preview = runtime.workspaces.preview(currentRoot, otherRoot, workspaceName);
  const confirmed = flags.yes === "true" || (ctx.hasUI && await ctx.ui.confirm("Share memory between repositories?", preview.text));
  if (!confirmed) return;
  const makePrimary = flags.primary !== "false" && (flags.yes === "true" || !ctx.hasUI || await ctx.ui.confirm("Use as Primary shared memory?", `Attach ${preview.workspaceName} read-only by default in future ${preview.currentName} and ${preview.otherName} sessions?`));
  const workspace = await runtime.workspaces.connect({ currentRoot, otherRoot, workspaceName: preview.workspaceName, makePrimary });
  notify(ctx, `Connected ${preview.currentName} and ${preview.otherName} through shared memory “${workspace.name}”. Start a new Pi session to attach it.`);
  if (ctx.hasUI && flags.yes !== "true") {
    const next = await ctx.ui.select("Connection created", ["Later", "Dream with this shared memory now"]);
    if (next === "Dream with this shared memory now") await runDream(runtime, ["--workspace", workspace.id], ctx);
  }
}

async function chooseRepository(runtime: Runtime, currentRoot: string, requested: string | undefined, ctx: ExtensionCommandContext): Promise<string | undefined> {
  let query = requested;
  let candidates = await runtime.repositories.discover(currentRoot, query, ctx.cwd);
  if (!query && ctx.hasUI) {
    const selected = await chooseRepositoryCandidate(candidates, ctx);
    if (selected.kind === "back") return undefined;
    if (selected.kind === "repository") return selected.candidate.root;
    query = await ctx.ui.input("Connect repository", "Repository name or path");
    if (!query) return undefined;
    candidates = await runtime.repositories.discover(currentRoot, query, ctx.cwd);
  }
  if (candidates.length === 1) return candidates[0]!.root;
  if (!candidates.length) return undefined;
  if (!ctx.hasUI) throw new Error(`Repository '${query ?? ""}' is ambiguous; pass an explicit path.`);
  const selected = await chooseRepositoryCandidate(candidates, ctx, false);
  return selected.kind === "repository" ? selected.candidate.root : undefined;
}

async function disconnect(runtime: Runtime, words: string[], ctx: ExtensionCommandContext): Promise<void> {
  const flags = parseFlags(words);
  const repository = await currentRepositoryStore(runtime, ctx);
  if (!repository) return notify(ctx, "No repository Store is attached.");
  const memberships = await runtime.workspaces.memberships(repository);
  if (!memberships.length) return notify(ctx, "This repository has no shared memory connections.");
  const requested = words.find((word) => !word.startsWith("--") && word !== flags.yes);
  const selectedName = !requested && ctx.hasUI ? await ctx.ui.select("Disconnect shared memory", memberships.map((item) => item.manifest.name)) : undefined;
  const membership = memberships.find((item) => item.manifest.id === requested || item.manifest.name === requested || item.manifest.name === selectedName);
  if (!membership) return;
  const confirmed = flags.yes === "true" || (ctx.hasUI && await ctx.ui.confirm("Disconnect repository?", `Remove ${repository.name} from ${membership.manifest.name}? No Stores or historical dreams will be deleted.`));
  if (!confirmed) return;
  await runtime.workspaces.disconnect(repository, membership.manifest.id);
  notify(ctx, `Disconnected ${repository.name} from ${membership.manifest.name}. No Stores or dreams were deleted.`);
}

async function showConnections(runtime: Runtime, ctx: ExtensionCommandContext): Promise<void> {
  const repository = await currentRepositoryStore(runtime, ctx);
  if (!repository) return notify(ctx, "No repository Store is attached.");
  const memberships = await runtime.workspaces.memberships(repository);
  if (!ctx.hasUI) return notify(ctx, memberships.length ? memberships.map((item) => `${item.primary ? "Primary shared memory" : "Shared memory"}: ${item.manifest.name} · ${item.manifest.repositories.length} repositories`).join("\n") : `${repository.name} remembers on its own. No shared memory is connected yet.`);
  const action = await chooseConnectionAction(runtime, repository, ctx);
  if (action.kind === "connect") return connect(runtime, [], ctx);
  if (action.kind === "disconnect") return disconnect(runtime, [action.workspaceId], ctx);
}

async function listDreams(runtime: Runtime, ctx: ExtensionCommandContext, technical = false, all = false): Promise<void> {
  const repository = all ? undefined : await currentRepositoryStore(runtime, ctx);
  const dreams = all ? await runtime.dreams.list() : repository ? await scopedDreams(runtime, repository) : [];
  const emptyMessage = all ? "No dreams yet." : repository ? "No dreams for this repository or its shared memories yet." : `${NO_REPOSITORY_MESSAGE} Use /dream list --all to see dreams from every repository.`;
  notify(ctx, dreams.length ? dreams.map((dream) => technical
    ? `${dream.id}  ${dream.state}  ${dream.sessionIds.length} sessions  ${dream.model ?? "Pi default"}`
    : `☾ ${dreamName(dream)}\n  ${friendlyDreamState(dream.state)} · ${dream.sessionIds.length} session${dream.sessionIds.length === 1 ? "" : "s"}`).join("\n\n") : emptyMessage);
}

async function scopedDreams(
  runtime: Runtime,
  repository: StoreRecord,
  memberships?: Awaited<ReturnType<Runtime["workspaces"]["memberships"]>>,
): Promise<DreamManifest[]> {
  const [dreams, registry, connected] = await Promise.all([
    runtime.dreams.list(),
    runtime.registry.read(),
    memberships ? Promise.resolve(memberships) : runtime.workspaces.memberships(repository),
  ]);
  return dreamsForRepository(dreams, registry, repository, connected);
}

function friendlyDreamState(state: Awaited<ReturnType<Runtime["dreams"]["status"]>>["state"]): string {
  if (state === "succeeded") return "Ready to review";
  if (state === "promoted") return "Part of your memory";
  if (state === "discarded") return "Set aside";
  if (state === "promoting") return "Promotion needs completion";
  if (state === "running" || state === "verifying" || state === "queued" || state === "created") return "Dreaming";
  if (state === "cancel_requested" || state === "cancelled") return "Cancelled";
  return "Did not complete";
}

async function workspaceCommand(runtime: Runtime, words: string[], ctx: ExtensionCommandContext): Promise<void> {
  const [action = "list", id, ...rest] = words;
  if (action === "list") return notify(ctx, (await runtime.workspaces.list()).map((workspace) => `${workspace.id}  ${workspace.name}  ${workspace.repositories.length} repositories`).join("\n") || "No Workspaces.");
  if (action === "show" && id) return notify(ctx, JSON.stringify(await runtime.workspaces.load(id), null, 2));
  if (action === "create" && id) { const workspace = await runtime.workspaces.create([id, ...rest].join(" ")); return notify(ctx, `Created Workspace “${workspace.name}” (${workspace.id}).`); }
  if (action === "add-repo" && id && rest[0]) { const workspace = await runtime.workspaces.addRepository(id, resolve(ctx.cwd, rest[0])); return notify(ctx, `Added repository to Workspace “${workspace.name}”.`); }
  if (action === "validate" && id) { await runtime.workspaces.save(await runtime.workspaces.load(id)); return notify(ctx, `Workspace ${id} is valid.`); }
  if (action === "suggest") return notify(ctx, "Suggestions are read-only. Use /dream connect <path> to preview an explicit relationship; Pi Dream never connects repositories automatically.");
  notify(ctx, "Usage: /dream workspace [list|show <id>|create <name>|add-repo <id> <path>|validate <id>|suggest]");
}
