# Message Routing

Message routing determines which agents receive broadcast messages during
parallel organization. The routing rules are asymmetric: workers and the
arbiter follow different delivery paths. All routing logic lives in the SSE
relay loop within [`OrganizationAgent.runParallel()`](organization-agent.md#parallel-mode).

## Why asymmetric routing

The parallel organization architecture uses a hub-and-spoke topology, not
peer-to-peer:

- **Workers** are specialists that own disjoint file subsets. They have no
  authority to direct other workers.
- **The arbiter** is the sole coordinator. It evaluates cross-subset issues
  and issues authoritative DECISION directives.

If workers could message each other directly, they might issue conflicting
instructions or duplicate work. Funneling all worker broadcasts through the
arbiter ensures centralized coordination.

## Routing rules

```mermaid
flowchart TD
    MSG["Broadcast message detected<br/>in SSE stream"]
    IS_RECALL{"Message starts<br/>with RECALL:?"}
    HANDLE_RECALL["Orchestrator intercepts:<br/>spawn recalled worker"]
    SENDER{"Sender is<br/>worker or arbiter?"}
    TO_ARB["Route to arbiter only"]
    HAS_TAGS{"Message contains<br/>@org-worker-N tags?"}
    ALL_WORKERS{"@all-workers<br/>in message?"}
    TARGETED["Route to tagged<br/>worker(s) only"]
    BROADCAST_ALL["Route to all<br/>live workers"]
    ADD_SUB["Add active subagents<br/>of each target"]
    FILTER["Exclude completed<br/>sessions and sender"]
    IS_DECISION{"Parsed as<br/>DECISION?"}
    QUEUE["Route through<br/>DecisionQueue"]
    DIRECT["Relay directly via<br/>promptAsync"]

    MSG --> IS_RECALL
    IS_RECALL -- Yes --> HANDLE_RECALL
    IS_RECALL -- No --> SENDER
    SENDER -- Worker --> TO_ARB
    SENDER -- Arbiter --> HAS_TAGS
    HAS_TAGS -- Yes --> ALL_WORKERS
    ALL_WORKERS -- Yes --> BROADCAST_ALL
    ALL_WORKERS -- No --> TARGETED
    HAS_TAGS -- No --> BROADCAST_ALL
    TO_ARB --> FILTER
    TARGETED --> FILTER
    BROADCAST_ALL --> FILTER
    FILTER --> ADD_SUB
    ADD_SUB --> IS_DECISION
    IS_DECISION -- Yes --> QUEUE
    IS_DECISION -- No --> DIRECT
```

### Rule 1: Worker broadcasts go to the arbiter only

When a worker calls [`broadcast()`](broadcast-mcp-server.md), the message is relayed to the arbiter
session and no other session. The relay text is prefixed with the sender's
label:

```
Message from org-worker-1: SUGGESTION: auth/api-keys.md and api/auth.md look like duplicates
```

Workers never see each other's broadcasts. This prevents:

- Conflicting actions from multiple workers responding to the same issue
- Information overload (workers receiving irrelevant broadcasts about other
  subsets)
- Unauthorized cross-worker directives

See: `src/agents/organization-agent.ts:355-359`

### Rule 2: Arbiter broadcasts are tag-routed

When the arbiter calls [`broadcast()`](broadcast-mcp-server.md), the routing depends on `@` tags in the
message:

| Message pattern | Routing |
|----------------|---------|
| `DECISION: @org-worker-2 ...` | Only to org-worker-2 |
| `DECISION: @org-worker-1 ... @org-worker-3 ...` | To org-worker-1 and org-worker-3 |
| `DECISION: @all-workers ...` | To all live workers |
| No `@` tag | To all live workers (fallback) |

Tag extraction uses the regex `/@(org-worker-\d+)/g` to find all worker
references. If `@all-workers` appears anywhere in the message, the targeted
tags are ignored and the message goes to all live workers.

See: `src/agents/organization-agent.ts:361-384`

### Rule 3: RECALL messages are intercepted

Messages matching `RECALL: @org-worker-N <instructions>` are **not relayed**
to any agent. The orchestrator intercepts them and spawns a new session for the
recalled worker. See [Arbiter Agent: RECALL mechanism](arbiter-agent.md#recall-mechanism).

See: `src/agents/organization-agent.ts:317-347`

## Subagent relay

OpenCode agents can spawn subagents (child sessions) to delegate work. The
orchestrator tracks these via `session.created` SSE events (see [SessionTracker](../exploration-and-documentation/session-management.md#sessiontracker) for how child sessions are detected):

```
session.created → { session: { id: "child-123", parentID: "worker-456" } }
```

If `parentID` matches a known session in `allSessions`, the child is added to
the `childSessions` map. Nested subagents (child of a child) are also tracked,
mapped to the root parent.

When a broadcast is relayed to a target session, the relay also sends the
message to all active subagents of that target. This ensures that if a worker
has delegated work to a subagent, the subagent also receives relevant messages
(e.g., a DECISION from the arbiter).

See: `src/agents/organization-agent.ts:388-396` (subagent relay) and
`src/agents/organization-agent.ts:439-463` (subagent tracking)

## SSE event schema

The relay processes events from `client.event.subscribe()`. Relevant event
shapes:

### Broadcast detection (`message.part.updated`)

```typescript
{
  type: "message.part.updated",
  properties: {
    part: {
      type: "tool",
      sessionID: "sender-session-id",
      tool: "hem-broadcast_broadcast",
      state: {
        status: "running",
        input: { message: "SUGGESTION: ..." }
      }
    }
  }
}
```

The relay triggers on `status: "running"` (not `"completed"`) to minimize
latency -- the message content is available in `input` at this point.

### Subagent tracking (`session.created`)

```typescript
{
  type: "session.created",
  properties: {
    session: {
      id: "child-session-id",
      parentID: "parent-session-id"
    }
  }
}
```

## DECISION routing through the queue

After computing relay targets, the relay checks whether the message is a
DECISION from the arbiter (non-worker sender). If [`parseDecision(message)`](decision-queue.md#decision-message-parsing)
returns a result, the message is routed through the
[DecisionQueue](decision-queue.md) for sequencing:

```
DECISION detected → decisionQueue.handleDecision(action, target, relayText)
```

Non-DECISION messages (RENAMED, DELETED, CONVENTION, ACK, SUGGESTION, and
arbiter freeform messages that are not parseable as DECISIONs) are relayed
directly via `promptAsync`.

See: `src/agents/organization-agent.ts:401-432`

## Delivery semantics

### Fire-and-forget

All relay calls use `promptAsync` (fire-and-forget, see [session management](../exploration-and-documentation/session-management.md#promptandwait)). The relay does not wait
for the target agent to process the message before continuing the SSE loop.
`Promise.allSettled` is used to dispatch all relay calls concurrently without
blocking.

This means:

- **Delivery is not ordered** across different targets. If the arbiter sends
  two messages in quick succession to different workers, they may arrive in
  any order.
- **Delivery to the same target is approximately ordered** because
  `promptAsync` calls are dispatched sequentially within each relay batch, but
  there is no strict guarantee if the SSE loop processes events faster than
  the API delivers them.
- **Failed deliveries are logged but not retried.** If `promptAsync` throws
  (e.g., session was killed between target selection and relay), the error is
  caught and logged. The message is lost.

### Completed session filtering

Before computing relay targets, the relay checks `completedSessions`. Sessions
that have finished are excluded from all delivery. This prevents sending
messages to sessions that no longer exist (which would cause API errors).

### Sender exclusion

The sender session is always excluded from relay targets, preventing echo loops.

## Stream error handling

The SSE stream can error when the OpenCode server shuts down or on network
issues. The relay wraps the `for await` loop in a try/catch:

- If `sseLoopDone` is `true` (cleanup in progress), the error is silently
  ignored -- this is expected during shutdown.
- Otherwise, the error is logged with a warning prefix.

After the main execution completes, the cleanup code sets `sseLoopDone = true`
and races the SSE relay promise against a 1-second timeout:

```typescript
await Promise.race([
  sseRelayPromise,
  new Promise<void>((resolve) => setTimeout(resolve, 1000)),
]);
```

This ensures cleanup does not hang indefinitely if the SSE stream does not
close promptly.

See: `src/agents/organization-agent.ts:465-471` (error handling) and
`src/agents/organization-agent.ts:620-624` (shutdown race)

## Related documentation

- [Overview](overview.md) -- architecture context and sequence diagram
- [Broadcast MCP Server](broadcast-mcp-server.md) -- how broadcast tool calls originate
- [Decision Queue](decision-queue.md) -- how DECISION messages are sequenced
- [Arbiter Agent](arbiter-agent.md) -- the coordinator that issues DECISIONs
- [Organization Agent](organization-agent.md) -- the orchestrator containing the relay loop
- [Troubleshooting](troubleshooting.md#sse-relay-issues) -- debugging delivery problems
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAsync`, SSE subscription, and the `SseEvent` interface shared with the `SessionTracker`
- [SSE Events and Broadcast Relay](../providers/sse-events.md) -- provider-level
  SSE event types that the relay loop consumes
- [Cross-Reference Overview](../cross-references/overview.md) -- analogous
  parallel worker coordination pattern used for cross-reference linking
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- terminal UI that displays the `organization` phase status during relay activity
- [Output Management](../terminal-ui-and-progress/output-management.md) -- destination directory where agents write files referenced in MERGE/DELETE decisions
