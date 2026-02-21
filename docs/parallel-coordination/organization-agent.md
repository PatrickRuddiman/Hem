# Organization Agent

How the orchestrator manages parallel worker sessions, relays broadcasts via
SSE, and controls the full lifecycle of a parallel organization pass.

## What it is

The `OrganizationAgent` (`src/agents/organization-agent.ts`) is the top-level
orchestrator for Hem's documentation organization pass. It decides whether to
run in single-agent or parallel mode, manages all OpenCode sessions (workers +
arbiter), intercepts broadcast messages via SSE events, routes them to the
correct targets, and handles cleanup when the pass completes or fails.

## Single-agent vs parallel mode

The `run()` method selects the execution mode based on file count:

| File count | Mode | Method |
|------------|------|--------|
| 1 -- 8 | Single agent | `runSingle()` |
| 9+ | Parallel workers + arbiter | `runParallel()` |

The comparison uses strict greater-than (`> PARALLEL_THRESHOLD`), so exactly
8 files uses the single-agent path. See
[Parallel Coordination Overview](./overview.md) for the rationale.

## SSE event subscription

The orchestrator subscribes to the OpenCode SSE event stream to intercept
broadcast tool calls and track subagent sessions.

### How the subscription works

```
const subscribeResult = await this.client.event.subscribe();
sseStream = subscribeResult.stream;
```

The `event.subscribe()` method returns an object with a `stream` property --
an async generator yielding event objects with `{ type, properties }` shape.
The orchestrator iterates this generator in a background loop started by
`startSseRelay()`, which runs concurrently with the worker sessions (it is
not awaited until cleanup).

### Event types processed

The relay loop processes two event types:

| Event type | Purpose |
|------------|---------|
| `message.part.updated` | Detect broadcast tool calls from agents |
| `session.created` | Track subagent sessions for broadcast routing |

All other event types are silently ignored.

### Broadcast tool call detection

When a `message.part.updated` event arrives, the relay loop checks:

1. The `part.type` is `"tool"`
2. The `part.tool` matches `BROADCAST_TOOL_NAME` (`"hem-broadcast_broadcast"`)
3. The `part.state.status` is `"running"` (tool call in progress)
4. The `part.sessionID` maps to a known session in `allSessions`

If all conditions match, the `part.state.input.message` is extracted and
routed according to the targeted routing rules below.

### What happens if the SSE stream disconnects

The SSE stream does not auto-reconnect. If the stream errors mid-relay
(`src/agents/organization-agent.ts:465-471`):

- The catch block logs a warning (if `sseLoopDone` is false)
- The relay loop exits
- No further broadcast messages are intercepted
- Workers continue operating but cannot communicate
- The pass completes (or fails) without broadcast coordination

This is a known limitation. Broadcasts sent during a disconnection are
permanently lost -- there is no message buffer or replay mechanism. See
[TSG: SSE Stream Disconnection](../tsgs/sse-stream-disconnection.md) for
diagnostic guidance.

## Targeted message routing

The relay implements asymmetric routing based on the sender's role:

```mermaid
flowchart TD
    A[Broadcast intercepted] --> B{Sender is worker?}
    B -->|Yes| C[Route to arbiter only]
    B -->|No| D{RECALL message?}
    D -->|Yes| E[Intercept: spawn recalled worker]
    D -->|No| F{Has @org-worker-N tags?}
    F -->|Yes and not @all-workers| G[Route to tagged workers only]
    F -->|No or @all-workers| H[Route to all live workers]
    C --> I{Is DECISION?}
    I -->|No| J[Direct promptAsync relay]
    I -->|Yes| K[Route through DecisionQueue]
    G --> I
    H --> J
```

### Worker to arbiter

All worker broadcasts are routed exclusively to the arbiter session. Workers
never receive messages from other workers directly. This is enforced by the
routing logic at `src/agents/organization-agent.ts:355-359`:

```
if (senderIsWorker) {
  // Worker -> always relay to arbiter only
  if (arbiterSessionId && !completedSessions.has(arbiterSessionId)) {
    relayTargets.push({ id: arbiterSessionId, label: "arbiter" });
  }
}
```

### Arbiter to workers

Arbiter broadcasts are parsed for `@org-worker-N` tags:

- **Specific tags present** (and no `@all-workers`): Route only to the
  tagged worker sessions
- **`@all-workers` or no tags**: Route to all live worker sessions

### DECISION routing through DecisionQueue

When the sender is the arbiter (not a worker), the intercepted message is
checked with `parseDecision()`. If it parses as a structured DECISION, it is
routed through the `DecisionQueue` for MERGE/DELETE sequencing instead of
being relayed directly. Non-DECISION messages from the arbiter bypass the
queue. See [Decision Queue](./decision-queue.md) for details.

### RECALL interception

Before any routing, the relay checks if the message matches the RECALL
pattern (`/^RECALL:\s*@(org-worker-\d+)\s+([\s\S]+)/i`). RECALL messages
are not relayed -- the orchestrator handles them by spawning a new session.
See [Arbiter Agent](./arbiter-agent.md) for RECALL details.

## Subagent session tracking

