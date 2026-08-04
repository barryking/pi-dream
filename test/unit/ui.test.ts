import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { notifySuccess } from "../../src/extension/ui.ts";

test("success notifications use the active TUI theme without colouring RPC output", () => {
  const notifications: Array<{ message: string; type: string | undefined }> = [];
  const context = (mode: "tui" | "rpc") => ({
    mode,
    ui: {
      theme: { fg: (colour: string, message: string) => `<${colour}>${message}</${colour}>` },
      notify: (message: string, type?: string) => notifications.push({ message, type }),
    },
  }) as unknown as ExtensionCommandContext;

  notifySuccess(context("tui"), "The dream has settled.");
  notifySuccess(context("rpc"), "The dream has settled.");

  assert.deepEqual(notifications, [
    { message: "<success>The dream has settled.</success>", type: "info" },
    { message: "The dream has settled.", type: "info" },
  ]);
});
