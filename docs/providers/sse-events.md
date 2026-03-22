# SSE Events and Broadcast Relay

## What it is

The SSE (Server-Sent Events) event system is the real-time communication backbone
between providers and agents. It enables agents to monitor session lifecycle events
(idle, error, created) and intercept inter-agent broadcast messages. The broadcast
relay system is built on top of SSE events, allowing agents to send messages to
peer sessions through MCP tool calls that are intercepted and routed by the
orchestrator.

## Why it exists

Several agents in Hem run parallel worker sessions that need to coordinate:

- **OrganizationAgent** runs multiple workers that consolidate, merge, and delete
  documentation files. Workers broadcast file renames, deletions, and structural
  conventions to each other.
- **CrossRefAgent** runs parallel workers that insert cross-references. Workers
  broadcast link additions and suggestions; an arbiter sends DECISION directives.

Without SSE events, these agents would have no way to observe when sessions
complete, detect errors, or relay broadcast messages between peer sessions.

## The `SseEvent` type

The `SseEvent` interface is defined in `src/session.ts:133-136` and re-exported
from `src/providers/types.ts:22`. The [Session Tracker](../agent-base-and-lifecycle/session-tracker.md)
consumes these events directly for subagent parent-child tracking:

```ts
interface SseEvent {
  type: string;
  properties: Record<string, unknown>;
}
```

This is intentionally minimal. The `type` field identifies the event kind, and
`properties` carries event-specific data. Both providers normalize their internal
event formats to match this interface.

## Event types

Four event types flow through the SSE stream:

### `session.idle`

Emitted when a session finishes processing a prompt and returns to idle state.

```
{
  type: "session.idle",
  properties: { sessionID: "<session-id>" }
}
```

**Used by**: `prompt()` in both providers to detect prompt completion. The prompt
method loops over SSE events until it sees `session.idle` for the target session.

### `session.error`

Emitted when a session encounters an error during prompt processing.

```
{
  type: "session.error",
  properties: {
    sessionID: "<session-id>",
    error: "<error message or object>"
  }
}
```

**Used by**: `prompt()` in both providers to detect and throw errors. The
OpenCode provider extracts `properties.error` and throws; the Copilot provider
rejects the pending promise with the error message.

### `session.created`

Emitted when a child session is spawned by the SDK.

```
{
  type: "session.created",
  properties: {
    session: { id: "<session-id>", parentID: "<parent-id>" | undefined }
  }
}
```

**Used by**: OrganizationAgent and CrossRefAgent to track child sessions spawned
during multi-worker execution. This enables the orchestrator to clean up all
sessions, including those created dynamically.

### `message.part.updated`

Emitted when a tool call is in progress, specifically used for broadcast detection.

```
{
  type: "message.part.updated",
  properties: {
    part: {
      type: "tool",
      sessionID: "<session-id>",
      tool: "hem-broadcast_broadcast",
      state: {
        status: "running",
        input: { message: "<broadcast message text>" }
      }
    }
  }
}
```

**Used by**: OrganizationAgent and CrossRefAgent to detect broadcast tool calls.
When an agent calls the `hem-broadcast` MCP tool, the SSE stream produces this
event. The orchestrator intercepts it, extracts the message, and relays it to
peer sessions using `session.promptAsync()`.

## How SSE events are produced

### OpenCode provider

The OpenCode SDK produces SSE events natively through its `GET /event` endpoint.
The provider subscribes to this stream via `client.event.subscribe()` and casts
the SDK's `Event` type to `SseEvent` (they share the same shape):

```
event.subscribe(options) → client.event.subscribe(options) → SSE stream
```

All four event types (`session.idle`, `session.error`, `session.created`,
`message.part.updated`) are produced by the SDK. The `message.part.updated`
event for broadcast calls is emitted automatically when the LLM invokes the
`hem-broadcast_broadcast` MCP tool.

