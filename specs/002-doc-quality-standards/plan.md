# Implementation Plan: Documentation Quality Standards & Agent Prompt System

**Branch**: `002-doc-quality-standards` | **Date**: 2026-02-17 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/002-doc-quality-standards/spec.md`

## Summary

Redesign hemline's agent prompt system to produce documentation that answers the questions code asks, rather than restating what code does. This involves: splitting the current single-phase generation into a two-phase pipeline (explore → document), introducing per-agent SDK permissions with read-only bash allowlists, creating two new agents (ExplorationAgent, MergeAgent), revising all existing agent prompts to enforce 8 documentation quality principles, replacing the page template with a WHAT/WHY/HOW hierarchy, and adding TSG generation and Mermaid diagram support.

## Technical Context

**Language/Version**: TypeScript 5.x, compiled to ESM, targeting Node.js 20+
**Primary Dependencies**: `@opencode-ai/sdk` (AI backbone), `opencode` (bundled runtime), `commander` (CLI), `ink` + `ink-spinner` + `react` (terminal UI), `vectra` (local vector store), `fast-glob` (file discovery), `p-limit` (concurrency control)
**Storage**: Local filesystem (documentation output) + Vectra folder-based vector index (ephemeral per run) + `~/.config/hemline/preferences.json` (user preferences)
**Testing**: Vitest (unit + integration)
**Target Platform**: Node.js 20+ (Linux, macOS, Windows via WSL)
**Project Type**: Single CLI application published to npm
**Performance Goals**: Two-phase pipeline should not more than 2x the wall-clock time of the current single-phase generation, since both phases use the same concurrency model
**Constraints**: Zero source file modifications; all writes confined to destination directory via `fs.writeFile`; per-agent permissions enforced at SDK level, not via prompt instructions; no verbatim source code in documentation output
**Scale/Scope**: Same as 001 — codebases of 10-500+ files; default concurrency of 5 parallel sessions

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

The project constitution (`.specify/memory/constitution.md`) is a blank template — no principles are defined. Proceeding with standard engineering best practices:

- **Simplicity**: New agents follow the same pattern as existing agents (constructor + `buildPrompt()` + `run()`). No new frameworks or abstractions.
- **Safety**: Per-agent permissions enforced at SDK level — bash allowlist prevents destructive commands, edit always denied.
- **Testability**: Static `buildPrompt()` methods remain pure functions. `SessionClient` mock pattern works for all agents.
- **Observability**: Progress dashboard updated to show exploration phase and merge phase as distinct pipeline steps.

**Post-Phase 1 re-check**: No violations introduced. The design adds two new agent classes following the established pattern and modifies four existing agents' prompts. No new dependencies, no new architectural layers.

## Project Structure

### Documentation (this feature)

```text
specs/002-doc-quality-standards/
├── plan.md              # This file
├── spec.md              # Feature specification (complete)
├── research.md          # Phase 0 output (complete)
├── data-model.md        # Phase 1 output
├── quickstart.md        # Phase 1 output
├── contracts/           # Phase 1 output
│   ├── exploration-agent-prompt.md
│   ├── documentation-agent-prompt.md
│   ├── architecture-agent-prompt.md
│   ├── merge-agent-prompt.md
│   ├── output-structure.md
│   └── page-template.md
├── checklists/
│   └── requirements.md  # Quality checklist (complete)
└── tasks.md             # Phase 2 output (/speckit.tasks command)
```

### Source Code (repository root)

```text
src/
├── index.ts             # CLI entry point (unchanged)
├── auth.ts              # Auth detection (unchanged)
├── discovery.ts         # File scanning (unchanged)
├── grouping.ts          # Heuristic file grouping (unchanged)
├── agents/
│   ├── grouping-agent.ts       # MODIFIED: per-agent permission config
│   ├── documentation-agent.ts  # MODIFIED: new prompt, tool-based exploration
│   ├── architecture-agent.ts   # MODIFIED: Mermaid diagrams, revised prompt
│   ├── deduplication-agent.ts  # MODIFIED: per-agent permission config
│   ├── exploration-agent.ts    # NEW: read-only code exploration
│   └── merge-agent.ts          # NEW: existing doc merging
├── planner.ts           # MODIFIED: TSG planning, new hierarchy
├── orchestrator.ts      # MODIFIED: two-phase pipeline, per-agent permissions
├── session.ts           # MODIFIED: agent selection in sendPrompt()
├── dedup.ts             # Unchanged
├── output.ts            # MODIFIED: TSG folder support, new output structure
├── progress.ts          # MODIFIED: exploration + merge phase display
├── templates.ts         # MODIFIED: WHAT/WHY/HOW template, no code blocks
└── types.ts             # MODIFIED: new types for exploration findings, merge

