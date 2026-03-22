# Message Protocol and Routing

The cross-reference phase uses a broadcast-based message protocol for
inter-agent communication during parallel mode. Workers and the arbiter
exchange structured messages through an SSE relay, following asymmetric
routing rules adapted from the [organization agent's message routing](../inter-agent-communication/message-routing.md).

## Why a message protocol is needed

When multiple workers edit different documentation files simultaneously, they
may create links that require reciprocal updates in files owned by other
workers. For example, worker 1 adds a link from `auth/overview.md` to
`api/endpoints.md`, but `api/endpoints.md` is owned by worker 2 and needs a
reciprocal link back. The message protocol enables:

1. Workers to report links they added
2. Workers to suggest cross-worker consistency fixes they cannot make
3. The arbiter to issue authoritative directives to specific workers
4. The arbiter to recall terminated workers for post-completion fixes

## The broadcast tool

Workers and the arbiter communicate by invoking the `hem-broadcast_broadcast`
MCP tool. This is the same tool used by the
[organization agent](../inter-agent-communication/broadcast-mcp-server.md) --
a stdio-based MCP server stub that immediately returns `{ status: "sent" }`.
The tool itself does not route messages; routing is handled entirely by the
SSE relay in the orchestrator.

The tool has a single parameter:

- `message` (string): The message content to broadcast

The tool name `hem-broadcast_broadcast` follows the MCP naming convention
`{mcp-server-name}_{tool-name}`. The constant is defined in the organization
agent and imported by the cross-ref agent.

See: `src/agents/organization-agent.ts:44` (constant definition),
`src/agents/crossref-agent.ts:24` (import)

## Message types

The cross-reference phase uses five message types. Unlike the organization
agent, there are no MERGE or DELETE operations -- cross-ref workers only add
links, so no [DecisionQueue](../inter-agent-communication/decision-queue.md)
is needed.

### LINK-ADDED

Sent by a worker after adding a cross-reference link.

```
LINK-ADDED: auth/overview.md -> api/endpoints.md (added reference to API endpoints)
```

**Purpose**: Informs the arbiter that a new link exists, enabling it to track
link topology and detect missing reciprocal links.

**Routing**: Worker -> arbiter only.

### SUGGESTION

Sent by a worker when it identifies a cross-worker link consistency issue it
cannot resolve (because the target file belongs to another worker).

```
SUGGESTION: auth/overview.md links to api/endpoints.md but api/endpoints.md does not link back
```

**Purpose**: Requests the arbiter evaluate the issue and issue a DECISION to
the appropriate worker.

**Routing**: Worker -> arbiter only.

### DECISION

Sent by the arbiter to direct a specific worker to take action.

```
DECISION: @xref-worker-2 ADD-LINK auth/overview.md -> api/endpoints.md
Add a link to api/endpoints.md in the Related Documentation section.
```

**Subtypes**:

| Subtype | Format | Meaning |
|---------|--------|---------|
| ADD-LINK | `DECISION: @worker ADD-LINK <file> -> <target>` | Add a reciprocal cross-reference link |
| UPDATE-LINK | `DECISION: @worker UPDATE-LINK <file>` | Update an existing link's text or location |
| Free-form | `DECISION: @worker <instructions>` | Execute arbitrary instructions |

**Routing**: Arbiter -> tagged worker(s) only. Must include `@xref-worker-N`
tag.

### ACK

Sent by a worker after executing a DECISION.

```
ACK: Added reciprocal link in auth/overview.md -> api/endpoints.md
```

**Purpose**: Confirms to the arbiter that the requested action was completed.
Workers only ACK when they actually edited files.

**Routing**: Worker -> arbiter only.

### RECALL

Sent by the arbiter during wrap-up when a terminated worker's files need
further changes.

```
RECALL: @xref-worker-2 Add a reciprocal link in auth/overview.md pointing back to api/endpoints.md
```

**Purpose**: Triggers the orchestrator to spawn a new session for the named
worker with the arbiter's fix instructions. The recalled worker receives its
original file assignment plus the instructions.

**Routing**: Intercepted by the orchestrator -- never relayed to any agent.

See: `src/agents/crossref-agent.ts:249-279` (RECALL interception)

## Routing rules

The cross-reference relay uses the same asymmetric hub-and-spoke topology as
the organization agent, with one key difference: there is no DecisionQueue.
All messages are relayed directly via `promptAsync`.

```mermaid
flowchart TD
    MSG["Broadcast detected in SSE stream"]
    IS_RECALL{"Starts with RECALL:?"}
    HANDLE_RECALL["Orchestrator intercepts:\nspawn recalled worker"]
    SENDER{"Sender is\nworker or arbiter?"}
    TO_ARB["Route to arbiter only"]
    HAS_TAGS{"Contains @xref-worker-N?"}
    ALL_WORKERS{"@all-workers present?"}
    TARGETED["Route to tagged\nworker(s) only"]
    BROADCAST_ALL["Route to all\nlive workers"]
    ADD_SUB["Include active subagents\nof each target"]
    FILTER["Exclude completed\nsessions and sender"]
    RELAY["Relay via promptAsync\n(fire-and-forget)"]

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
    ADD_SUB --> RELAY
```

### Rule 1: Worker broadcasts go to the arbiter only

When a worker calls `broadcast()`, the relay sends the message to the arbiter
session and no other session. The relay text is prefixed with the sender's
label: `"Message from xref-worker-1: ..."`.

Workers never see each other's broadcasts. This prevents conflicting actions,
information overload, and unauthorized cross-worker directives.

See: `src/agents/crossref-agent.ts:287-291`

### Rule 2: Arbiter broadcasts are tag-routed

When the arbiter calls `broadcast()`, routing depends on `@` tags:

| Pattern | Routing |
|---------|---------|
| `@xref-worker-2` | Only to xref-worker-2 |
| `@xref-worker-1 ... @xref-worker-3` | To workers 1 and 3 |
| `@all-workers` | To all live workers |
| No `@` tag | To all live workers (fallback) |

Tag extraction uses the regex `/@(xref-worker-\d+)/g`. If `@all-workers`
appears anywhere in the message, targeted tags are ignored.

See: `src/agents/crossref-agent.ts:293-316`

### Rule 3: RECALL messages are intercepted

Messages matching `RECALL: @xref-worker-N <instructions>` are **not relayed**
to any agent. The orchestrator intercepts them and spawns a new session.

The regex for RECALL detection: `/^RECALL:\s*@(xref-worker-\d+)\s+([\s\S]+)/i`

Additionally, RECALL messages are only intercepted when the sender is **not**
a worker (i.e., only the arbiter can issue RECALLs). This check uses
`!workerSessionIds.has(senderSessionId)`.

See: `src/agents/crossref-agent.ts:249-280`

## How the arbiter knows worker liveness

The arbiter has **no runtime visibility** into worker lifecycle. It does not
receive notifications when workers complete or are terminated. Instead:

1. The arbiter's initial prompt tells it that "workers are terminated
   immediately after they finish" (`src/agents/crossref-arbiter-agent.ts:170-172`)
2. The SSE relay filters out completed sessions when computing relay targets
   (`src/agents/crossref-agent.ts:300-305`)
3. If the arbiter sends a DECISION to a terminated worker, the relay simply
   finds no matching live session and the message is silently dropped

This means the arbiter may waste tokens composing DECISIONs for dead workers.
The RECALL mechanism exists specifically to handle this case -- during wrap-up,
the arbiter can recall terminated workers to apply remaining fixes.

## Subagent relay

LLM agents can spawn subagent sessions (child sessions) to delegate work. The
orchestrator tracks these via `session.created` SSE events. When a broadcast
is relayed to a target session, it is also sent to all active subagents of
that target. Nested subagents (child of a child) are tracked and mapped to
the root parent.

See: `src/agents/crossref-agent.ts:358-383` (subagent tracking),
`src/agents/crossref-agent.ts:319-328` (subagent relay)

## Delivery semantics

### Fire-and-forget

All relay calls use `promptAsync` and dispatch concurrently with
`void Promise.allSettled(relayPromises)`. The relay does not wait for targets
to process messages before continuing the SSE loop.

Implications:

- Delivery is **not strictly ordered** across targets
- Failed deliveries are **logged but not retried**
- Messages to sessions killed between target selection and relay are lost

See: `src/agents/crossref-agent.ts:330-353`

### Race condition window

There is a narrow window between a worker finishing and being marked as
completed where a message could arrive. The sequence is:

1. Worker's `provider.prompt()` returns (worker is done)
2. `completedSessions.add(sessionId)` marks it complete
3. `allSessions.delete(sessionId)` removes it from relay targets
4. `killSession()` aborts and deletes the session

If a broadcast arrives between steps 1 and 2, the relay may still attempt
delivery to the finishing worker. This is benign -- the message either arrives
(and the worker ignores it since it has already stopped) or `promptAsync`
fails (and the error is caught and logged).

## Differences from organization agent routing

| Aspect | Organization Agent | Cross-Ref Agent |
|--------|-------------------|-----------------|
| Worker tag prefix | `@org-worker-N` | `@xref-worker-N` |
| DecisionQueue | Yes (sequences MERGE/DELETE) | No (links only, no filesystem races) |
| DECISION routing | Through DecisionQueue then relay | Direct relay via `promptAsync` |
| Operations | MERGE, DELETE, RENAME, MOVE | ADD-LINK, UPDATE-LINK, free-form |
| RECALL | Supported | Supported (same mechanism) |

## Related documentation

- [Overview](overview.md) -- cross-reference phase architecture and execution modes
- [Parallel Orchestration](parallel-orchestration.md) -- session lifecycle and worker management
- [Troubleshooting](troubleshooting.md) -- debugging message delivery issues
- [Organization Agent Routing](../inter-agent-communication/message-routing.md) -- the routing pattern this adapts
- [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md) -- the MCP tool stub
- [Decision Queue](../inter-agent-communication/decision-queue.md) -- the sequencing layer used by the organization agent but not by cross-refs
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAsync`, `promptAndWait`, and SSE subscription used by the relay
- [OpenCode Provider](../providers/opencode-provider.md) -- SSE event streaming and MCP tool registration
- [Provider Troubleshooting](../providers/troubleshooting.md#sse-event-debugging) -- diagnosing SSE event delivery issues