The SSE subscription uses an `AbortController` for cleanup. The `prompt()` method
calls `controller.abort()` in its `finally` block to terminate the subscription.

### Copilot provider

The Copilot SDK does not have a built-in global SSE event stream. The provider
implements a custom emitter pattern:

```mermaid
flowchart LR
    subgraph "Event Sources"
        SL["session.on('session.idle')"]
        SE["session.on('session.error')"]
        CL["client.on('session.created')"]
        HK["onPreToolUse hook"]
    end

    subgraph "Central Emitter"
        EM["_emit(event)"]
        EH["_eventHandlers Set"]
    end

    subgraph "Subscribers"
        S1["Generator 1\n(OrganizationAgent)"]
        S2["Generator 2\n(CrossRefAgent)"]
    end

    SL --> EM
    SE --> EM
    CL --> EM
    HK --> EM
    EM --> EH
    EH --> S1
    EH --> S2
```

Each `event.subscribe()` call creates a new async generator backed by:
- A `handler` function added to `_eventHandlers`
- An `eventQueue` array for buffered events
- A `waiting` promise resolver for blocking when the queue is empty
- A `stopped` flag for termination

Events are fanned out to all active handlers via `_emit()`. Generators yield
events from their queue and block when empty.

**Cleanup**: Each generator registers a `cleanupFn` in `_sseCleanupHandlers`.
During `cleanup()`, the provider calls all cleanup functions, which set
`stopped = true`, remove handlers, and resolve any pending promises. This
ensures no generator hangs after provider shutdown.

## The broadcast relay flow

The broadcast relay is a multi-system interaction that differs between providers
in its interception mechanism but produces identical downstream behavior.

```mermaid
sequenceDiagram
    participant W1 as Worker Session 1
    participant MCP as hem-broadcast MCP
    participant Provider
    participant SSE as SSE Stream
    participant Orch as Orchestrator
    participant W2 as Worker Session 2

    W1->>MCP: broadcast({ message: "RENAMED: old.md → new.md" })
    MCP-->>W1: { status: "sent" }

    Note over Provider: OpenCode: native SSE event<br/>Copilot: onPreToolUse hook

    Provider->>SSE: message.part.updated event
    SSE->>Orch: Event with tool="hem-broadcast_broadcast"
    Orch->>Orch: Extract message from event
    Orch->>W2: session.promptAsync("BROADCAST: RENAMED: old.md → new.md")
```

### Step-by-step

1. **Agent calls broadcast**: A worker agent invokes the `broadcast` MCP tool
   with a structured message (e.g., `RENAMED: old.md -> new.md`).

2. **MCP server responds immediately**: The `hem-broadcast` MCP server
   (`src/broadcast-mcp.ts`) returns `{ status: "sent", message }` without
   doing any relay. This satisfies the tool call so the agent can continue.

3. **Provider intercepts the call**:
    - **OpenCode**: The SDK automatically emits a `message.part.updated` SSE
      event when any tool call runs, including MCP tools. No special handling
      is needed.
    - **Copilot**: The `onPreToolUse` hook detects `toolName === "broadcast"`,
      extracts the message, and calls `this._emit()` with a synthetic
      `message.part.updated` event that matches the OpenCode event format.

4. **Orchestrator receives the event**: The consuming agent (OrganizationAgent
   or CrossRefAgent) iterates the SSE stream via `provider.event.subscribe()`,
   detects the broadcast tool call by checking `part.tool === "hem-broadcast_broadcast"`,
   and extracts the message from `part.state.input.message`.

5. **Message is relayed**: The orchestrator sends the message to all peer
   sessions (excluding the sender and completed sessions) using
   `provider.session.promptAsync()`, which fires the prompt without waiting
   for completion.

### Broadcast message protocol

Broadcast messages use structured prefixes for routing and semantics:

