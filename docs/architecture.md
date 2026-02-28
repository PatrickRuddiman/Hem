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
        org["5. Organization<br/>Dedup, restructure, parallel arbiter+workers"]
        xref["6. Cross-References<br/>Inter-document link injection"]
        arch["7. Architecture<br/>System-wide overview synthesis"]
        idx["8. Indexing<br/>AI index + procedural TOC"]
        changelog["Changelog<br/>Record SHA + changed docs"]
    end

    subgraph OpenCode["OpenCode Server (embedded)"]
        direction TB
        hem_explore["hem-explore<br/>(read-only)"]
        hem_group["hem-group<br/>(read-only)"]
        hem_doc["hem-doc<br/>(write)"]
        hem_org["hem-org<br/>(write + rm)"]
        hem_xref["hem-xref<br/>(write)"]
        hem_arch["hem-arch<br/>(write)<br/>used by arch + index agents"]
    end

    subgraph MCP["MCP Broadcast"]
        broadcast["hem-broadcast<br/>(stdio server, no-op stub)"]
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
    idx -.-> hem_arch

    org -.-> broadcast
    broadcast -.->|SSE relay| org

    auth -.-> zen
    hem_explore -.-> llm
    hem_doc -.-> llm
    hem_org -.-> llm
    hem_arch -.-> llm

    auth -.-> prefs
    discovery -.-> src
    diffscope -.-> git
    changelog -.-> git
    hem_doc -.-> dest
    hem_org -.-> dest
    hem_xref -.-> dest
    hem_arch -.-> dest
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
        filtered --> llmg["LLM grouping<br/>(hem-group agent)"]
        llmg -->|failure| heuristic["Heuristic grouping<br/>(3-pass algorithm)"]
        llmg --> groups["FileGroup[]"]
        heuristic --> groups
    end

    subgraph Exploration
        groups --> ea["ExplorationAgent<br/>(per group, or partitioned<br/>into sub-agents for >200 files)"]
        ea --> findings["ExplorationFindings[]"]
    end

    subgraph Documentation
        groups --> da["DocumentationAgent<br/>(per group)"]
        findings -->|"streaming gate<br/>(per-group Promise)"| da
        da -->|edit tool| md["Markdown files on disk"]
    end

    subgraph PostProcessing
        md --> orgA["OrganizationAgent<br/>(arbiter + N workers)"]
        orgA --> xrefA["CrossRefAgent<br/>(arbiter + N workers)"]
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
  and topic keywords from exploration findings), with remaining paths provided
  for awareness only (`src/orchestrator.ts:668`).
- **Incremental narrowing**: On subsequent runs, the diff-scoping module filters
  discovered files to only those changed since the last recorded SHA, skipping
  grouping and documentation for unchanged files entirely. See
  [diff scoping](incremental-generation/diff-scoping.md).

## Pipeline phases

| Phase | Agent | LLM-driven | Source |
|---|---|---|---|
| 1. Discovery | -- | No | `src/discovery.ts` |
| 1'. Diff scoping | -- | No | `src/diff-scope.ts`, `src/changelog.ts` |
| 2. Grouping | `hem-group` | Yes (with heuristic fallback) | `src/grouping.ts`, `src/agents/grouping-agent.ts` |
| 3. Exploration | `hem-explore` | Yes | `src/agents/exploration-agent.ts` |
| 4. Documentation | `hem-doc` | Yes | `src/agents/documentation-agent.ts` |
| 5. Organization | `hem-org` | Yes | `src/agents/organization-agent.ts`, `src/agents/arbiter-agent.ts` |
| 6. Cross-references | `hem-xref` | Yes | `src/agents/crossref-agent.ts`, `src/agents/crossref-arbiter-agent.ts` |
| 7. Architecture | `hem-arch` | Yes | `src/agents/architecture-agent.ts` |
| 8. Indexing | `hem-arch` (reused) | Yes (with procedural fallback) | `src/agents/index-agent.ts`, `src/output.ts` |

Phases 3 and 4 run concurrently via the streaming gate mechanism. Phases 5--8
run sequentially, each reading the on-disk output of prior phases. After phase 8
completes, the pipeline writes a changelog entry recording the current git SHA
and list of changed documentation files.

For the full pipeline sequence, see `src/index.ts:402-825`.

## Agent hierarchy

