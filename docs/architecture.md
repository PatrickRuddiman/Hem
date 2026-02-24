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
        grouping["2. Grouping<br/>LLM semantic or heuristic fallback"]
        explore["3. Exploration<br/>Read-only agents discover questions,<br/>integrations, complexity signals"]
        docgen["4. Documentation<br/>Writing agents produce Markdown"]
        org["5. Organization<br/>Dedup, restructure, parallel workers"]
        xref["6. Cross-References<br/>Inter-document link injection"]
        arch["7. Architecture<br/>System-wide overview synthesis"]
        idx["8. Indexing<br/>AI index + procedural TOC"]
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
    end

    subgraph Storage["Local Storage"]
        prefs["~/.config/hem/preferences.json"]
        src["Source directory"]
        dest["Destination directory"]
    end

    parse --> auth
    auth --> discovery
    discovery --> grouping
    grouping --> explore
    explore --> docgen
    docgen --> org
    org --> xref
    xref --> arch
    arch --> idx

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
    hem_doc -.-> dest
    hem_org -.-> dest
```

For detailed component documentation, see:

- [File Discovery & Grouping](discovery-and-grouping/overview.md)
- [Exploration & Documentation](exploration-and-documentation/overview.md)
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

    subgraph Grouping
        fi --> heuristic["Heuristic grouping"]
        fi --> llmg["LLM grouping"]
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
        md --> org["OrganizationAgent"]
        org --> xref["CrossRefAgent"]
        xref --> arch["ArchitectureAgent"]
        arch --> index["IndexAgent"]
        index --> toc["Final docs site"]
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

## Pipeline phases

| Phase | Agent | LLM-driven | Source |
|---|---|---|---|
| 1. Discovery | -- | No | `src/discovery.ts` |
| 2. Grouping | `hem-group` | Yes (with fallback) | `src/grouping.ts`, `src/agents/grouping-agent.ts` |
| 3. Exploration | `hem-explore` | Yes | `src/agents/exploration-agent.ts` |
| 4. Documentation | `hem-doc` | Yes | `src/agents/documentation-agent.ts` |
| 5. Organization | `hem-org` | Yes | `src/agents/organization-agent.ts` |
| 6. Cross-references | `hem-xref` | Yes | `src/agents/crossref-agent.ts` |
| 7. Architecture | `hem-arch` | Yes | `src/agents/architecture-agent.ts` |
| 8. Indexing | `hem-arch` | Yes (with fallback) | `src/agents/index-agent.ts` |

Phases 3 and 4 run concurrently via the streaming gate mechanism. Phases 5--8
run sequentially, each reading the on-disk output of prior phases.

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

### Inter-agent communication

- [Overview](inter-agent-communication/overview.md) -- parallel organization architecture
- [Organization agent](inter-agent-communication/organization-agent.md) -- single-agent and parallel modes
- [Arbiter agent](inter-agent-communication/arbiter-agent.md) -- coordinator for parallel workers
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