| Prefix | Meaning | Used By |
|---|---|---|
| `RENAMED:` | File was renamed | Organization workers |
| `DELETED:` | File was deleted | Organization workers |
| `CONVENTION:` | Structural convention agreed upon | Organization workers |
| `ACK:` | Acknowledgement of a broadcast | All workers |
| `SUGGESTION:` | Proposed change for consideration | CrossRef workers |
| `LINK-ADDED:` | Cross-reference link was added | CrossRef workers |
| `DECISION:` | Arbiter directive (must follow) | Arbiter agents |
| `RECALL:` | Request to respawn a completed worker | CrossRef arbiter |

The MCP tool description at `src/broadcast-mcp.ts:33-36` documents the expected
prefixes. This is a convention -- the provider layer does not enforce it.

## `prompt()` vs `session.promptAsync()`: when to use each

The `Provider` interface exposes two prompting methods with distinct semantics:

### `prompt(sessionId, text, options?)` (high-level)

- **Behavior**: Sends a prompt and **waits** for the LLM to finish. Returns
  the assistant's text response.
- **Used by**: Most agents for standard prompt-response interactions.
- **Internally**: Uses `promptAsync()` + SSE wait + message fetch (OpenCode)
  or `session.send()` + event wait + `getMessages()` (Copilot).

### `session.promptAsync(options)` (low-level)

- **Behavior**: Fires a prompt and returns **immediately** without waiting
  for completion.
- **Returns**: `{ data?: void; error?: unknown }` -- only indicates whether
  the prompt was accepted, not whether it completed.
- **Used by**: OrganizationAgent and CrossRefAgent for broadcast relay scenarios
  where:
    - Messages must be sent to multiple peer sessions concurrently.
    - The sender does not need to wait for each recipient to finish.
    - Completion is monitored externally via the SSE event stream.

The distinction is documented in `src/providers/types.ts:119-121`:
"`promptAsync` is for OrganizationAgent and CrossRefAgent broadcast relay
scenarios where waiting for completion is handled externally."

## Memory and cleanup considerations

### SSE stream lifecycle

- **OpenCode**: Uses `AbortController` to terminate subscriptions. The `finally`
  block in `prompt()` calls `controller.abort()`. For long-running SSE
  subscriptions (used by OrganizationAgent), the caller is responsible for
  termination.
- **Copilot**: Explicit cleanup handlers in `_sseCleanupHandlers` set
  `stopped = true` and resolve pending promises. The `cleanup()` method
  iterates all handlers to ensure no generator hangs.

### Avoiding memory leaks

If an SSE subscriber is not properly cleaned up:
- **OpenCode**: The `AbortController.abort()` call terminates the underlying
  HTTP connection and stops event delivery.
- **Copilot**: The cleanup handler removes the handler from `_eventHandlers`
  and terminates the generator. Without cleanup, handlers accumulate in the
  set, and queued events are never garbage-collected.

The Copilot provider's `cleanup()` method at `src/providers/copilot.ts:695-700`
explicitly clears all SSE cleanup handlers before destroying sessions, ensuring
no dangling generators survive provider shutdown.

## Related documentation

- [Provider Abstraction Overview](./overview.md) -- Architecture and interface design
- [OpenCode Provider](./opencode-provider.md) -- Native SSE event production
- [Copilot Provider](./copilot-provider.md) -- Custom emitter implementation
- [Per-Agent Permission Matrix](./permission-matrix.md) -- What agents can do
- [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md) --
  MCP server implementation details
- [Troubleshooting](./troubleshooting.md) -- SSE and broadcast debugging
- [Session Tracker](../agent-base-and-lifecycle/session-tracker.md) -- consumes
  `session.created` SSE events for parent-child session tracking
- [Message Routing](../inter-agent-communication/message-routing.md) -- routing
  rules for broadcast messages detected via `message.part.updated` events
- [Cross-Reference Overview](../cross-references/overview.md) -- another consumer
  of the SSE broadcast relay for parallel cross-reference coordination