All agents extend `BaseAgent` (`src/agents/base-agent.ts`), which provides
session creation with auth-error detection. Nine concrete agents inherit from it:

```mermaid
classDiagram
    class BaseAgent {
        <<abstract>>
        #client: SessionClient
        #tracker: SessionTracker
        #createSession(title): string
    }

    class ExplorationAgent {
        +run(group, sourceRoot, allGroups)
    }

    class GroupingAgent {
        +run(files, verbose)
    }

    class DocumentationAgent {
        +run(group, context, verbose)
    }

    class OrganizationAgent {
        +run(config, verbose)
    }

    class CrossRefAgent {
        +run(config, verbose)
    }

    class ArbiterAgent {
        +run(config, verbose)
    }

    class CrossRefArbiterAgent {
        +run(config, verbose)
    }

    class ArchitectureAgent {
        +run(config, verbose)
    }

    class IndexAgent {
        +run(config, verbose)
    }

    BaseAgent <|-- ExplorationAgent
    BaseAgent <|-- GroupingAgent
    BaseAgent <|-- DocumentationAgent
    BaseAgent <|-- OrganizationAgent
    BaseAgent <|-- CrossRefAgent
    BaseAgent <|-- ArbiterAgent
    BaseAgent <|-- CrossRefArbiterAgent
    BaseAgent <|-- ArchitectureAgent
    BaseAgent <|-- IndexAgent
```

Each agent has intentionally different `run()` signatures and return types. The
base class does not constrain them -- it only provides infrastructure. Some
agents use `promptAndWait` (blocking), while others use `promptAsync`
(fire-and-forget with SSE relay). See
[session management](exploration-and-documentation/session-management.md) for
prompt patterns.

## Infrastructure

### OpenCode server lifecycle

Hem manages two OpenCode server instances during a run:

1. **Auth server** -- started at CLI entry for credential detection and
   first-run setup, then shut down before generation begins
   (`src/index.ts:261-326`).
2. **Generation server** -- started by `createOrchestrator()` with full agent
   permissions, MCP broadcast server registration, and model configuration
   (`src/orchestrator.ts:309-456`).

Both servers use dynamically discovered ports via `findFreePort()` in
`src/server-utils.ts` to avoid conflicts with stale processes. Port acquisition
retries up to 3 times on `EADDRINUSE` errors (`startWithRetry()` in
`src/server-utils.ts:134`). Signal handlers (`SIGINT`, `SIGTERM`, `SIGHUP`) plus
`uncaughtException` and `unhandledRejection` handlers ensure servers are cleaned
up on unexpected termination (`src/server-utils.ts:48-81`).

### Resource-aware concurrency

The concurrency limit is computed at runtime from system resources
(`src/resources.ts`):

- **Memory**: 1 session per 500 MB of free system memory
- **CPU**: 1 session per CPU core
- **Effective limit**: `min(memory_limit, cpu_limit)`, minimum 1

The `--concurrency` flag is clamped to this ceiling. Three scaling functions
serve different pipeline phases:

| Function | Used by | Range |
|---|---|---|
| `computeMaxConcurrency()` | Global concurrency limiter | 1 -- system ceiling |
| `computeAgentsPerGroup()` | Exploration + doc multi-agent | 1 (small), 4--8 (large) |
| `computeOrgWorkers()` | Organization parallel workers | 1 (< 9 docs), 4--7 |

For details, see
[integration reference](terminal-ui-and-progress/integration-reference.md).

### Multi-agent scaling

When a project exceeds 200 source files (`LARGE_PROJECT_THRESHOLD`), Hem
activates multi-agent mode:

- **Exploration**: Each group's files are partitioned via round-robin into 4--8
  sub-groups (`partitionGroupFiles()` in `src/orchestrator.ts:128`), explored in
  parallel, and merged with deduplication strategies per entity type (questions by
  text, integrations by name with field union, complexity signals by description).
  See [exploration agent](exploration-and-documentation/exploration-agent.md).
- **Documentation**: The same partitioning runs for doc agents. Sub-agents write
  to the same destination directory; at least one sub-agent success marks the
  group as completed.
- **Grouping**: The grouping agent splits large file sets into 100-file chunks,
  processes them in parallel via `p-limit`, and merges results with hallucination
  guards that validate file paths against the known set. See
  [LLM grouping agent](discovery-and-grouping/llm-grouping-agent.md).
