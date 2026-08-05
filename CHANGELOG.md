# Changelog

Notable user-facing changes are recorded here. Pi Dream follows [Semantic Versioning](https://semver.org/) and keeps an `Unreleased` section so release contents are reviewable before publication.

## Unreleased

Nothing yet.

## 0.1.2 - 2026-08-05

### Added

- Security, contribution, conduct, issue, and pull-request guidance.

### Changed

- Type-checking now covers the public package entrypoint and all tests.
- Interrupted promotions retain the identity of the Store they replaced for accurate recovery auditing.

### Fixed

- Shared-memory dreams use the currently active Workspace Store after promotion.
- Stale locks left by terminated processes no longer block future operations indefinitely.
- Test-suite cancellation terminates the remaining suite processes.

## 0.1.1 - 2026-08-04

### Changed

- Added the conventional root entry point used when Pi loads the published package.

## 0.1.0 - 2026-08-04

### Added

- Initial public release of durable Git-backed Stores, reviewable dreams, and shared memory across repositories.

Release entries should move these notes under a version and ISO date, preserving the `Unreleased` heading for future work.
