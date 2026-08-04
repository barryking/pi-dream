import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { RepositoryCandidate } from "../../src/services/repository-discovery-service.ts";
import { chooseRepositoryCandidate, filterRepositoryCandidates, repositoryCandidateLabel } from "../../src/extension/repository-picker.ts";

function repositories(count: number): RepositoryCandidate[] {
  return Array.from({ length: count }, (_, index) => ({
    name: `repository-${String(index).padStart(2, "0")}`,
    root: `/code/repository-${String(index).padStart(2, "0")}`,
    identity: `https://github.com/example/repository-${String(index).padStart(2, "0")}`,
  }));
}

test("repository search matches names, paths, and remote identities", () => {
  const candidates = repositories(50);
  assert.deepEqual(filterRepositoryCandidates(candidates, "repository-42"), [candidates[42]]);
  assert.equal(filterRepositoryCandidates(candidates, "/code/repository-1").length, 10);
  assert.equal(filterRepositoryCandidates(candidates, "github.com/example/repository-07").length, 1);
});

test("large repository lists are paged before selection", async () => {
  const candidates = repositories(25);
  const answers = ["Next page →", repositoryCandidateLabel(candidates[12]!)];
  const pages: string[][] = [];
  const ctx = {
    ui: {
      select: async (_title: string, options: string[]) => { pages.push(options); return answers.shift(); },
      input: async () => undefined,
    },
  } as unknown as ExtensionCommandContext;

  const selected = await chooseRepositoryCandidate(candidates, ctx);
  assert.equal(selected.kind === "repository" ? selected.candidate.root : undefined, candidates[12]?.root);
  assert.equal(pages[0]?.filter((option) => option.startsWith("repository-")).length, 10);
  assert.equal(pages[1]?.filter((option) => option.startsWith("repository-")).length, 10);
});
