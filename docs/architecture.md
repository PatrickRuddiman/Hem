# Hem -- Architecture Overview

Hem is an AI-powered documentation generator that scans a source code directory
and produces a complete, cross-referenced documentation site. It exists because
writing and maintaining documentation is one of the most neglected aspects of
software engineering -- Hem automates the entire process by orchestrating
multiple LLM-powered agents that explore source code, generate Markdown files,
and refine the output through organization, cross-referencing, and indexing.

## Why Hem exists

Manual documentation has two persistent failure modes: it never gets written, or
it becomes stale. Hem addresses both by treating documentation as a derived
artifact -- generated from source code on demand, with no human authoring
required. A single `npx hem` invocation produces a full documentation site with
feature pages, integration references, troubleshooting guides, an architecture
overview, and a navigable index.

Hem also supports **incremental generation**: on subsequent runs it records the
git commit SHA in a changelog, computes which source files changed via
`git diff`, and re-documents only the modified subset -- saving LLM tokens,
wall-clock time, and API quota.

## System architecture

Hem runs as a CLI process that manages an embedded
[OpenCode](https://opencode.ai/docs) server. The OpenCode server hosts multiple
LLM sessions in parallel, each running a specialized agent. Hem coordinates
these agents through an eight-phase pipeline, with a permission system that
enforces least-privilege access per agent type.

```mermaid
flowchart TB
    subgraph CLI["CLI Entry Point (index.ts)"]
        parse["Parse args & resolve model"]
        auth["Auth detection & first-run flow"]
    end

    subgraph Pipeline["Generation Pipeline"]
        direction TB
        discovery["1. Discovery<br/>fast-glob scan + binary detection"]
        diffscope["1'. Diff-Scoping<br/>Narrow to changed files (incremental)"]
        grouping["2. Grouping<br/>LLM semantic or heuristic fallback"]
        explore["3. Exploration<br/>Read-only agents discover questions,<br/>integrations, complexity signals"]
        docgen["4. Documentation<br/>Writing agents produce Markdown"]
        org["5. Organization<br/>Dedup, restructure, parallel workers"]
        xref["6. Cross-References<br/>Inter-document link injection"]
        arch["7. Architecture<br/>System-wide overview synthesis"]
        idx["8. Indexing<br/>AI index + procedural TOC"]
        changelog["Changelog<br/>Record SHA + changed docs"]
    end

    subgraph OpenCode["OpenCode Server"]
        direction TB
        hem_explore["hem-explore<br/>(read-only)"]
        hem_group["hem-group<br/>(read-only)"]
        hem_doc["hem-doc<br/>(write)"]
        hem_org["hem-org<br/>(write + rm)"]
        hem_xref["hem-xref<br/>(write)"]
        hem_arch["hem-arch<br/>(write)"]
    end

    subgraph External["External Services"]
        zen["OpenCode Zen Catalog<br/>(free model discovery)"]
        llm["LLM Provider<br/>(Anthropic, OpenAI, etc.)"]
        git["Git CLI<br/>(diff, rev-parse, status)"]
    end

    subgraph Storage["Local Storage"]
        prefs["~/.config/hem/preferences.json"]
        src["Source directory"]
        dest["Destination directory<br/>(docs + changelog.md)"]
    end

    parse --> auth
    auth --> discovery
    discovery --> diffscope
    diffscope --> grouping
    grouping --> explore
    explore --> docgen
    docgen --> org
    org --> xref
    xref --> arch
    arch --> idx
    idx --> changelog

    explore -.-> hem_explore
    grouping -.-> hem_group
    docgen -.-> hem_doc
    org -.-> hem_org
    xref -.-> hem_xref
    arch -.-> hem_arch

    auth -.-> zen
    hem_explore -.-> llm
    hem_doc -.-> llm
    hem_org -.-> llm

    auth -.-> prefs
    discovery -.-> src
    diffscope -.-> git
    changelog -.-> git
    hem_doc -.-> dest
    hem_org -.-> dest
```

For detailed component documentation, see:

- [File Discovery & Grouping](discovery-and-grouping/overview.md)
- [Exploration & Documentation](exploration-and-documentation/overview.md)
- [Incremental Generation](incremental-generation/overview.md)
- [Inter-Agent Communication](inter-agent-communication/overview.md)
- [Terminal UI & Progress](terminal-ui-and-progress/overview.md)

## Data flow

Data flows through the pipeline as a series of typed interfaces defined in
`src/types.ts`. Each phase produces output consumed by subsequent phases.

```mermaid
flowchart LR
    subgraph Discovery
        fg["fast-glob scan"] --> fi["FileInfo[]"]
    end

    subgraph DiffScope["Diff Scoping"]
        fi --> checkSHA{"prevSHA<br/>exists?"}
        checkSHA -->|yes| gitdiff["git diff<br/>--name-only"]
        checkSHA -->|no| passthrough["Pass all files"]
        gitdiff --> scope["scopeToChangedFiles()"]
        scope --> filtered["Filtered FileInfo[]"]
        passthrough --> filtered
    end

    subgraph Grouping
        filtered --> heuristic["Heuristic grouping"]
        filtered --> llmg["LLM grouping"]
        llmg -->|failure| heuristic
        heuristic --> groups["FileGroup[]"]
        llmg --> groups
    end

    subgraph Exploration
        groups --> ea["ExplorationAgent<br/>(per group)"]
        ea --> findings["ExplorationFindings[]"]
    end

    subgraph Documentation
        groups --> da["DocumentationAgent<br/>(per group)"]
        findings -->|streaming gate| da
        da -->|edit tool| md["Markdown files on disk"]
    end

    subgraph PostProcessing
        md --> orgA["OrganizationAgent"]
        orgA --> xrefA["CrossRefAgent"]
        xrefA --> archA["ArchitectureAgent"]
        archA --> indexA["IndexAgent"]
        indexA --> toc["Final docs site"]
    end

    subgraph Changelog["Changelog"]
        toc --> sha["Record current SHA<br/>+ changed doc list"]
    end
```

Key data flow patterns:

- **Streaming gates**: Exploration and documentation overlap. Each group's
  documentation agent launches as soon as its exploration completes, not after
  all explorations finish. See
  [session management](exploration-and-documentation/session-management.md) for
  the gate mechanism.
- **Accumulated context**: Each documentation agent receives all exploration
  findings collected so far (not just its own group), enabling cross-group
  awareness. See
  [documentation agent](exploration-and-documentation/documentation-agent.md#cross-group-context).
- **Disk-based discovery**: Agents write files directly via the edit tool. The
  pipeline discovers results by scanning the destination directory -- agents do
  not return file manifests. See
  [output management](terminal-ui-and-progress/output-management.md#file-scanning).
- **Relevance filtering**: When many existing docs exist, each documentation
  agent receives only the 10 most relevant (scored by path overlap, label match,
  and topic keywords), with remaining paths provided for awareness only
  (`src/orchestrator.ts:474`).
- **Incremental narrowing**: On subsequent runs, the diff-scoping module filters
  discovered files to only those changed since the last recorded SHA, skipping
  grouping and documentation for unchanged files entirely. See
  [diff scoping](incremental-generation/diff-scoping.md).

## Pipeline phases

| Phase | Agent | LLM-driven | Source |
|---|---|---|---|
| 1. Discovery | -- | No | `src/discovery.ts` |
| 1'. Diff scoping | -- | No | `src/diff-scope.ts`, `src/changelog.ts` |
| 2. Grouping | `hem-group` | Yes (with fallback) | `src/grouping.ts`, `src/agents/grouping-agent.ts` |
| 3. Exploration | `hem-explore` | Yes | `src/agents/exploration-agent.ts` |
| 4. Documentation | `hem-doc` | Yes | `src/agents/documentation-agent.ts` |
| 5. Organization | `hem-org` | Yes | `src/agents/organization-agent.ts` |
| 6. Cross-references | `hem-xref` | Yes | `src/agents/crossref-agent.ts` |
| 7. Architecture | `hem-arch` | Yes | `src/agents/architecture-agent.ts` |
| 8. Indexing | `hem-arch` | Yes (with fallback) | `src/agents/index-agent.ts` |

Phases 3 and 4 run concurrently via the streaming gate mechanism. Phases 5--8
run sequentially, each reading the on-disk output of prior phases. After phase 8
completes, the pipeline writes a changelog entry recording the current git SHA
and list of changed documentation files.

For the full pipeline sequence, see `src/index.ts:358-668`.

## Infrastructure

### OpenCode server lifecycle

Hem manages two OpenCode server instances during a run:

1. **Auth server** -- started at CLI entry for credential detection and
   first-run setup, then shut down before generation begins
   (`src/index.ts:237-298`).
2. **Generation server** -- started by `createOrchestrator()` with full agent
   permissions, MCP broadcast server registration, and model configuration
   (`src/orchestrator.ts:117-263`).

Both servers use dynamically discovered ports via `src/server-utils.ts` to avoid
conflicts with stale processes. Signal handlers (`SIGINT`, `SIGTERM`) ensure
servers are cleaned up on unexpected termination.

### Resource-aware concurrency

The concurrency limit is computed at runtime from system resources
(`src/resources.ts`):

- **Memory**: 1 session per 512 MB of free system memory
- **CPU**: 1 session per 2 CPU cores
- **Effective limit**: `min(memory_limit, cpu_limit)`, minimum 1

The `--concurrency` flag is clamped to this ceiling. For details, see
[integration reference](terminal-ui-and-progress/integration-reference.md).

### MCP broadcast server

Inter-agent communication during parallel organization uses a Model Context
Protocol (MCP) broadcast server registered as `hem-broadcast`. The server itself
is a no-op stub -- real message relay happens at the orchestrator level via SSE
event interception. See
[broadcast MCP server](inter-agent-communication/broadcast-mcp-server.md) and
[message routing](inter-agent-communication/message-routing.md).

### Git dependency

Hem requires Git for incremental generation features. The `changelog.ts` module
calls `git diff --name-only`, `git rev-parse HEAD`, and `git status --porcelain`
via `child_process.execSync` with per-command timeouts (5--15 seconds). If Git is
not installed, not on `PATH`, or the source directory is not a Git repository,
incremental generation silently degrades to a full run. See
[incremental generation integration reference](incremental-generation/integration-reference.md).

## Key design decisions

### Agents write files directly

Documentation agents write Markdown files directly to disk via the OpenCode
`edit` tool. The pipeline discovers what was produced by scanning the destination
directory afterward. This eliminates the need for file manifests, reduces
prompt/response size, and gives agents full autonomy over file naming and
structure.

### LLM with deterministic fallback

Both the grouping phase and the index page use a try-LLM-first strategy with
deterministic fallback. LLM grouping falls back to the
[heuristic three-pass algorithm](discovery-and-grouping/heuristic-grouping.md);
the AI-generated index falls back to a
[procedural TOC](terminal-ui-and-progress/output-management.md#table-of-contents-generation).
`AuthExpiredError` is the only error that halts the pipeline -- all other LLM
failures are gracefully degraded.

### Permission model (least privilege)

A global deny-all baseline protects unnamed agents. Each of the six named agents
receives only the permissions it needs:

| Agent | edit | bash | webfetch | rm |
|---|---|---|---|---|
| `hem-explore` | deny | read-only | allow | -- |
| `hem-group` | deny | read-only | deny | -- |
| `hem-doc` | allow | read-only | allow | -- |
| `hem-org` | allow | read-only | allow | allow |
| `hem-xref` | allow | read-only | allow | -- |
| `hem-arch` | allow | read-only | allow | -- |

Read-only bash permits `cat`, `head`, `tail`, `grep`, `find`, `ls`, `wc`,
`file`, `tree`, `du`, `git status`, and `git diff` -- with a catch-all deny.
The organization agent additionally allows `rm` for executing arbiter DELETE
decisions. See `src/orchestrator.ts:51-238`.

### Hub-and-spoke parallel organization

When more than 8 documentation files exist, the organization phase splits work
across up to 4 parallel workers coordinated by a lightweight arbiter agent.
Workers communicate via the MCP broadcast tool with SSE-based relay. A
[decision queue](inter-agent-communication/decision-queue.md) prevents race
conditions between MERGE and DELETE operations using filesystem watchers with
timeout fallback. See
[organization agent](inter-agent-communication/organization-agent.md) for the
full architecture.

### OpenCode bundled as dependency

Users do not need to install OpenCode globally. Hem bundles `@opencode-ai/sdk`
as an npm dependency and manages the server lifecycle internally.

### Incremental generation via changelog

Hem avoids redundant work across runs by recording the git SHA after each
successful generation in `changelog.md`. On subsequent runs, it computes the
diff against the recorded SHA and narrows the discovery set to only changed
files. Four run modes are supported: initial (no changelog), incremental (valid
SHA), forced full (`--full` flag), and fallback (SHA unreachable, e.g., after a
force push). See [incremental generation overview](incremental-generation/overview.md).

## Cross-cutting concerns

### Authentication

Hem handles authentication end-to-end with three paths: OAuth (browser-based),
API key injection (`--api-key` flag), and free models via the OpenCode Zen
catalog. Credentials are detected at startup via the OpenCode SDK; a first-run
interactive prompt guides new users through setup. User preferences (including
chosen model) persist to `~/.config/hem/preferences.json`.

`AuthExpiredError` is the system-wide sentinel for credential failures. It
propagates through every layer -- session creation, prompt delivery, status
polling, message reading, and exploration/documentation agents. Any
`AuthExpiredError` causes immediate pipeline abort. See
[session management](exploration-and-documentation/session-management.md#authexpirederror-propagation).

### Error handling and resilience

- **Single retry**: Failed documentation agents get one automatic retry
  (`src/orchestrator.ts:924-987`).
- **Graceful degradation**: LLM grouping failure falls back to heuristics.
  Failed explorations log warnings but do not block documentation. Organization,
  cross-reference, architecture, and index failures are non-fatal (warnings
  only).
- **SSE degradation**: If the SSE subscription for session tracking fails, the
  system falls back to poll-only mode. See
  [session management](exploration-and-documentation/session-management.md#sse-subscription-and-graceful-degradation).
- **Git failure resilience**: If `git diff` fails (SHA unreachable after rebase
  or force push), the pipeline falls back to a full generation run with a
  warning. See [changelog management](incremental-generation/changelog-management.md).
- **Exit codes**: 0 (all succeeded), 1 (partial failure), 2 (total failure or
  configuration error). See `src/orchestrator.ts:1069-1075`.

### Session tracking

The `SessionTracker` in `src/session.ts` provides centralized completion
monitoring with subagent awareness. It uses SSE events for detecting child
sessions and poll-based completion detection with per-session deadlines (30-minute
ceiling). The tracker is shared across exploration, documentation, and
post-processing agents. See
[session management](exploration-and-documentation/session-management.md).

### Terminal UI

The Ink-based terminal dashboard provides real-time feedback across all eight
pipeline phases. In non-TTY environments (CI, piped output), a `LogDashboard`
fallback emits structured log messages with deduplication. State flows
unidirectionally from the orchestrator to the UI via callback-based updates. See
[progress dashboard](terminal-ui-and-progress/progress-dashboard.md).

### Timeouts and performance

Several timeout thresholds govern pipeline behavior:

- **Session ceiling**: 30 minutes per LLM session (`src/session.ts:28`).
- **Git diff timeout**: 15 seconds for `git diff --name-only`
  (`src/changelog.ts:82`).
- **Git rev-parse timeout**: 5 seconds for `git rev-parse HEAD`
  (`src/changelog.ts:90`).
- **Git status timeout**: 10 seconds for `git status --porcelain`
  (`src/changelog.ts:141`).
- **Decision queue timeout**: 60 seconds per MERGE/DELETE operation
  (`src/decision-queue.ts`).

On large repositories, these timeouts may be exceeded. Git timeouts cause a
fallback to full generation; decision queue timeouts fall back from filesystem
watch to poll-based resolution. See
[incremental generation integration reference](incremental-generation/integration-reference.md)
and [decision queue](inter-agent-communication/decision-queue.md).

### Concurrency and locking

The changelog write path (`writeChangelogEntry()` in `src/changelog.ts:198-253`)
reads the existing file, prepends a new entry, and writes back without file
locking. Concurrent Hem runs against the same destination directory may produce
corrupted changelog entries. Similarly, the `removeEmptyDirs()` function in
`src/output.ts:398-430` uses bottom-up directory walks with silent error handling
to tolerate concurrent agent file operations. Hem is designed for single-process
runs per destination directory.

### Stale documentation

The incremental generation system does not clean up documentation pages for
source files that were deleted between runs. `scopeToChangedFiles()` in
`src/diff-scope.ts:28` filters to files that exist in both the discovery set and
the git diff output, but has no deletion-tracking path. Over time, stale pages
may accumulate. The `--full` flag re-documents everything but does not
automatically remove orphaned pages. See
[diff scoping](incremental-generation/diff-scoping.md).

### Path safety

All filesystem writes are confined to the destination directory.
`resolveOutputPath()` in `src/output.ts` prevents path traversal attacks via
two-step validation (resolve + relative path check). The discovery module
excludes the destination directory from scanning to prevent recursive
documentation (`src/discovery.ts:169-173`). See
[output management](terminal-ui-and-progress/output-management.md#path-traversal-prevention).

### Monitoring and debugging

Enable verbose logging with `--verbose` to see timestamped diagnostic output on
stderr covering auth detection, resource limits, session lifecycle, and agent
progress. For diagnosing parallel organization issues, see the
[troubleshooting guide](inter-agent-communication/troubleshooting.md).

## Component index

### Discovery and grouping

- [Overview](discovery-and-grouping/overview.md) -- pipeline data flow from CLI through discovery and grouping
- [File discovery](discovery-and-grouping/file-discovery.md) -- glob scanning, binary detection, project name detection
- [Heuristic grouping](discovery-and-grouping/heuristic-grouping.md) -- deterministic three-pass algorithm
- [LLM grouping agent](discovery-and-grouping/llm-grouping-agent.md) -- semantic grouping via OpenCode session
- [Shared types](discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` interfaces
- [Integration reference](discovery-and-grouping/integrations.md) -- fast-glob, OpenCode SDK, Node.js fs

### Exploration and documentation

- [Overview](exploration-and-documentation/overview.md) -- two-phase LLM pipeline with streaming architecture
- [Exploration agent](exploration-and-documentation/exploration-agent.md) -- read-only discovery of questions, integrations, complexity signals
- [Documentation agent](exploration-and-documentation/documentation-agent.md) -- Markdown generation with cross-group context
- [Session management](exploration-and-documentation/session-management.md) -- SessionTracker, promptAndWait, JSON extraction

### Incremental generation

- [Overview](incremental-generation/overview.md) -- run mode decision logic, data flow, and stale doc handling
- [Changelog management](incremental-generation/changelog-management.md) -- changelog format, git commands, SHA tracking
- [Diff scoping](incremental-generation/diff-scoping.md) -- `scopeToChangedFiles()`, path normalization
- [Integration reference](incremental-generation/integration-reference.md) -- Git CLI, execSync, fs/promises operational reference

### Inter-agent communication

- [Overview](inter-agent-communication/overview.md) -- parallel organization architecture
- [Organization agent](inter-agent-communication/organization-agent.md) -- single-agent and parallel modes
- [Arbiter agent](inter-agent-communication/arbiter-agent.md) -- coordinator for parallel workers
- [Index agent](inter-agent-communication/index-agent.md) -- AI-generated landing page with TOC placeholder
- [Broadcast MCP server](inter-agent-communication/broadcast-mcp-server.md) -- no-op stub with SSE relay
- [Message routing](inter-agent-communication/message-routing.md) -- asymmetric hub-and-spoke routing rules
- [Decision queue](inter-agent-communication/decision-queue.md) -- MERGE/DELETE race condition prevention
- [Troubleshooting](inter-agent-communication/troubleshooting.md) -- operational diagnostics

### Terminal UI and progress

- [Overview](terminal-ui-and-progress/overview.md) -- dashboard architecture and output management
- [Progress dashboard](terminal-ui-and-progress/progress-dashboard.md) -- Ink components, auth prompts, LogDashboard fallback
- [Output management](terminal-ui-and-progress/output-management.md) -- path safety, TOC generation, cleanup
- [Shared types](terminal-ui-and-progress/shared-types.md) -- ProgressState, GroupStatus, ExplorationFindings
- [Integration reference](terminal-ui-and-progress/integration-reference.md) -- Ink, React, fast-glob, Node.js fs