OpenCode sessions can spawn subagent sessions (child sessions that inherit
the parent's context). The relay loop tracks these via `session.created`
events (`src/agents/organization-agent.ts:439-463`):

### How tracking works

1. A `session.created` event fires with `{ session: { id, parentID } }`
2. If `parentID` is in `allSessions` (worker or arbiter), the child is
   recorded in `childSessions` (child ID -> parent ID)
3. If `parentID` is itself a tracked child (nested subagent), the mapping
   points to the root parent

### Do broadcasts reach subagents?

Yes. When computing relay targets, the loop iterates `childSessions` and
adds any active (non-completed) child sessions of each target:

```
for (const target of relayTargets) {
  for (const [childId, parentId] of childSessions) {
    if (parentId === target.id && !completedSessions.has(childId)) {
      subagentTargets.push({ id: childId, label: `${target.label}/subagent` });
    }
  }
}
relayTargets.push(...subagentTargets);
```

This ensures that if a worker spawns a subagent, broadcast messages relayed
to that worker also reach its subagent.

## Worker session lifecycle

### Creation and execution

Worker sessions are created concurrently in step 5 of `runParallel`:

1. Build worker prompt via `buildWorkerPrompt()`
2. Call `session.create({ title: "Hem: org-worker-N" })`
3. Register session in `allSessions` and `workerSessionIds`
4. Call `promptAndWait()` with `agent: "hem-org"` -- blocks until the worker
   completes

All worker promises run concurrently. `Promise.allSettled` is used (not
`Promise.all`) so individual worker failures do not abort other workers.

### Immediate termination on completion

When a worker's `promptAndWait` resolves:

1. Session is added to `completedSessions` (stops broadcast relay to it)
2. Session is removed from `allSessions`
3. `decisionQueue.releaseForWorker(label)` releases any queued decisions
   blocked on this worker
4. `killSession()` is called

### The `killSession` method

`killSession` (`src/agents/organization-agent.ts:631-651`) performs a
two-step best-effort shutdown:

1. **`session.abort()`** -- Attempts to abort any running work. Failure is
   silently ignored (the session may already be idle).
2. **`session.delete()`** -- Deletes the session. Failure is logged as a
   warning but not thrown.

This two-step approach ensures resources are freed even if the session is in
an unexpected state. The abort-then-delete pattern avoids leaving orphaned
sessions that consume provider API quota.

## Error handling

### `AuthExpiredError` special case

After all worker promises settle (`Promise.allSettled`), the results are
scanned for `AuthExpiredError`. The first such error found is rethrown
immediately (`src/agents/organization-agent.ts:571-578`). This is the only
error type that short-circuits the pipeline because:

- Auth expiry affects all sessions (the token is shared)
- Continuing with expired auth wastes time on guaranteed failures
- The error propagates up to the CLI for user intervention

### Non-auth worker failures

Other worker failures are logged but do not fail the pipeline. The
organization pass is best-effort: even if some workers fail, the successful
workers' changes are preserved. The pipeline discovers the final file set
by scanning the destination directory, not by collecting worker outputs.

## Cleanup in the `finally` block

The `finally` block (`src/agents/organization-agent.ts:612-624`) ensures
cleanup happens even if the parallel pass throws:

1. **Stop DecisionQueue** -- `decisionQueue.stop()` releases all remaining
   queued items and closes the filesystem watcher
2. **Stop SSE relay** -- Sets `sseLoopDone = true` and races the relay
   promise against a 1-second timeout to avoid hanging

The SSE relay uses a flag (`sseLoopDone`) rather than aborting the stream
directly. The stream will naturally close when the OpenCode server shuts
down, but the flag ensures the loop exits promptly if the stream is still
producing events.

## OpenCode SDK integration details

### `promptAsync` vs `promptAndWait`

| Method | Behavior | Used for |
|--------|----------|----------|
| `promptAsync` | Sends prompt, returns immediately | Arbiter initial prompt, broadcast relays |
| `promptAndWait` | Sends prompt, blocks until session completes | Worker execution, arbiter wrap-up |

`promptAsync` is appropriate for fire-and-forget scenarios where the caller
does not need the response. `promptAndWait` is used when the orchestrator
must wait for the session to finish before proceeding.

### Session monitoring

The orchestrator tracks sessions via Maps and Sets, not via OpenCode's
session status API. It knows a worker is done when `promptAndWait` resolves
for that worker's session. There is no polling of session status.

### Resource consumption

Each worker session and the arbiter session consume one OpenCode session
slot. The arbiter is excluded from the `MAX_WORKERS` cap because it is
lightweight (receives broadcasts, issues text directives, no tool calls
except broadcast). Worker count is further bounded by
`computeMaxConcurrency()` from `src/resources.ts` which checks system
memory and CPU availability.

### Stuck sessions

If `promptAndWait` never resolves for a worker, the parallel pass hangs.
There is no per-worker timeout at the orchestrator level -- the expectation
is that the OpenCode SDK or provider will eventually time out. If this
becomes an issue, a per-worker deadline could be added around the
`promptAndWait` call. See
[TSG: Worker Session Failures](../tsgs/worker-session-failures.md) for
diagnosis.

## Related pages

- [Parallel Coordination Overview](./overview.md) -- Architecture and
  lifecycle
- [Arbiter Agent](./arbiter-agent.md) -- DECISION formats and RECALL
- [Decision Queue](./decision-queue.md) -- MERGE/DELETE sequencing
- [Broadcast MCP Server](./broadcast-mcp-server.md) -- Tool registration
  and dummy response
- [TSG: SSE Stream Disconnection](../tsgs/sse-stream-disconnection.md) --
  Diagnosing lost broadcasts
- [TSG: Worker Session Failures](../tsgs/worker-session-failures.md) --
  Auth errors and stuck sessions
