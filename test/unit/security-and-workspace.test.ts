import assert from "node:assert/strict";
import test from "node:test";
import { assertSafeRelativePath } from "../../src/security/paths.ts";
import { findSecret } from "../../src/security/secrets.ts";
import { normaliseRemote } from "../../src/services/repository-identity.ts";
import { validateWorkspace } from "../../src/services/workspace-service.ts";

test("repository remotes normalise across SSH and HTTPS", () => {
  assert.equal(normaliseRemote("git@GitHub.com:Acme/Payments.git"), "github.com/acme/payments");
  assert.equal(normaliseRemote("https://github.com/acme/payments.git"), "github.com/acme/payments");
});

test("unsafe Store paths and secrets are rejected", () => {
  assert.throws(() => assertSafeRelativePath("../escape.md"));
  assert.throws(() => assertSafeRelativePath("/absolute.md"));
  assert.ok(findSecret("api_key=abcdefghijklmnopqrstuvwxyz"));
  assert.equal(findSecret("a durable decision"), undefined);
});

test("Workspace connections cannot form a cycle", () => {
  assert.throws(() => validateWorkspace({ schemaVersion: 1, id: "payments", name: "Payments", targetStore: "workspace", repositories: [{ repositoryIdentity: "a", storeId: "repo-a" }], connections: [{ from: "repo-a", to: "workspace" }, { from: "workspace", to: "repo-a" }] }, new Set(["repo-a", "workspace"])));
});
