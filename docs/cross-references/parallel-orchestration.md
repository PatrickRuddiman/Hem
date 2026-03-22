# Parallel Worker Orchestration

The `CrossRefAgent.runParallel()` method coordinates multiple concurrent async
processes: an SSE relay loop, an arbiter session, N worker sessions, and
dynamically spawned recall sessions. This page documents the complete
lifecycle, session state management, resource limits, and file assignment
strategy.

## Lifecycle overview

The parallel cross-reference pass proceeds through 12 steps:

```mermaid
sequenceDiagram
    participant ORC as CrossRefAgent<br/>(Orchestrator)
    participant SSE as SSE Relay Loop
    participant ARB as CrossRefArbiterAgent
    participant W1 as xref-worker-1
    participant W2 as xref-worker-2
    participant RW as Recalled Worker

    ORC->>ORC: 1. Compute worker count
    ORC->>ORC: 2. Initialize session tracking maps
    ORC->>SSE: 3. Start SSE relay (background)
    ORC->>ARB: 4. Create arbiter session (promptAsync)
    par Worker creation
        ORC->>W1: 5a. Create session + send prompt
        ORC->>W2: 5b. Create session + send prompt
    end

    W1->>SSE: broadcast(LINK-ADDED)
    SSE->>ARB: relay to arbiter
    W2->>SSE: broadcast(SUGGESTION)
    SSE->>ARB: relay to arbiter
    ARB->>SSE: broadcast(DECISION: @xref-worker-2)
    SSE->>W2: relay to worker 2

    W1->>ORC: 6a. Worker 1 completes
    ORC->>ORC: Kill worker 1 session
    W2->>ORC: 6b. Worker 2 completes
    ORC->>ORC: Kill worker 2 session

    ORC->>ORC: 7. Check for AuthExpiredError
    ORC->>ARB: 8. Send wrap-up prompt
    ARB->>SSE: broadcast(RECALL: @xref-worker-1)
    SSE->>ORC: Intercept RECALL
    ORC->>RW: 9. Spawn recalled worker
    RW->>ORC: Recall completes
    ORC->>ORC: 10. Kill arbiter session
    ORC->>ORC: 11. Log worker results
    ORC->>SSE: 12. Stop SSE relay
```

## Step-by-step walkthrough

### Step 1: Compute worker count

The effective worker count is determined by:

```
effectiveMaxWorkers = min(XREF_MAX_WORKERS, computeMaxConcurrency())
numWorkers = min(effectiveMaxWorkers, fileCount)
```