tests/
├── unit/
│   ├── agents/
│   │   ├── documentation-agent.test.ts  # MODIFIED
│   │   ├── architecture-agent.test.ts   # MODIFIED
│   │   ├── grouping-agent.test.ts       # MODIFIED
│   │   ├── deduplication-agent.test.ts  # MODIFIED
│   │   ├── exploration-agent.test.ts    # NEW
│   │   └── merge-agent.test.ts          # NEW
│   ├── templates.test.ts               # MODIFIED
│   ├── planner.test.ts                 # MODIFIED
│   └── output.test.ts                  # MODIFIED
└── integration/
    └── cli.test.ts                     # MODIFIED (pipeline changes)
```

**Structure Decision**: Same single project layout as 001. Two new agent files follow the established `src/agents/` directory pattern. No new directories except `contracts/` in the spec folder.

## Complexity Tracking

No constitution violations to justify. The design intentionally avoids:
- No new dependencies — uses existing `@opencode-ai/sdk` per-agent config
- No new architectural patterns — ExplorationAgent and MergeAgent follow the same constructor + `buildPrompt()` + `run()` pattern
- No class hierarchies — agents remain independent classes with no inheritance
- No configuration complexity — per-agent permissions are defined once in the orchestrator's `createOpencode()` config

## Architecture Overview

### Revised Pipeline Phases

```
Phase 1: Discovery
  fast-glob scans --source with --files pattern
  → filters binary files, excludes --destination
  → produces: FileInfo[]

Phase 2: Start Generation Server
  Starts OpenCode server via createOrchestrator()
  Configures per-agent permissions (6 agents, each with own permission profile)

Phase 3: Grouping (LLM-assisted with heuristic fallback)
  Primary: GroupingAgent sends file summaries + import graph to LLM session
  LLM returns strongly-typed JSON grouping
  Fallback: heuristic grouping by directory structure + naming conventions
  → produces: FileGroup[]

Phase 4: Planning
  Maps file groups to documentation topics
  Builds hierarchical doc structure including TSG folder
  Determines generation order
  → produces: DocumentationPlan (with TSG entries)

Phase 5A: Exploration (parallel)
  Creates N concurrent ExplorationAgent sessions (default: 5)
  Each session uses tools to explore its file group
  Discovers: questions code asks, integrations, dependencies, complexity
  → produces: ExplorationFindings[] (one per group)

Phase 5B: Documentation Generation (parallel)
  Creates N concurrent DocumentationAgent sessions (default: 5)
  Each receives: group info + exploration findings + cross-group context
  Agent uses tools to read files on demand (not embedded in prompt)
  Agent fetches official docs for integration questions
  → produces: DocumentationPage[] (including TSG pages)

Phase 5C: Architecture Overview
  ArchitectureAgent receives all exploration findings
  Generates architecture overview with Mermaid diagrams
  → produces: architecture.md with diagrams

Phase 6: Merge with Existing Docs (conditional)
  Only runs if existing documentation exists in destination
  MergeAgent reads existing docs, compares with generated content
  Preserves accurate existing content, updates stale content
  → produces: merged DocumentationPage[]

Phase 7: Deduplication & Cross-Referencing
  Embeds all pages into Vectra index
  Detects high-similarity sections
  DeduplicationAgent consolidates, inserts cross-reference links
  → produces: updated DocumentationPage[]

Phase 8: Index Generation
  Generates table of contents
  Generates topic index with navigation
  → produces: index.md, topic-index.md
```

### Per-Agent Permission Configuration

```typescript
import { createOpencode } from "@opencode-ai/sdk"

const READ_ONLY_BASH = {
  "cat *": "allow",
  "head *": "allow",
  "tail *": "allow",
  "grep *": "allow",
  "find *": "allow",
  "ls *": "allow",
  "wc *": "allow",
  "file *": "allow",
  "tree *": "allow",
  "du *": "allow",
  "*": "deny",
} as const;