- **Organization/Cross-references**: When more than 8 doc files exist, both the
  organization and cross-reference phases activate parallel mode with arbiter +
  N workers. See [inter-agent communication overview](inter-agent-communication/overview.md).

The scaling is resource-aware: `computeAgentsPerGroup()` returns at least
`MIN_AGENTS_PER_GROUP` (4) but clamps to the resource ceiling to avoid
overcommitting the host machine (`src/resources.ts:103-126`).

### MCP broadcast server

Inter-agent communication during parallel organization and cross-referencing uses
a Model Context Protocol (MCP) broadcast server registered as `hem-broadcast`.
The server itself is a no-op stub (`src/broadcast-mcp.ts`) -- real message relay
happens at the orchestrator level via SSE event interception. Workers call
`broadcast({ message })` with structured prefixes (`RENAMED:`, `DELETED:`,
`CONVENTION:`, `ACK:`, `SUGGESTION:`), and the orchestrator routes messages using
asymmetric hub-and-spoke rules: workers send only to the arbiter, the arbiter
sends `@`-tagged DECISION messages to specific workers. See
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
directory afterward (`scanDocFiles()` in `src/output.ts`). This eliminates the
need for file manifests, reduces prompt/response size, and gives agents full
autonomy over file naming and structure.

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
| `hem-org` | allow | read-only + rm | allow | allow |
| `hem-xref` | allow | read-only | allow | -- |
| `hem-arch` | allow | read-only | allow | -- |

Read-only bash permits `cat`, `head`, `tail`, `grep`, `find`, `ls`, `wc`,
`file`, `tree`, `du`, `git status`, and `git diff` -- with a catch-all deny.
The organization agent additionally allows `rm` for executing arbiter DELETE
decisions. See `src/orchestrator.ts:55-431`.

### Hub-and-spoke parallel organization

When more than 8 documentation files exist, both the organization and
cross-reference phases split work across parallel workers coordinated by a
dedicated arbiter agent. Workers communicate via the MCP broadcast tool with
SSE-based relay. The organization pass uses a
[decision queue](inter-agent-communication/decision-queue.md) backed by
`fs.watch` to prevent race conditions between MERGE and DELETE operations, with
a 60-second timeout fallback. The cross-reference pass mirrors the same
architecture but without the decision queue. Both systems support a RECALL
mechanism for re-spawning terminated workers when the arbiter discovers
post-completion issues. See
[organization agent](inter-agent-communication/organization-agent.md) and
[message routing](inter-agent-communication/message-routing.md).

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
chosen model and agreement to free model data-retention terms) persist to
`~/.config/hem/preferences.json`.

Free models from the Zen catalog carry data-retention classifications
(`zero-retention`, `may-train`, `unknown`), and the terminal UI displays
retention warnings before the user confirms. See
[progress dashboard](terminal-ui-and-progress/progress-dashboard.md) for the
auth flow UI components.

