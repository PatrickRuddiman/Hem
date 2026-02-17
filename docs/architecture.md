# src Documentation — Architecture Overview

## System Overview

Hemline is a CLI tool that automatically generates structured Markdown documentation for source code projects. It leverages LLM-powered agents (via the OpenCode SDK) to analyze, group, and document codebases with minimal manual effort. The pipeline scans a target directory, intelligently groups related files, generates per-group documentation pages in parallel, deduplicates redundant content across pages, and produces a final cross-referenced documentation site — all driven from a single command.

The system is built with TypeScript 5.x (compiled to ESM, targeting Node.js 20+), uses Ink v6 for real-time terminal UI, and bundles OpenCode as its AI backbone so users need no external installation.

## Key Components/Modules

### Feature Verticals

#### CLI Entry Point & Pipeline Orchestration

The backbone of hemline's command-line interface. `index.ts` defines the CLI commands via Commander, `orchestrator.ts` manages the OpenCode server lifecycle and coordinates parallel documentation sessions, and `server-utils.ts` provides low-level server management utilities. Together they drive the end-to-end pipeline: parse arguments → start server → run phases → shut down.

→ [CLI Entry Point & Pipeline Orchestration](./features/cli-entry-and-pipeline.md)

#### Authentication & User Preferences

Handles all LLM provider credential management — first-run onboarding, OAuth flows, API key storage, dynamic free-model discovery from the OpenCode Zen catalog, and the `--model` flag. User preferences are persisted in `~/.config/hemline/preferences.json`. The interactive auth prompts are rendered through Ink components defined in `progress.tsx`.

→ [Authentication & User Preferences](./features/authentication-and-preferences.md)

#### File Discovery & Grouping

Responsible for the first two pipeline phases: scanning the source directory for documentable files (via `fast-glob`) and clustering them into semantically coherent groups. `discovery.ts` handles file enumeration and filtering, `grouping.ts` applies heuristics and structural rules, and `agents/grouping-agent.ts` augments grouping decisions with LLM reasoning. Shared data shapes live in `types.ts`.

→ [File Discovery & Grouping](./features/file-discovery-and-grouping.md)

#### Documentation Generation

The core production pipeline. `planner.ts` produces a documentation plan from the file groups, `session.ts` constructs per-group prompts and manages individual OpenCode sessions, `templates.ts` supplies the Markdown page templates, and `agents/documentation-agent.ts` drives the LLM to produce the actual content. Sessions run in parallel under concurrency limits controlled by `p-limit`.

→ [Documentation Generation](./features/documentation-generation.md)

#### Deduplication & Cross-Reference Indexing

Detects redundant explanations across generated pages and consolidates them. `dedup.ts` builds a local vector index (via Vectra) of documentation sections, `agents/deduplication-agent.ts` identifies overlapping content through embedding similarity, `agents/architecture-agent.ts` synthesizes the top-level architecture overview, and `output.ts` emits the final table of contents, index, and cross-reference links.

→ [Deduplication & Cross-Reference Indexing](./features/deduplication-and-indexing.md)

### Horizontal Layers

#### Terminal UI & Progress Display

Provides all visual feedback for the pipeline. Built on Ink v6 with React components, it renders a real-time multi-line dashboard showing phase progress, session status, spinner animations (via `ink-spinner`), and interactive prompts (auth flows, confirmations). Components are defined in `progress.tsx` with supporting type definitions in `types.ts`.

→ [Terminal UI & Progress Display](./layers/terminal-ui.md)

#### Shared Types & Utilities

The foundational contract for the entire pipeline. `types.ts` defines the core data structures (file metadata, group descriptors, plan entries, session state) shared across all modules. `server-utils.ts` provides OpenCode server lifecycle helpers, and `session.ts` exports reusable prompt-construction and session-management utilities consumed by both the orchestrator and the documentation agents.

→ [Shared Types & Utilities](./layers/shared-types-and-utilities.md)

## Component Interactions

### Pipeline Data Flow

The system follows a linear pipeline with parallel execution in the generation phase:

```
CLI (index.ts)
 │
 ▼
Auth Check (auth.ts) ──── preferences.json
 │
 ▼
Server Start (orchestrator.ts + server-utils.ts)
 │
 ▼
File Discovery (discovery.ts) ──► file list
 │
 ▼
File Grouping (grouping.ts + grouping-agent.ts) ──► file groups
 │
 ▼
Plan Generation (planner.ts) ──► documentation plan
 │
 ▼
Parallel Doc Sessions (session.ts + documentation-agent.ts + templates.ts)
 │                                                    │
 │  ┌─────────────────────────────────────────────────┘
 ▼  ▼
Deduplication (dedup.ts + deduplication-agent.ts) ──► Vectra index
 │
 ▼
Output & Cross-Referencing (output.ts + architecture-agent.ts)
 │
 ▼
Server Shutdown (orchestrator.ts)
```

### Dependency Relationships

- **Orchestrator → Server Utils**: The orchestrator delegates OpenCode server start/stop to `server-utils.ts` and uses it to verify server health before dispatching sessions.
- **Orchestrator → Session**: Each file group produces a session managed by `session.ts`, which constructs prompts from `templates.ts` and invokes the documentation agent.
- **Discovery → Grouping**: Raw file lists flow from discovery into the grouping module; the grouping agent enriches decisions with LLM calls through the running OpenCode server.
- **Session → Dedup**: Completed documentation pages are fed into the Vectra-backed deduplication index for similarity comparison.
- **Dedup → Output**: After deduplication, the output module assembles the final documentation site structure with a table of contents and inter-page links.
- **Progress (UI) ← All Phases**: Every pipeline phase emits status updates consumed by the Ink dashboard components in `progress.tsx`, providing real-time visual feedback throughout execution.
- **Types → All Modules**: `types.ts` is imported by every module, serving as the single source of truth for shared data structures and ensuring type safety across the pipeline.

### Communication Patterns

| Pattern | Where Used |
|---|---|
| Direct function calls | Discovery → Grouping, Planner → Session |
| OpenCode SDK sessions | Grouping agent, Documentation agent, Architecture agent, Deduplication agent |
| Event/callback updates | All phases → Progress UI (render cycle) |
| Vector similarity search | Dedup module ↔ Vectra index |
| File-system I/O | Output module writing final Markdown; auth reading/writing preferences |

## Links to Detailed Documentation

### Features

- [CLI Entry Point & Pipeline Orchestration](./features/cli-entry-and-pipeline.md)
- [Authentication & User Preferences](./features/authentication-and-preferences.md)
- [File Discovery & Grouping](./features/file-discovery-and-grouping.md)
- [Documentation Generation](./features/documentation-generation.md)
- [Deduplication & Cross-Reference Indexing](./features/deduplication-and-indexing.md)

### Layers

- [Terminal UI & Progress Display](./layers/terminal-ui.md)
- [Shared Types & Utilities](./layers/shared-types-and-utilities.md)