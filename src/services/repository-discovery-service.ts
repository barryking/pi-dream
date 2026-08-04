import { readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { GitStoreBackend } from "../git/backend.js";
import { RegistryService } from "./registry-service.js";
import { identifyRepository, repositoryNameFromIdentity } from "./repository-identity.js";

export interface RepositoryCandidate {
  name: string;
  root: string;
  identity: string;
}

export class RepositoryDiscoveryService {
  constructor(private readonly registry: RegistryService, private readonly git: GitStoreBackend) {}

  async discover(currentRoot: string, query?: string, cwd = currentRoot): Promise<RepositoryCandidate[]> {
    const roots = new Set<string>();
    const registry = await this.registry.read();
    for (const identity of Object.keys(registry.repositoryAliases)) {
      if (identity.startsWith("path:")) roots.add(identity.slice(5));
    }
    for (const entry of await readdir(dirname(currentRoot), { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory() || entry.isSymbolicLink()) roots.add(resolve(dirname(currentRoot), entry.name));
    }
    if (query && looksLikePath(query)) roots.add(resolve(cwd, query));

    const current = await canonicalPath(currentRoot);
    const candidates = (await Promise.all([...roots].map((root) => this.candidate(root)))).filter((item): item is RepositoryCandidate => Boolean(item));
    const unique = new Map(candidates.filter((candidate) => candidate.root !== current).map((candidate) => [candidate.root, candidate]));
    const values = [...unique.values()];
    if (!query) return values.sort(compareCandidates);
    const normalised = normaliseName(query);
    const explicitRoot = looksLikePath(query) ? await canonicalPath(resolve(cwd, query)).catch(() => undefined) : undefined;
    return values.filter((candidate) => {
      if (looksLikePath(query)) return candidate.root === explicitRoot;
      return normaliseName(candidate.name) === normalised || remoteName(candidate.identity) === normalised;
    }).sort(compareCandidates);
  }

  private async candidate(path: string): Promise<RepositoryCandidate | undefined> {
    const repository = await identifyRepository(path, this.git);
    if (!repository) return undefined;
    const requested = await canonicalPath(path).catch(() => undefined);
    if (!requested || requested !== repository.root) return undefined;
    return repository;
  }
}

function looksLikePath(value: string): boolean { return isAbsolute(value) || value.startsWith(".") || value.includes(sep); }
function normaliseName(value: string): string { return value.trim().toLowerCase().replace(/\.git$/, ""); }
function remoteName(identity: string): string {
  return normaliseName(repositoryNameFromIdentity(identity) ?? "");
}
function canonicalPath(path: string): Promise<string> { return realpath(path); }
function compareCandidates(left: RepositoryCandidate, right: RepositoryCandidate): number { return left.name.localeCompare(right.name) || left.root.localeCompare(right.root); }
