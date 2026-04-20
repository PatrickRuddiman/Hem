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
required. A single `npx @pruddiman/hem` invocation produces a full documentation site with
feature pages, integration references, troubleshooting guides, an architecture
overview, and a navigable index.

Hem also supports **incremental generation**: on subsequent runs it records the
git commit SHA in a changelog, computes which source files changed via
`git diff`, and re-documents only the modified subset -- saving LLM tokens,
wall-clock time, and API quota.

## System architecture

Hem runs as a CLI process that manages an embedded
[OpenCode](https://opencode.ai/docs) server or a
[GitHub Copilot SDK](https://www.npmjs.com/package/@github/copilot-sdk) client,
selected at runtime based on the resolved model's provider. The active provider
hosts multiple LLM sessions in parallel, each running a specialized agent. Hem
coordinates these agents through an eight-phase pipeline, with a permission
system that enforces least-privilege access per agent type.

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
        arch["7. Architecture + Index<br/>System overview + landing page (concurrent)"]
        changelog["Changelog<br/>Record SHA + changed docs"]
    end

    subgraph ProviderLayer["LLM Provider Abstraction"]
        direction LR
        provInterface["Provider Interface<br/>(providers/types.ts)"]
        opencode["OpenCodeProvider<br/>(@opencode-ai/sdk server)"]
        copilot["CopilotProvider<br/>(@github/copilot-sdk client)"]
        provInterface --- opencode
        provInterface --- copilot
    end

    subgraph Agents["Agent System"]
        direction TB
        hem_explore["hem-explore<br/>(read-only)"]
        hem_group["hem-group<br/>(read-only)"]
        hem_doc["hem-doc<br/>(write)"]
        hem_org["hem-org<br/>(write + rm)"]
        hem_xref["hem-xref<br/>(write)"]
        hem_arch["hem-arch<br/>(write)<br/>used by arch + index agents"]
    end

    subgraph MCP["MCP Tools"]
        broadcast["hem-broadcast<br/>(inter-agent messaging)"]
        search["hem-search<br/>(doc search index)"]
    end

    subgraph External["External Services"]
        zen["OpenCode Catalog<br/>(free model discovery)"]
        llm["LLM Provider<br/>(Anthropic, OpenAI, etc.)"]
        git["Git CLI<br/>(diff, rev-parse, status)"]
    end

    subgraph Storage["Local Storage"]
        prefs["~/.config/hem/preferences.json"]
        projconf[".hem/config.json"]
        searchdb[".hem/search-index.db"]
        groupcache[".hem/grouping-cache.json"]
        catcache["~/.config/hem/model-catalog-cache.json"]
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
    arch --> changelog

    Agents -.-> ProviderLayer
    ProviderLayer -.-> llm

    explore -.-> hem_explore
    grouping -.-> hem_group
    docgen -.-> hem_doc
    org -.-> hem_org
    xref -.-> hem_xref
    arch -.-> hem_arch

    org -.-> broadcast
    xref -.-> broadcast
    broadcast -.->|SSE relay| org
    broadcast -.->|SSE relay| xref

    hem_doc -.-> search
    hem_org -.-> search
    hem_xref -.-> search
    search -.-> searchdb

    auth -.-> zen
    auth -.-> prefs
    auth -.-> projconf
    zen -.-> catcache
    discovery -.-> src
    diffscope -.-> git
    changelog -.-> git
    grouping -.-> groupcache
    hem_doc -.-> dest
    hem_org -.-> dest
    hem_xref -.-> dest
    hem_arch -.-> dest
```

For detailed component documentation, see:

- [CLI & Pipeline Orchestration](cli-and-pipeline/overview.md)
- [Authentication](authentication/overview.md)
- [File Discovery & Grouping](discovery-and-grouping/overview.md)
- [Exploration & Documentation](exploration-and-documentation/overview.md)
- [Incremental Generation](incremental-generation/overview.md)
- [Inter-Agent Communication](inter-agent-communication/overview.md)
- [Cross-Reference Linking](cross-references/overview.md)
- [Post-Processing](post-processing/overview.md)
- [LLM Provider Abstraction](providers/overview.md)
- [Agent Base & Lifecycle](agent-base-and-lifecycle/overview.md)
- [Search Index & MCP Server](search-index/overview.md)
- [Terminal UI & Progress](terminal-ui-and-progress/overview.md)
- [Shared Helpers](helpers/shared-helpers-overview.md)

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

Phases 3 and 4 run concurrently via the streaming gate mechanism. Phases 7 and 8
(architecture and indexing) also run concurrently since neither reads the other's
output. Phases 5--6 run sequentially, each reading the on-disk output of prior
phases. After phase 8 completes, the pipeline writes a changelog entry recording
the current git SHA and list of changed documentation files.

For the full pipeline sequence, see
[pipeline phases](cli-and-pipeline/pipeline-phases.md).

## Agent hierarchy

All agents extend `BaseAgent` (`src/agents/base-agent.ts`), which provides
session creation with auth-error detection. Nine concrete agents inherit from it:

```mermaid
classDiagram
    class BaseAgent {
        <<abstract>>
        #provider: Provider
        +createSession(): string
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
base class does not constrain them -- it only provides infrastructure. Seven
agents use the high-level `prompt()` API (blocking request-response), while
`OrganizationAgent` and `CrossRefAgent` use the low-level `session.promptAsync()`
and `event.subscribe()` APIs for broadcast relay and fire-and-forget prompting.
See [agent base and lifecycle](agent-base-and-lifecycle/overview.md) and
[provider contract](agent-base-and-lifecycle/provider-contract.md).

## Infrastructure

### LLM provider abstraction

Hem supports two LLM backends through a unified `Provider` interface
(`src/providers/types.ts`). The interface follows the Dispatch ProviderInstance
pattern: `createSession()`, `prompt()`, `cleanup()` for the common case, plus
low-level `session` and `event` properties for agents that need direct session
control.

| Provider | Backend | Auth | Session model | Permission enforcement |
|---|---|---|---|---|
| `OpenCodeProvider` | Local HTTP server via `@opencode-ai/sdk` | SDK-managed (OAuth, API key, env vars) | Server-side sessions with SSE events | Declarative config object |
| `CopilotProvider` | Client SDK via `@github/copilot-sdk` | `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` env vars; `gh auth login` fallback | Client-side RPC with emitter-based SSE | Imperative `onPermissionRequest` callback |

Provider selection happens in the CLI entry point: if the resolved
`ModelSelection.providerID` maps to `github-copilot` or `copilot`, the
`CopilotProvider` is instantiated; otherwise `OpenCodeProvider` is used. Both
providers must produce identical permission decisions for the same agent and
tool combination -- parity is maintained by deriving both from the same
conceptual permission matrix. See
[provider abstraction overview](providers/overview.md) and
[permission matrix](providers/permission-matrix.md).

### OpenCode server lifecycle

Hem manages two OpenCode server instances during a run (when using the OpenCode
provider):

1. **Auth server** -- started at CLI entry for credential detection and
   first-run setup, then shut down before generation begins
   (`src/index.ts:261-326`).
2. **Generation server** -- started by `Provider.create()` with full agent
   permissions, MCP tool registration, and model configuration.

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
- **Effective limit**: `min(memory_limit, cpu_limit)`, floor of 4

The `--concurrency` flag is clamped to this ceiling. Three scaling functions
serve different pipeline phases:

| Function | Used by | Range |
|---|---|---|
| `computeMaxConcurrency()` | Global concurrency limiter | 4 -- system ceiling |
| `computeAgentsPerGroup()` | Exploration + doc multi-agent | 1 (small), 4--8 (large) |
| `computeOrgWorkers()` | Organization parallel workers | 1 (< 9 docs), 4--7 |

The floor of 4 exists because cloud-hosted LLMs are not bottlenecked by local
compute resources. On resource-constrained CI environments where `os.freemem()`
reports low available memory (e.g., containers with aggressive cgroup limits),
the floor prevents excessive serialization. However, if memory is genuinely
constrained (e.g., multiple Hem processes in CI), the floor may cause memory
pressure. See
[resource management](cli-and-pipeline/resource-management.md).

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
- **Grouping**: The grouping agent splits large file sets into 100-file chunks
  (`GROUPING_CHUNK_THRESHOLD = 200`, `FILES_PER_CHUNK = 100`), processes them in
  parallel via `p-limit`, and merges results with hallucination guards that
  validate file paths against the known set. See
  [LLM grouping agent](discovery-and-grouping/llm-grouping-agent.md).
- **Organization/Cross-references**: When more than 8 doc files exist, both the
  organization and cross-reference phases activate parallel mode with arbiter +
  N workers. See
  [inter-agent communication overview](inter-agent-communication/overview.md)
  and [cross-reference parallel orchestration](cross-references/parallel-orchestration.md).
- **Architecture/Index**: Both agents use a two-track execution model: single
  LLM session for small projects, chunked summarize-then-synthesize for large
  projects (architecture agent switches at 400K chars, index agent at 80K
  chars). See [post-processing overview](post-processing/overview.md).

### Search index

Hem maintains a SQLite FTS5-based search index at `.hem/search-index.db` that
gives agents ranked, keyword-based access to previously generated documentation.
The index is updated twice per pipeline run (before exploration and after
documentation) and supports incremental updates via SHA-256 hash comparison with
a git-diff fast path. WAL journal mode enables concurrent read access from the
MCP server process while the main pipeline writes.

The index serves three integration surfaces:

1. **Pipeline** (read-write): `updateSearchIndex()` in `src/index.ts` upserts
   changed docs and deletes removed ones.
2. **Orchestrator** (read-only): `queryRelevantDocsFromIndex()` in
   `src/orchestrator.ts` builds search queries from group metadata and
   exploration findings, feeding top results into documentation agent prompts.
3. **MCP server** (read-only): `search-mcp.ts` exposes `search_docs` and
   `get_docs_for_source` tools over stdio, allowing agents to query the index
   on demand during generation.

See [search index overview](search-index/overview.md) and
[MCP server](search-index/mcp-server.md).

### MCP tool servers

Two Model Context Protocol (MCP) servers are registered with the LLM provider:

| MCP Server | Transport | Purpose | Registration |
|---|---|---|---|
| `hem-broadcast` | stdio | Inter-agent messaging during parallel organization and cross-referencing | Always registered |
| `hem-search` | stdio | Documentation search index queries | Conditional (only when `searchDbPath` is set) |

The broadcast server is a no-op stub (`src/broadcast-mcp.ts`) -- real message
relay happens at the orchestrator level via SSE event interception. Workers call
`broadcast({ message })` with structured prefixes (`RENAMED:`, `DELETED:`,
`CONVENTION:`, `ACK:`, `SUGGESTION:`), and the orchestrator routes messages using
asymmetric hub-and-spoke rules. See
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

A global deny-all baseline protects unnamed agents. Each of the seven named
agents receives only the permissions it needs:

| Agent | edit | bash | webfetch | Role |
|---|---|---|---|---|
| `hem-explore` | deny | read-only | allow | Codebase exploration and analysis |
| `hem-group` | deny | read-only | deny | File grouping analysis |
| `hem-doc` | allow | read-only | allow | Documentation page generation |
| `hem-org` | allow | read-only + `rm` | allow | File organization and dedup |
| `hem-xref` | allow | read-only | allow | Cross-reference linking |
| `hem-arch` | allow | read-only | allow | Architecture overview generation |
| `hem-index` | allow | read-only | allow | Index page generation |
| (default) | deny | deny | deny | Unknown agents get nothing |

Read-only bash permits `cat`, `head`, `tail`, `grep`, `find`, `ls`, `wc`,
`file`, `tree`, `du`, `git status`, and `git diff` -- with a catch-all deny.
The organization agent additionally allows `rm` for executing arbiter DELETE
decisions. Both providers enforce identical permission decisions; see
[permission matrix](providers/permission-matrix.md) for the full reference
including enforcement differences between OpenCode (declarative) and Copilot
(imperative).

### Hub-and-spoke parallel communication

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
[cross-reference parallel orchestration](cross-references/parallel-orchestration.md).

### Dual-provider abstraction

Hem decouples agents from LLM backends via the `Provider` interface. Two
implementations exist (OpenCode and Copilot) with behavioral parity guarantees.
This allows Hem to support GitHub Copilot authentication in environments where
OpenCode OAuth is unavailable, and vice versa. The provider is selected at
startup based on the resolved model; agents never know which backend is active.
See [provider abstraction overview](providers/overview.md).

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
API key injection (`--api-key` flag), and free models via the OpenCode
catalog. Credentials are detected at startup via the OpenCode SDK; a first-run
interactive prompt guides new users through setup. User preferences (including
chosen model and agreement to free model data-retention terms) persist to
`~/.config/hem/preferences.json`; project-local model selection persists to
`.hem/config.json`.

Model resolution follows a precedence chain: `--model` CLI flag > project
config > user preferences > provider default. The `opencode` meta-provider adds
a layer where the `modelID` encodes a sub-provider (e.g.,
`github-copilot/opus-4.6`). See
[model resolution](authentication/model-resolution.md).

Free models from the Zen catalog carry data-retention classifications
(`zero-retention`, `may-train`, `unknown`), and the terminal UI displays
retention warnings before the user confirms. The catalog is cached for 24 hours
at `~/.config/hem/model-catalog-cache.json`. See
[free model catalog](authentication/free-model-catalog.md).

GitHub Copilot authentication checks three environment variables in order:
`COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`. See
[authentication overview](authentication/overview.md) and
[integration reference](authentication/integration-reference.md).

### Error handling and resilience

`AuthExpiredError` is the system-wide sentinel for credential failures. It
propagates through every layer -- session creation (`BaseAgent.createSession`),
prompt delivery, status polling, message reading, and all agent phases. Any
`AuthExpiredError` causes immediate pipeline abort. Auth errors are detected via
heuristic pattern matching on error codes, status fields, and message strings
(`src/auth.ts:548`). See
[troubleshooting](authentication/troubleshooting.md).

All other errors follow graceful degradation:

- **Single retry**: Failed exploration and documentation agents get one automatic
  retry (`src/orchestrator.ts`). Failed sub-agents in multi-agent mode are also
  retried once.
- **LLM fallback**: LLM grouping failure falls back to heuristics. Failed
  explorations log warnings but do not block documentation. Organization,
  cross-reference, architecture, and index failures are non-fatal (warnings
  only). Both architecture and index agents use empty fallback summaries for
  failed chunks in chunked mode.
- **SSE degradation**: If the SSE subscription for session tracking fails, the
  system falls back to poll-only mode. If SSE drops during parallel organization
  or cross-referencing, broadcasts are no longer relayed but workers still edit
  files independently (reciprocal links may be missing). See
  [session management](exploration-and-documentation/session-management.md#sse-subscription-and-graceful-degradation).
- **Git failure resilience**: If `git diff` fails (SHA unreachable after rebase
  or force push), the pipeline falls back to a full generation run with a
  warning. See [changelog management](incremental-generation/changelog-management.md).
- **Partial success**: If only some sub-agents succeed in multi-agent mode, the
  group is still marked as completed. Only total sub-agent failure marks a group
  as failed.
- **Exit codes**: 0 (all succeeded), 1 (partial failure), 2 (total failure or
  configuration error). See
  [CLI troubleshooting](cli-and-pipeline/troubleshooting.md).

### Caching strategy

Hem uses three distinct caches to avoid redundant work:

| Cache | Location | TTL / Invalidation | Purpose |
|---|---|---|---|
| Model catalog | `~/.config/hem/model-catalog-cache.json` | 24 hours (hardcoded) | Avoids refetching the free model catalog from the Zen API on every run |
| Grouping cache | `.hem/grouping-cache.json` | SHA-256 of `path:size` pairs | Skips LLM grouping when the file set has not changed. Note: content changes that do not alter file size do not invalidate the cache. |
| Search index | `.hem/search-index.db` | SHA-256 per doc + git-diff fast path | Tracks documentation content for incremental updates and agent queries |

The model catalog cache can be cleared by deleting the cache file to force a
fresh fetch. The grouping cache is keyed by file metadata only (not content),
which is a deliberate speed trade-off. See
[free model catalog](authentication/free-model-catalog.md),
[LLM grouping agent](discovery-and-grouping/llm-grouping-agent.md), and
[search index pipeline integration](search-index/pipeline-integration.md).

### Session tracking

The `SessionTracker` in `src/session.ts` provides centralized completion
monitoring with subagent awareness. It uses:

- **SSE events** for detecting child sessions (via `session.created` events with
  parent-child ID tracking, supporting nested descendants).
- **Poll-based completion detection** by checking whether session IDs have
  disappeared from the server's status map (250 ms interval).
- **Per-session deadlines**: 30-minute ceiling (`MAX_PROMPT_TIMEOUT_MS`),
  5-minute exploration timeout, 10-minute documentation timeout.
- **Subagent tracking**: A parent session is not resolved as "done" until both
  the parent and all its descendants have completed.

The tracker is shared across exploration, documentation, and post-processing
agents. See
[session management](exploration-and-documentation/session-management.md) and
[session tracker](agent-base-and-lifecycle/session-tracker.md).

### Terminal UI

The Ink-based terminal dashboard provides real-time feedback across all
pipeline phases, including per-group status with sub-agent progress tracking for
multi-agent mode. In non-TTY environments (CI, piped output), a `LogDashboard`
fallback emits structured log messages with event deduplication. State flows
unidirectionally from the orchestrator to the UI via callback-based updates
(`updateState()` partial merges). See
[progress dashboard](terminal-ui-and-progress/progress-dashboard.md).

### Timeouts

Several timeout thresholds govern pipeline behavior:

| Timeout | Duration | Source |
|---|---|---|
| Session ceiling | 30 minutes | `src/session.ts:28` |
| Exploration timeout | 5 minutes | `src/session.ts:32` |
| Documentation timeout | 10 minutes | `src/session.ts:36` |
| Git diff | 15 seconds | `src/changelog.ts:82` |
| Git rev-parse | 5 seconds | `src/changelog.ts:87` |
| Git status | 10 seconds | `src/changelog.ts:141` |
| Decision queue | 60 seconds | `src/decision-queue.ts:39` |

On large repositories, these timeouts may be exceeded. Git timeouts cause a
fallback to full generation; decision queue timeouts release queued operations
regardless of merge completion. No timeout exists for individual `provider.prompt()`
calls at the provider layer -- hangs rely on the session-level ceiling. See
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

### Local storage layout

All Hem-managed files outside the destination directory follow a predictable
layout:

| Path | Scope | Purpose |
|---|---|---|
| `~/.config/hem/preferences.json` | User-global | Model selection, free model terms agreement, last-used timestamp |
| `~/.config/hem/model-catalog-cache.json` | User-global | Cached free model catalog (24-hour TTL) |
| `.hem/config.json` | Per-project | Project-local model selection |
| `.hem/search-index.db` | Per-project | SQLite FTS5 search index |
| `.hem/grouping-cache.json` | Per-project | LLM grouping result cache |
| `{dest}/changelog.md` | Per-project | Git SHA tracking for incremental generation |

Preferences file corruption (e.g., partial write) is handled by returning `null`
on parse errors -- the system treats it as if no preferences exist. There is no
backup mechanism. See
[preferences and configuration](authentication/preferences-and-config.md).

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
`resolveOutputPath()` in `src/helpers/paths.ts` prevents path traversal attacks
via two-step validation (resolve + relative path check). The discovery module
excludes the destination directory from scanning to prevent recursive
documentation. See
[output management](terminal-ui-and-progress/output-management.md#path-traversal-prevention)
and [path validation](helpers/path-validation.md).

### Monitoring and debugging

Enable verbose logging with `--verbose` to see timestamped diagnostic output on
stderr covering auth detection, resource limits, session lifecycle, agent
progress, and scaling decisions. The verbose output includes resource snapshots
(`describeResourceLimits()` in `src/resources.ts:65`) showing free memory, CPU
count, and effective concurrency. Verbose callbacks are threaded through all
agents and the provider layer.

For diagnosing parallel organization issues, see the
[inter-agent communication troubleshooting guide](inter-agent-communication/troubleshooting.md).
For provider-specific issues, see
[provider troubleshooting](providers/troubleshooting.md).
For cross-reference issues, see
[cross-reference troubleshooting](cross-references/troubleshooting.md).

### Platform considerations

- **Node.js 20+** required (`engines` field in `package.json`).
- **`os.freemem()`** may report inaccurate available memory on Linux systems with
  aggressive filesystem caching, and in container environments (Docker, cgroups)
  where reported resources may not reflect actual limits.
- **`fs.watch`** reliability varies across platforms (Linux inotify, macOS
  FSEvents, Windows ReadDirectoryChangesW). The decision queue includes a
  60-second timeout fallback for environments where filesystem events are
  unreliable. Recursive watching via `fs.watch` requires Node.js 19+ on Linux.
  See [decision queue](inter-agent-communication/decision-queue.md).
- **Windows path normalization**: Forward-slash normalization is applied in
  `scopeToChangedFiles()` and changelog path processing. The `isPathWithin`
  helper uses forward-slash comparison which may not work correctly with Windows
  backslash paths in all cases. See [path validation](helpers/path-validation.md).
- **Encoding**: All file reads use `utf-8` encoding. Non-UTF-8 files (e.g.,
  UTF-16) may be misclassified as binary by the null-byte heuristic in
  `src/discovery.ts:65-84`. See
  [file discovery](discovery-and-grouping/file-discovery.md).
- **Symlinks**: `fast-glob` defaults to `followSymbolicLinks: true`. While
  `isPathWithin` guards against destination-overlap, recursive symlinks could
  cause extended scan times.

## Component index

### CLI and pipeline orchestration

- [Overview](cli-and-pipeline/overview.md) -- CLI commands, options, and pipeline overview
- [Pipeline phases](cli-and-pipeline/pipeline-phases.md) -- step-by-step phase sequence with data flow
- [Orchestrator](cli-and-pipeline/orchestrator.md) -- streaming pipeline, gate mechanism, retry, relevance scoring
- [Resource management](cli-and-pipeline/resource-management.md) -- concurrency control, multi-agent scaling, system requirements
- [Troubleshooting](cli-and-pipeline/troubleshooting.md) -- exit codes, auth expiration, worktree crash recovery
- [Integration reference](cli-and-pipeline/integration-reference.md) -- Commander.js, OpenCode SDK, p-limit, fast-glob, Node.js os

### Authentication

- [Overview](authentication/overview.md) -- multi-path auth flow, first-run prompt, auth subcommands
- [Model resolution](authentication/model-resolution.md) -- precedence chain from CLI flag to first-run prompt
- [Preferences and configuration](authentication/preferences-and-config.md) -- user preferences and project config persistence
- [Free model catalog](authentication/free-model-catalog.md) -- Zen catalog API, cache, data retention classification
- [Integration reference](authentication/integration-reference.md) -- OpenCode SDK, Ink, GitHub env vars, Node.js fetch
- [Troubleshooting](authentication/troubleshooting.md) -- error classes, auth expiry detection, common issues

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
- [Session management](exploration-and-documentation/session-management.md) -- SessionTracker, promptAndWait, subagent tracking
- [Merge utilities](exploration-and-documentation/merge-utils.md) -- parallel exploration result merging

### Incremental generation

- [Overview](incremental-generation/overview.md) -- run mode decision logic, data flow, and stale doc handling
- [Changelog management](incremental-generation/changelog-management.md) -- changelog format, git commands, SHA tracking
- [Diff scoping](incremental-generation/diff-scoping.md) -- `scopeToChangedFiles()`, path normalization
- [Integration reference](incremental-generation/integration-reference.md) -- Git CLI, execSync, fs/promises operational reference

### Inter-agent communication

- [Overview](inter-agent-communication/overview.md) -- parallel organization architecture
- [Organization agent](inter-agent-communication/organization-agent.md) -- single-agent and parallel modes
- [Arbiter agent](inter-agent-communication/arbiter-agent.md) -- coordinator for parallel workers
- [Broadcast MCP server](inter-agent-communication/broadcast-mcp-server.md) -- no-op stub with SSE relay
- [Message routing](inter-agent-communication/message-routing.md) -- asymmetric hub-and-spoke routing rules
- [Decision queue](inter-agent-communication/decision-queue.md) -- MERGE/DELETE race condition prevention
- [Troubleshooting](inter-agent-communication/troubleshooting.md) -- operational diagnostics

### Cross-reference linking

- [Overview](cross-references/overview.md) -- cross-reference insertion architecture
- [Message protocol](cross-references/message-protocol.md) -- broadcast message types and routing
- [Parallel orchestration](cross-references/parallel-orchestration.md) -- worker lifecycle, SSE relay, RECALL mechanism
- [Troubleshooting](cross-references/troubleshooting.md) -- diagnosing cross-reference issues

### Post-processing

- [Overview](post-processing/overview.md) -- architecture and index agent overview
- [Architecture agent](post-processing/architecture-agent.md) -- system-wide documentation synthesis
- [Index agent](post-processing/index-agent.md) -- AI-generated landing page with TOC placeholder
- [Operational reference](post-processing/operational-reference.md) -- chunking, concurrency, error handling

### LLM provider abstraction

- [Overview](providers/overview.md) -- Provider interface, dual implementations, selection logic
- [OpenCode provider](providers/opencode-provider.md) -- local server lifecycle, declarative permissions
- [Copilot provider](providers/copilot-provider.md) -- client SDK, imperative permissions
- [Permission matrix](providers/permission-matrix.md) -- per-agent permission reference for both providers
- [SSE events](providers/sse-events.md) -- event types, broadcast relay, child session tracking
- [Troubleshooting](providers/troubleshooting.md) -- provider startup, auth, and session issues

### Agent base and lifecycle

- [Overview](agent-base-and-lifecycle/overview.md) -- BaseAgent, Provider contract, session lifecycle
- [Base agent](agent-base-and-lifecycle/base-agent.md) -- abstract class with auth-error handling
- [Provider contract](agent-base-and-lifecycle/provider-contract.md) -- Provider interface and dual API surface
- [Session tracker](agent-base-and-lifecycle/session-tracker.md) -- polling, SSE, subagent awareness, timeouts

### Search index and MCP server

- [Overview](search-index/overview.md) -- architecture, integration surfaces, dual-mode access
- [Search index module](search-index/search-index-module.md) -- SQLite FTS5, upsert, hash comparison
- [MCP server](search-index/mcp-server.md) -- stdio tools, Zod schemas, read-only access
- [Pipeline integration](search-index/pipeline-integration.md) -- update pipeline, git-diff fast path, source-doc mappings
- [Troubleshooting](search-index/troubleshooting.md) -- database issues, indexing failures

### Terminal UI and progress

- [Overview](terminal-ui-and-progress/overview.md) -- dashboard architecture and output management
- [Progress dashboard](terminal-ui-and-progress/progress-dashboard.md) -- Ink components, auth prompts, LogDashboard fallback
- [Output management](terminal-ui-and-progress/output-management.md) -- path safety, TOC generation, cleanup
- [Shared types](terminal-ui-and-progress/shared-types.md) -- ProgressState, GroupStatus, ExplorationFindings
- [Integration reference](terminal-ui-and-progress/integration-reference.md) -- Ink, React, fast-glob, Node.js fs

### Shared helpers

- [Overview](helpers/shared-helpers-overview.md) -- barrel export, module organization
- [String transformations](helpers/string-transformations.md) -- toKebabCase, toSlug, dirToHeading, fileToTitle, acronym map
- [Path validation](helpers/path-validation.md) -- isPathWithin, resolveOutputPath, validateDestinationPath
- [LLM response parsing](helpers/llm-response-parsing.md) -- extractMarkdown, extractJSON, parseRelatedFiles
- [Time formatting](helpers/time-formatting.md) -- formatElapsed