`AuthExpiredError` is the system-wide sentinel for credential failures. It
propagates through every layer -- session creation (`BaseAgent.createSession`),
prompt delivery, status polling, message reading, and all agent phases. Any
`AuthExpiredError` causes immediate pipeline abort. See
[session management](exploration-and-documentation/session-management.md#authexpirederror-propagation).

### Error handling and resilience

- **Single retry**: Failed exploration and documentation agents get one automatic
  retry (`src/orchestrator.ts`). Failed sub-agents in multi-agent mode are also
  retried once.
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
- **Partial success**: If only some sub-agents succeed in multi-agent mode, the
  group is still marked as completed. Only total sub-agent failure marks a group
  as failed.
- **Exit codes**: 0 (all succeeded), 1 (partial failure), 2 (total failure or
  configuration error). See `src/orchestrator.ts:1709-1715`.

### Session tracking

The `SessionTracker` in `src/session.ts` provides centralized completion
monitoring with subagent awareness. It uses:

- **SSE events** for detecting child sessions (via `session.created` events with
  parent-child ID tracking, supporting nested descendants).
- **Poll-based completion detection** by checking whether session IDs have
  disappeared from the server's status map (1-second interval).
- **Per-session deadlines**: 30-minute ceiling (`MAX_PROMPT_TIMEOUT_MS`).
- **Subagent tracking**: A parent session is not resolved as "done" until both
  the parent and all its descendants have completed.

The tracker is shared across exploration, documentation, and post-processing
agents. See
[session management](exploration-and-documentation/session-management.md).

### Terminal UI

The Ink-based terminal dashboard provides real-time feedback across all eight
pipeline phases, including per-group status with sub-agent progress tracking for
multi-agent mode. In non-TTY environments (CI, piped output), a `LogDashboard`
fallback emits structured log messages. State flows unidirectionally from the
orchestrator to the UI via callback-based updates (`updateState()` partial
merges). See
[progress dashboard](terminal-ui-and-progress/progress-dashboard.md).

### Timeouts and performance

Several timeout thresholds govern pipeline behavior:

| Timeout | Duration | Source |
|---|---|---|
| Session ceiling | 30 minutes | `src/session.ts:28` |
| Git diff | 15 seconds | `src/changelog.ts:82` |
| Git rev-parse | 5 seconds | `src/changelog.ts:87` |
| Git status | 10 seconds | `src/changelog.ts:141` |
| Decision queue | 60 seconds | `src/decision-queue.ts:39` |

On large repositories, these timeouts may be exceeded. Git timeouts cause a
fallback to full generation; decision queue timeouts release queued operations
regardless of merge completion. See
[incremental generation integration reference](incremental-generation/integration-reference.md)
and [decision queue](inter-agent-communication/decision-queue.md).

### Concurrency and locking

The changelog write path (`writeChangelogEntry()` in `src/changelog.ts`) reads
the existing file, prepends a new entry, and writes back without file locking.
Concurrent Hem runs against the same destination directory may produce corrupted
changelog entries. Similarly, the `removeEmptyDirs()` function in
`src/output.ts` uses bottom-up directory walks with silent error handling to
tolerate concurrent agent file operations. Hem is designed for single-process
runs per destination directory.

### Stale documentation

The incremental generation system does not clean up documentation pages for
source files that were deleted between runs. `scopeToChangedFiles()` in
`src/diff-scope.ts` filters to files that exist in both the discovery set and
the git diff output, but has no deletion-tracking path. Over time, stale pages
may accumulate. The `--full` flag re-documents everything but does not
automatically remove orphaned pages. See
[diff scoping](incremental-generation/diff-scoping.md).

### Path safety

All filesystem writes are confined to the destination directory.
`resolveOutputPath()` in `src/output.ts` prevents path traversal attacks via
two-step validation (resolve + relative path check). The discovery module
excludes the destination directory from scanning to prevent recursive
documentation. See
[output management](terminal-ui-and-progress/output-management.md#path-traversal-prevention).

### Monitoring and debugging

Enable verbose logging with `--verbose` to see timestamped diagnostic output on
stderr covering auth detection, resource limits, session lifecycle, agent
progress, and scaling decisions. The verbose output includes resource snapshots
(`describeResourceLimits()` in `src/resources.ts:65`) showing free memory, CPU
count, and effective concurrency. For diagnosing parallel organization issues,
see the [troubleshooting guide](inter-agent-communication/troubleshooting.md).

### Platform considerations

- **Node.js 20+** required (`engines` field in `package.json`).
- **`os.freemem()`** may report inaccurate available memory on Linux systems with
  aggressive filesystem caching, and in container environments (Docker, cgroups)
  where reported resources may not reflect actual limits.
- **`fs.watch`** reliability varies across platforms (Linux inotify, macOS
  FSEvents, Windows ReadDirectoryChangesW). The decision queue includes a
  60-second timeout fallback for environments where filesystem events are
  unreliable. See [decision queue](inter-agent-communication/decision-queue.md).
- **Windows path normalization**: Forward-slash normalization is applied in
  `scopeToChangedFiles()` and changelog path processing to handle Windows
  backslash paths.

## Component index

### Discovery and grouping

- [Overview](discovery-and-grouping/overview.md) -- pipeline data flow from CLI through discovery and grouping
- [File discovery](discovery-and-grouping/file-discovery.md) -- glob scanning, binary detection, project name detection
- [Heuristic grouping](discovery-and-grouping/heuristic-grouping.md) -- deterministic three-pass algorithm
- [LLM grouping agent](discovery-and-grouping/llm-grouping-agent.md) -- semantic grouping via OpenCode session
- [Shared types](discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` interfaces
- [Integration reference](discovery-and-grouping/integration-reference.md) -- fast-glob, OpenCode SDK, Node.js fs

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
