# Parallel Worker Coordination & Broadcast

How Hem coordinates multiple concurrent AI sessions to reorganize documentation
files safely and efficiently.

## Why parallel coordination exists

When Hem generates documentation, each file group produces its own set of
documentation files independently. These files often contain duplicates,
inconsistent naming, broken cross-references, and disjointed directory
structures. The organization pass cleans this up.

For small documentation sets (8 files or fewer), a single AI agent can review
and reorganize everything. For larger sets, a single agent would be too slow
and risk context window exhaustion. The parallel coordination layer splits the
work across multiple concurrent worker sessions, coordinated by a central
arbiter, with a broadcast messaging system for real-time communication.

## Architecture overview

The parallel coordination layer consists of four tightly coupled modules:

| Module | Role | Source |
|--------|------|--------|
| **OrganizationAgent** | Orchestrates the entire pass (single or parallel mode) | `src/agents/organization-agent.ts` |
| **ArbiterAgent** | Lightweight coordinator that issues DECISION directives | `src/agents/arbiter-agent.ts` |
| **Broadcast MCP Server** | Minimal MCP server exposing a `broadcast` tool to agents | `src/broadcast-mcp.ts` |
| **DecisionQueue** | Sequences MERGE/DELETE operations to prevent race conditions | `src/decision-queue.ts` |

### How the pieces fit together

```mermaid
sequenceDiagram
    participant Pipeline as Pipeline (orchestrator.ts)
    participant OrgAgent as OrganizationAgent
    participant SSE as SSE Event Stream
    participant Arbiter as ArbiterAgent Session
    participant W1 as Worker 1 Session
    participant W2 as Worker 2 Session
    participant MCP as Broadcast MCP Server
    participant DQ as DecisionQueue
    participant FS as Filesystem Watcher

    Pipeline->>OrgAgent: run(params)
    OrgAgent->>OrgAgent: files > 8? → runParallel()
    OrgAgent->>DQ: new DecisionQueue(destPath)
    OrgAgent->>DQ: start() (begins fs.watch)
    DQ->>FS: watch(destPath, { recursive: true })
    OrgAgent->>SSE: client.event.subscribe()
    OrgAgent->>Arbiter: create session + initial prompt (fire-and-forget)
    OrgAgent->>W1: create session + worker prompt
    OrgAgent->>W2: create session + worker prompt

    W1->>MCP: broadcast({ message: "SUGGESTION: ..." })
    MCP-->>W1: { status: "sent" }
    SSE-->>OrgAgent: message.part.updated (tool call detected)
    OrgAgent->>Arbiter: promptAsync(relay text)

    Arbiter->>MCP: broadcast({ message: "DECISION: @org-worker-1 MERGE ..." })
    MCP-->>Arbiter: { status: "sent" }
    SSE-->>OrgAgent: message.part.updated (DECISION detected)
    OrgAgent->>DQ: handleDecision(MERGE, target, text)
    DQ->>W1: relay(target, text) — immediate

    Arbiter->>MCP: broadcast({ message: "DECISION: @org-worker-2 DELETE ..." })
    SSE-->>OrgAgent: message.part.updated (DECISION detected)
    OrgAgent->>DQ: handleDecision(DELETE, target, text)
    DQ->>DQ: queue DELETE (pending MERGE read)

    FS-->>DQ: file change detected (merge target written)
    DQ->>W2: relay(target, text) — DELETE released

    W1-->>OrgAgent: promptAndWait resolves
    OrgAgent->>OrgAgent: killSession(W1)
    W2-->>OrgAgent: promptAndWait resolves
    OrgAgent->>OrgAgent: killSession(W2)

    OrgAgent->>Arbiter: wrapUp prompt
    Arbiter-->>OrgAgent: { status: "complete" }
    OrgAgent->>OrgAgent: killSession(Arbiter)
    OrgAgent->>DQ: stop()
```

## Key concepts

### Parallel threshold

The `PARALLEL_THRESHOLD` constant is set to **8 files**. The comparison uses
strict greater-than (`>`), meaning:

- **8 files or fewer**: Single-agent path (`runSingle`)
- **9 files or more**: Parallel path (`runParallel`)

The threshold exists because parallel coordination has overhead (arbiter
session, SSE relay, MCP server, filesystem watcher) that only pays off
with enough files to distribute.

### Worker concurrency

The number of parallel workers is computed as:

```
min(MAX_WORKERS, computeMaxConcurrency(), fileCount)
```

Where:
- `MAX_WORKERS = 4` is the hard ceiling
- `computeMaxConcurrency()` checks available system memory and CPU cores
  (see `src/resources.ts`)
- The arbiter session is excluded from this cap (it is lightweight)

### The `hem-org` agent identifier

All `promptAsync` and `promptAndWait` calls use `agent: "hem-org"` to route
prompts to the organization-specific agent configuration. This identifier is
registered in the OpenCode server's agent configuration, which is set up
during server creation in `src/orchestrator.ts`. The agent definition controls
the system prompt, model, tools, and permissions available to organization
sessions.

### Round-robin file distribution

Files are assigned to workers using a round-robin algorithm
(`assignFilesToWorkers` in `src/agents/organization-agent.ts:1022-1046`):

1. Files are sorted alphabetically
2. Dealt out in order: file 0 to worker 1, file 1 to worker 2, etc.
3. Wraps around when it reaches the last worker

This guarantees balanced workloads (no worker gets more than 1 extra file).
Because files are sorted first, files in the same directory tend to land on
**adjacent** workers (not the same worker), providing some directory locality
without guaranteeing it.

## Lifecycle of a parallel pass

The `runParallel` method follows a 13-step sequence:

1. **Compute concurrency** from resource limits (arbiter excluded)
2. **Track sessions** in Maps/Sets for routing
3. **Set up DecisionQueue** with filesystem watcher
4. **Start SSE relay** in background (non-blocking)
5. **Create arbiter session** (fire-and-forget prompt)
6. **Create N worker sessions** concurrently with `Promise.allSettled`
7. **Relay broadcasts** with targeted routing rules
8. **Kill completed workers** immediately (free resources)
9. **Check for auth errors** (first `AuthExpiredError` is rethrown)
10. **Wrap up arbiter** (non-fatal on failure)
11. **Await recall sessions** spawned during arbiter wrap-up
12. **Kill arbiter session**
13. **Cleanup** (stop DecisionQueue, close SSE stream)

The `finally` block ensures cleanup happens even if the parallel pass throws.

## Related documentation

- [Broadcast MCP Server](./broadcast-mcp-server.md) — How the broadcast tool
  works and why it returns a dummy response
- [Decision Queue](./decision-queue.md) — How MERGE/DELETE race conditions are
  prevented
- [Arbiter Agent](./arbiter-agent.md) — The coordinator's role and DECISION
  format
- [Organization Agent](./organization-agent.md) — SSE relay, message routing,
  and worker lifecycle
- [TSG: SSE Stream Disconnection](../tsgs/sse-stream-disconnection.md) —
  Diagnosing lost broadcasts
- [TSG: Decision Queue Timeouts](../tsgs/decision-queue-timeouts.md) —
  Handling timeout-related issues
- [TSG: Worker Session Failures](../tsgs/worker-session-failures.md) —
  Recovering from individual worker failures