const { client } = await createOpencode({
  config: {
    model: resolvedModel,
    // Global permissions (most restrictive baseline)
    permission: {
      edit: "deny",
      bash: "deny",
      webfetch: "deny",
    },
    // Per-agent permission overrides
    agent: {
      "hemline-explore": {
        prompt: explorationPrompt,
        permission: {
          edit: "deny",
          bash: READ_ONLY_BASH,
          webfetch: "allow",
        },
      },
      "hemline-doc": {
        prompt: documentationPrompt,
        permission: {
          edit: "deny",
          bash: READ_ONLY_BASH,
          webfetch: "allow",
        },
      },
      "hemline-arch": {
        prompt: architecturePrompt,
        permission: {
          edit: "deny",
          bash: READ_ONLY_BASH,
          webfetch: "allow",
        },
      },
      "hemline-group": {
        prompt: groupingPrompt,
        permission: {
          edit: "deny",
          bash: READ_ONLY_BASH,
          webfetch: "deny",
        },
      },
      "hemline-dedup": {
        prompt: dedupPrompt,
        permission: {
          edit: "deny",
          bash: "deny",
          webfetch: "deny",
        },
      },
      "hemline-merge": {
        prompt: mergePrompt,
        permission: {
          edit: "deny",
          bash: READ_ONLY_BASH,
          webfetch: "deny",
        },
      },
    },
  },
})
```

### Agent Selection at Prompt Time

```typescript
// In SessionClient.sendPrompt():
const response = await this.client.session.prompt({
  path: { id: sessionId },
  body: {
    parts: [{ type: "text", text: prompt }],
    agent: agentName, // e.g., "hemline-explore"
  },
})
```

### Two-Phase Generation Flow

```typescript
import pLimit from "p-limit"

const limit = pLimit(concurrency)

// Phase A: Exploration
const explorationResults = await Promise.allSettled(
  plan.groups.map((group) =>
    limit(() => explorationAgent.run(group))
  )
)

// Collect all findings
const allFindings = explorationResults
  .filter(r => r.status === "fulfilled")
  .map(r => r.value)

// Phase B: Documentation
const docResults = await Promise.allSettled(
  plan.groups.map((group) =>
    limit(() => documentationAgent.run(group, {
      groupFindings: findingsForGroup(allFindings, group.id),
      allFindings,
    }))
  )
)
```

### Output Structure Changes

The revised output structure adds a `tsgs/` folder and restructures the hierarchy:

```
docs/
├── index.md                  # Table of contents
├── architecture.md           # Architecture overview with Mermaid diagrams
├── topic-index.md            # Alphabetical concept/topic index
├── features/                 # Feature documentation (WHAT/WHY/HOW)
│   ├── user.md
│   ├── order.md
│   └── product.md
├── layers/                   # Architectural layer documentation
│   ├── controllers.md
│   ├── services.md
│   └── repositories.md
└── tsgs/                     # Troubleshooting guides (NEW)
    ├── database-connectivity.md
    ├── authentication-failures.md
    └── deployment-issues.md
```

### Page Template Changes

The current template:
```
Title → Overview → Related Files → Detailed Explanation → Usage Examples → Cross-References
```

The revised template:
```
Title → Overview (WHAT/WHY) → Source Files → Architecture & Design (HOW)
  → Key Concepts → Integration Details → Troubleshooting Links → Related Documentation
```

Key changes:
- "Usage Examples" section removed (violated FR-006: no verbatim source code)
- "Architecture & Design" section added with optional Mermaid diagram placeholder
- "Integration Details" section added for answering operational questions (FR-002)
- "Troubleshooting Links" section added with links to TSGs (FR-005)
- All sections use WHAT/WHY/HOW framing per FR-004

### Google Style Guide Enforcement

Agent prompts encode the following Google Markdown style guide rules:
- ATX-style headings (`#` syntax), never Setext
- Single H1 per page (the document title)
- Informative link titles (never "click here" or "link")
- 4-space indent for nested lists
- Markdown over HTML (no `<br>`, `<b>`, `<table>` etc.)
- Document layout: title, introduction, body, with TOC for long documents
- Prefer short, focused documents over monolithic pages

These rules are embedded in every agent prompt as a style guide reference section.

### Merge Strategy

When existing docs exist in the destination:
1. MergeAgent reads all existing `.md` files in the destination directory
2. For each generated page, MergeAgent compares against existing content at the same path
3. Decision matrix:
   - **No existing file**: Use generated content as-is
   - **Existing file, content accurate**: Preserve existing content, reformat to style guide if needed
   - **Existing file, content stale**: Update with generated content, note the change
   - **Existing file, content partially accurate**: Merge: keep accurate sections, update stale sections, add new sections
   - **Existing file, no corresponding generated content (deprecated feature)**: Mark as deprecated or remove

### Mermaid Diagram Policy

Agents generate Mermaid diagrams when complexity warrants it:
- **Always**: Architecture overview (system topology, service interactions)
- **When detected**: Entity-relationship diagrams (5+ database tables), data flow diagrams (3+ interacting services), cloud infrastructure topology
- **Never**: Simple CRUD endpoints, single-file modules, configuration-only files
- Every diagram must be accompanied by a prose description explaining what it depicts (FR-011)
- Diagrams use Mermaid syntax inside fenced code blocks with `mermaid` language tag
