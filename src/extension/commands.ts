import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Runtime } from "./runtime.js";
import { registerMemoryCommand } from "./memory-command.js";
import { registerDreamCommand } from "./dream-command.js";

export function registerCommands(pi: ExtensionAPI, runtime: Runtime): void {
  registerMemoryCommand(pi, runtime);
  registerDreamCommand(pi, runtime);
}
