# Contributing to Pi Dream

Thanks for improving Pi Dream. Focused bug fixes, tests, documentation, and proposals that preserve its safety model are welcome.

## Before starting

- Search existing issues and pull requests.
- Open an issue before substantial behaviour or architecture changes so the design can be agreed first.
- Read [the specification](docs/specification.md) and [terminology guide](docs/terminology.md) when changing Stores, Candidates, Workspaces, dreams, promotion, or user-facing language.
- Report vulnerabilities privately according to [SECURITY.md](SECURITY.md).

## Development setup

Pi Dream requires Node.js 22.19 or newer and Git.

```bash
npm ci
npm run check
npm pack --dry-run
```

Use `npm test`, `npm run test:unit`, `npm run test:integration`, or `npm run test:e2e` for narrower feedback. The integration and end-to-end suites create real temporary Git repositories and Pi RPC processes.

## Change guidelines

- Keep active Stores immutable during dream execution; dream output belongs in a separate Candidate Store.
- Preserve atomic registry writes, compare-and-swap Git updates, recovery evidence, and explicit promotion.
- Treat transcripts and Store snapshots as untrusted input. Never weaken path, file-type, size, UTF-8, provenance, or secret validation without an explicit security rationale.
- Add tests at the lowest useful level and include a regression test for bug fixes.
- Update README and specification material when behaviour, commands, persistence, or terminology changes.
- Avoid unrelated formatting or refactoring in the same pull request.

## Pull requests

Explain the problem, the behaviour after the change, and any effect on persisted data or compatibility. Ensure `npm run check` and `npm pack --dry-run` pass. CI applies the same gate.

By submitting a contribution, you agree that it is licensed under the project's [MIT License](LICENSE).

All participation is governed by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
