# Changelog

Notable user-facing changes are recorded here. Pi Dream follows [Semantic Versioning](https://semver.org/) and keeps an `Unreleased` section so release contents are reviewable before publication.

## Unreleased

Nothing yet.

## 0.3.0 - 2026-08-06

### Added

- A generic, side-effect-free `pi-dream/interop` reader for bounded search and exact-version reads of a repository's promoted memory and Primary shared memory.

## 0.2.1 - 2026-08-05

### Fixed

- Dream workers receive exact, copyable provenance references for session and Store evidence instead of having to infer hidden entry IDs.
- Transcript truncation no longer leaves omitted evidence eligible for provenance verification.
- Interrupted dreams now use a clear, user-facing message instead of exposing the internal `failed` state.

## 0.2.0 - 2026-08-05

### Added

- A browsable `/memory` home, plus a searchable, paged advanced memory inventory.
- An immediate **View remembered memory** action after a dream is remembered.
- A guided Recovery check that can safely resume an interrupted memory promotion.

### Changed

- Dream home distinguishes completed sessions from sessions that are new to remember.
- Remembered dreams now clearly explain that they take effect in the next Pi session, preserving the current session's context.
- Dream home uses **Close** rather than the ambiguous **Later** action.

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
