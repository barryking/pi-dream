import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

test("the Pi package uses a conventional root entry point", async () => {
  const manifest = JSON.parse(await readFile(resolve(process.cwd(), "package.json"), "utf8")) as {
    files: string[];
    exports: Record<string, string>;
    pi: { extensions: string[] };
  };

  assert.deepEqual(manifest.pi.extensions, ["./index.ts"]);
  assert.ok(manifest.files.includes("index.ts"));
  assert.ok(manifest.files.includes("interop.ts"));
  assert.deepEqual(manifest.exports, { ".": "./index.ts", "./interop": "./interop.ts" });
});
