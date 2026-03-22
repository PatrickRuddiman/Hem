# Inter-Agent Communication & Broadcast

Hem's inter-agent communication layer enables parallel documentation organization
by coordinating multiple LLM-powered worker sessions through a centralized
arbiter, a broadcast relay, and a race-safe decision queue.

## Why this layer exists

When Hem generates documentation for a large project, it can produce many files
(often 10-30+). A single organization agent reviewing all files sequentially
becomes a bottleneck. The inter-agent communication layer splits this work
across up to 7 parallel workers (scaled by file count and system resources),
each responsible for a subset of files, while an arbiter agent coordinates
cross-subset issues like duplicate detection and link updates.

The core challenge is that parallel LLM agents cannot natively communicate with
each other. Each runs in its own OpenCode session (managed via the [SessionClient interface](../exploration-and-documentation/session-management.md#sessionclient-interface)) with no shared state. This
layer solves that by:

1. Providing a broadcast tool via MCP so agents can send messages
2. Intercepting those tool calls through the SSE event stream
3. Routing messages with targeted delivery rules
4. Sequencing filesystem-mutating decisions to prevent race conditions

## Architecture overview

```mermaid
sequenceDiagram
    participant W1 as Worker 1
    participant W2 as Worker 2
    participant MCP as Broadcast MCP<br/>(no-op stub)
    participant ORC as Orchestrator<br/>(SSE Relay)
    participant ARB as Arbiter
    participant DQ as DecisionQueue

    W1->>MCP: broadcast({ message: "SUGGESTION: ..." })
    MCP-->>W1: { status: "sent" }
    Note over ORC: SSE event detected:<br/>tool=hem-broadcast_broadcast
    ORC->>ARB: promptAsync("Message from org-worker-1: SUGGESTION: ...")

    ARB->>MCP: broadcast({ message: "DECISION: @org-worker-2 MERGE ..." })
    MCP-->>ARB: { status: "sent" }
    Note over ORC: SSE event detected
    ORC->>DQ: handleDecision(MERGE, target=W2)
    DQ->>ORC: relay immediately
    ORC->>W2: promptAsync("Message from arbiter: DECISION: ...")

    ARB->>MCP: broadcast({ message: "DECISION: @org-worker-2 DELETE ..." })
    MCP-->>ARB: { status: "sent" }
    ORC->>DQ: handleDecision(DELETE, target=W2)
    Note over DQ: DELETE queued —<br/>waiting for MERGE target file
    Note over DQ: fs.watch detects file written
    DQ->>ORC: release DELETE
    ORC->>W2: promptAsync("Message from arbiter: DECISION: ...")
```

## Key components

| Component | Source file | Role |
|-----------|------------|------|
| [Broadcast MCP Server](broadcast-mcp-server.md) | `src/broadcast-mcp.ts` | Stdio-based MCP tool stub that returns acknowledgements |
| [Organization Agent](organization-agent.md) | `src/agents/organization-agent.ts` | Orchestrates parallel workers, SSE relay, and routing |
| [Arbiter Agent](arbiter-agent.md) | `src/agents/arbiter-agent.ts` | Lightweight coordinator that issues DECISION directives |
| [Decision Queue](decision-queue.md) | `src/decision-queue.ts` | Sequences MERGE/DELETE operations with filesystem watching |
| [Message Routing](message-routing.md) | (within organization-agent.ts) | Asymmetric routing rules for worker and arbiter messages |
| [Index Agent](../post-processing/index-agent.md) | `src/agents/index-agent.ts` | Generates `index.md` with a `<!-- TOC -->` placeholder (runs after organization) |

## Parallel vs. single-agent mode

The `OrganizationAgent` automatically selects the execution mode based on file
count:

- **Single-agent mode** (8 or fewer files): One session reviews and reorganizes
  all files. No broadcast, arbiter, or decision queue is needed.
- **Parallel mode** (more than 8 files): Files are distributed across N workers
  (4 to 7, scaled by file count and constrained by system resources), coordinated
  by an arbiter via the broadcast relay. The worker count is computed as
  `min(MAX_WORKERS, computeOrgWorkers(fileCount), computeMaxConcurrency())`
  where `MAX_WORKERS = 7`. See [Organization Agent -- Concurrency Limits](organization-agent.md#concurrency-limits)
  for details.

The threshold of 8 (`PARALLEL_THRESHOLD`) was chosen empirically. Below this
count, a single LLM session can process all files within its context window
without losing coherence. Above it, splitting work yields faster completion
and avoids context window exhaustion.

See: `src/agents/organization-agent.ts:34`

## The `hem-org` agent identifier

All `promptAsync` and `promptAndWait` calls in this layer specify `agent: "hem-org"`.
These functions are defined in the [session management module](../exploration-and-documentation/session-management.md#promptandwait).
This refers to a custom OpenCode agent defined in the orchestrator's configuration
(see `src/orchestrator.ts`). OpenCode's
[agent system](https://opencode.ai/docs/agents/) allows registering named agents
with specific permissions, tool access, and system prompts. The `hem-org` agent
is configured with:

- Write permissions for the documentation destination directory
- Access to the `hem-broadcast` MCP server tools
- The edit and bash tools for file operations

This agent identifier is not a built-in OpenCode agent; it is registered
dynamically by Hem when the OpenCode server starts.

See: `src/orchestrator.ts` (agent definitions and permission overrides)

## Related documentation

- [Exploration & Documentation Generation](../exploration-and-documentation/overview.md) -- upstream pipeline that produces the files this layer organizes
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAndWait()`, `SessionTracker`, and SSE subscription used by this layer
- [File Discovery & Grouping](../discovery-and-grouping/overview.md) -- pipeline phase that produces `FileGroup` objects processed upstream
- [Cross-Reference Linking](../cross-references/overview.md) -- the cross-reference
  phase that mirrors this layer's parallel architecture with arbiter + workers
- [Provider Abstraction Layer](../providers/overview.md) -- the `Provider` interface
  and per-agent permission configuration used by this layer
- [Search Index](../search-index/overview.md) -- documentation search index that
  agents can query to discover existing coverage during organization
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- where the organization
  phase (step 10f) executes in the numbered pipeline sequence
- [Agent Base Class](../agent-base-and-lifecycle/overview.md) -- the `BaseAgent`
  class extended by `OrganizationAgent` and `ArbiterAgent`
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- terminal UI that displays the `organization` phase status
- [Output Management](../terminal-ui-and-progress/output-management.md) -- post-organization file scanning and cleanup
- [Troubleshooting](troubleshooting.md) -- operational debugging for the parallel organization pass
- [Incremental Generation](../incremental-generation/overview.md) -- how diff-scoping determines which files enter the documentation pipeline before this layer runs
- [Terminal UI Overview](../terminal-ui-and-progress/overview.md) -- the progress reporting layer that visualizes pipeline phases including organization