- `XREF_MAX_WORKERS` is hardcoded to 4 (the arbiter is excluded from this cap)
- [`computeMaxConcurrency()`](../cli-and-pipeline/resource-management.md#computemaxconcurrency) inspects system resources at runtime:
    - **Memory**: 1 session per 500 MB of free system memory (`os.freemem()`)
    - **CPU**: 1 session per CPU core (`os.cpus().length`)
    - **Floor**: minimum of 4 regardless of resources (cloud LLMs are not
      bottlenecked by local resources)
    - Formula: `max(4, min(memoryLimit, cpuLimit))`
- The `--concurrency` CLI flag can further limit this (clamped to the resource
  ceiling)

`os.freemem()` returns the amount of free system memory in bytes as reported
by the OS. This is a point-in-time snapshot -- if a preceding pipeline phase
left memory fragmented or partially consumed, the computed limit may be lower
than expected. In practice, the floor of 4 prevents excessive serialization
for cloud-hosted LLMs.

The memory footprint estimate of 500 MB per session (`BYTES_PER_SESSION`) is
a conservative heuristic. Cross-reference sessions are lighter than exploration
sessions because they primarily read and edit existing files rather than
generating new content. However, the same estimate is used across all phases
for simplicity.

See: `src/resources.ts:63-72` (computation), `src/agents/crossref-agent.ts:159-161` (usage)

### Step 2: Initialize session tracking

Four data structures track session state:

| Structure | Type | Purpose |
|-----------|------|---------|
| `allSessions` | `Map<string, string>` | sessionId -> label (live sessions only) |
| `workerSessionIds` | `Set<string>` | Worker session IDs (for routing: worker vs arbiter) |
| `completedSessions` | `Set<string>` | Sessions that finished (excluded from relay) |
| `childSessions` | `Map<string, string>` | childSessionId -> parentSessionId (subagent tracking) |

These maps must stay synchronized. The invariants are:

- A session in `completedSessions` is never in `allSessions`
- A session in `workerSessionIds` is always also in `allSessions` while live
- `childSessions` entries persist even after the parent completes (for
  nested subagent cleanup)

See: `src/agents/crossref-agent.ts:176-179`

### Step 3: Start SSE relay

The SSE relay runs as a background task (`startSseRelay()` is invoked without
`await`). It subscribes to the provider's event stream and processes two event
types:

- `message.part.updated` with `tool === "hem-broadcast_broadcast"` --
  broadcast interception and routing
- `session.created` -- subagent tracking

The relay continues until `sseLoopDone` is set to `true` during cleanup.

See: `src/agents/crossref-agent.ts:198-392`

### Step 4: Create arbiter session

The `CrossRefArbiterAgent` is instantiated and its `run()` method is called.
This creates a session and sends the initial prompt via `promptAsync`
(fire-and-forget). The arbiter then sits idle until it receives broadcasts
from workers.

The arbiter is a lightweight coordinator that:

- Receives all worker broadcasts via the SSE relay
- Evaluates SUGGESTION messages
- Issues DECISION directives to specific workers
- Does NOT edit files directly

See: `src/agents/crossref-arbiter-agent.ts:60-99`

### Step 5: Create worker sessions

All worker sessions are created and prompted concurrently using
`assignments.map(async ...)`. Each worker:

1. Receives a prompt with its assigned files and the full file list
2. Reads its assigned files
3. Adds cross-reference links using the edit tool
4. Broadcasts LINK-ADDED and SUGGESTION messages as needed
5. Executes any DECISION messages received from the arbiter
6. Stops when done

See: `src/agents/crossref-agent.ts:413-446`

### Step 6: Worker completion and session teardown

When a worker's `provider.prompt()` returns, the worker is immediately killed:

1. `completedSessions.add(sessionId)` -- marks it as complete
2. `allSessions.delete(sessionId)` -- removes it from relay targets
3. `killSession()` -- calls `provider.session.abort()` then
   `provider.session.delete()`

Session killing is best-effort. `abort()` may fail if the session is already
idle (this is expected and silently caught). `delete()` failures are logged
but not thrown.

See: `src/agents/crossref-agent.ts:439-445` (completion),
`src/agents/crossref-agent.ts:509-529` (killSession)

### Step 7: Auth error propagation

After `Promise.allSettled(workerPromises)`, the results are scanned for
`AuthExpiredError`. If any worker failed due to expired authentication, the
error is re-thrown to propagate up to the pipeline. Other failures are logged
but not thrown -- the pipeline continues with partial cross-references.

See: `src/agents/crossref-agent.ts:449-459`

### Step 8: Arbiter wrap-up

After all workers complete, the arbiter receives a final prompt asking it to
issue any remaining DECISIONs or output `{ "status": "complete" }`. This is
when the arbiter may issue RECALL directives for workers whose files need
further changes.

Wrap-up is intentionally **non-fatal**. If the arbiter fails, workers have
already made their edits and the pipeline continues.

See: `src/agents/crossref-arbiter-agent.ts:110-137`

### Step 9: Process recalls

RECALL messages broadcast by the arbiter during wrap-up are intercepted by
the SSE relay and added to `pendingRecalls[]`. After `wrapUp()` completes,
all pending recalls are awaited via `Promise.allSettled(pendingRecalls)`.

Each recalled worker:

1. Gets a new session with a focused prompt containing the original file
   assignment and the arbiter's fix instructions
2. Makes the requested edits
3. Is killed immediately after completion

Recall failures are caught and logged but do not fail the pipeline.

See: `src/agents/crossref-agent.ts:539-593` (runRecalledWorker),
`src/agents/crossref-agent.ts:464-470` (await pendingRecalls)

### How RECALL interacts with SSE relay timing

The SSE relay must still be running during arbiter wrap-up for RECALL
interception to work. This is guaranteed because:

1. The SSE relay runs in the background from step 3
2. `sseLoopDone` is only set in the `finally` block (step 12)
3. Steps 8-10 all execute inside the `try` block before `finally`

If a recall triggers further broadcasts (e.g., the recalled worker broadcasts
an ACK), these are processed normally by the still-active SSE relay. The relay
routes them to the arbiter (if still alive) or drops them (if the arbiter has
been killed in step 10).

### Steps 10-12: Cleanup

1. Kill the arbiter session (same abort + delete pattern)
2. Log results for each worker (success or failure message)
3. Set `sseLoopDone = true` and race the SSE relay promise against a 1-second
   timeout to prevent hanging

## Session state machine

```mermaid
stateDiagram-v2
    [*] --> Created: createSession()
    Created --> Active: provider.prompt() starts
    Active --> Completed: prompt returns
    Completed --> Killed: killSession()
    Killed --> [*]

    Active --> Failed: prompt throws
    Failed --> Killed: killSession()

    Killed --> Recalled: RECALL intercepted
    Recalled --> Active: New session created
    Recalled --> Killed: Recall completes
```

Key transitions:

- **Created -> Active**: When `provider.prompt()` is called
- **Active -> Completed**: When the prompt returns (worker finished its task)
- **Completed -> Killed**: Immediate -- `completedSessions.add()` then
  `killSession()`
- **Killed -> Recalled**: Only via arbiter RECALL. Creates a **new** session
  (different session ID) with the same file assignment
- **Failed -> Killed**: On non-auth errors, the session is still cleaned up

## File assignment strategy

The `assignXrefFilesToWorkers()` function distributes files using round-robin
over an alphabetically sorted list.

### Algorithm

1. Sort files alphabetically: `[...files].sort()`
2. Create N worker buckets (N = `min(maxWorkers, fileCount)`)
3. Deal files round-robin: file[i] goes to worker[i % N]

### Properties

- **Balanced workloads**: Each worker gets exactly `floor(fileCount / N)` or
  `ceil(fileCount / N)` files (difference is at most 1)
- **Partial directory locality**: Because files are sorted alphabetically,
  files in the same directory are adjacent in the sorted order. However,
  round-robin distributes adjacent files to *different* workers

### Directory locality trade-off

Consider 4 workers and these files:

```
auth/overview.md      -> worker 1
auth/setup.md         -> worker 2
api/endpoints.md      -> worker 3
api/reference.md      -> worker 4
pipeline/grouping.md  -> worker 1
pipeline/overview.md  -> worker 2
```

Files in the same directory (e.g., `auth/overview.md` and `auth/setup.md`)
land on different workers. This means cross-references within the same
directory **always require cross-worker coordination** via the arbiter.

This is a deliberate trade-off. Round-robin guarantees perfect balance at the
cost of locality. An alternative strategy (assign entire directories to
workers) would preserve locality but create highly unbalanced workloads when
directory sizes vary significantly.

See: `src/agents/crossref-agent.ts:852-876`

## Resource limits across pipeline phases

Each pipeline phase calls `computeMaxConcurrency()` independently. The
function reads `os.freemem()` and `os.cpus().length` at call time, so the
available resources reflect the current system state.

If a preceding phase left sessions running or memory consumed:

- The cross-reference phase will see less free memory
- The computed worker count may be lower
- The floor of 4 prevents complete serialization

To override the computed limit for testing or constrained environments, use
the `--concurrency` flag. The flag value is clamped to the resource ceiling,
so `--concurrency 1` forces fully serial execution.

See: `src/resources.ts:20-21` (--concurrency documentation),
`src/resources.ts:63-72` (computation)

## Related documentation

- [Overview](overview.md) -- cross-reference phase architecture and execution modes
- [Message Protocol](message-protocol.md) -- broadcast message types and routing rules
- [Troubleshooting](troubleshooting.md) -- debugging session and orchestration issues
- [Inter-Agent Communication Overview](../inter-agent-communication/overview.md) -- the organization agent's parallel architecture
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- the parallel pattern this mirrors
- [Resource Management](../cli-and-pipeline/resource-management.md) -- `computeMaxConcurrency()` details and platform considerations
- [Decision Queue](../inter-agent-communication/decision-queue.md) -- similar sequencing pattern used in the organization phase
- [Session Management](../exploration-and-documentation/session-management.md) -- `SessionTracker` and SSE subscription used by the relay loop
