# Pi Dream terminology

This guide keeps the implementation language precise without exposing unnecessary machinery in the everyday experience.

## Friendly language

Use these terms in the guided extension UX and usage documentation:

| Internal term | User-facing language |
| --- | --- |
| Workspace | shared memory |
| Primary Workspace | Primary shared memory |
| Repository Store | repository memory |
| Workspace Store | shared memory |
| Candidate Store | dream awaiting review |
| Promotion | Remember this |
| Source Store | additional memory |

Use **Store**, **Workspace**, **Candidate**, IDs, commits, refs, and provenance records only in advanced commands, technical details, recovery output, or contributor documentation.

## Domain language

- **Store:** A logical, attachable collection of focused memory documents with its own identity, scope, lineage, and current version.
- **Store lineage:** The ancestry shared by an input Store and the separate Stores derived from it.
- **Memory document:** A focused Markdown document containing durable knowledge within a Store.
- **Store version:** An immutable point-in-time representation of a complete Store.
- **Attachment:** A Store made available to one Pi session with a fixed access mode.
- **Connection:** An explicit relationship allowing a Repository Store to provide read-only evidence to a Workspace dream.
- **Workspace:** The internal model for a named shared memory connecting repositories. A repository may belong to several Workspaces but has at most one Primary Workspace.
- **Dream:** An asynchronous job that reads one Target Store, selected sessions, and optional Source Stores to produce a separate Candidate Store.
- **Candidate Store:** The isolated output of a dream. It never becomes active without explicit review and promotion.
- **Promotion:** The atomic selection of a Candidate Store for future sessions. In the guided UX, this action is **Remember this**.
- **Provenance:** Structured evidence connecting a memory claim to specific Store versions, paths, sessions, and entries.

Git repositories, refs, commits, and worktrees are implementation details beneath the Store model. Do not describe a dream as merging, overwriting, or directly cleaning the active memory.
