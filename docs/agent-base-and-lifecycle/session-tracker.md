# Session Lifecycle and Tracker

## What It Is

The session lifecycle module (`src/session.ts`) provides the shared
infrastructure that all agents use to communicate with the OpenCode server. It
defines:

- **`SessionTracker`** -- a centralized completion tracker that monitors
  multiple concurrent sessions via polling and SSE, with subagent (child
  session) awareness.
- **`promptAndWait()`** -- a helper that coordinates the four-step async prompt
  flow: fire prompt, track completion, read messages, extract response.
- **`SessionClient`** -- a minimal interface over the OpenCode SDK client,
  easy to mock in tests.
- **`SseEvent`** and **`MessagePart`** -- shared types consumed across the
  codebase.

## Why It Exists

The OpenCode server operates asynchronously: prompts are fired without blocking,
and the server processes them in the background. To determine when a session has
finished, callers must poll the server's status endpoint or subscribe to SSE
events. The `SessionTracker` centralizes this polling into a single loop shared
by all concurrent sessions, rather than having each agent implement its own
polling logic.

Additionally, the OpenCode server can spawn child sessions (subagents) during
prompt processing. Without tracking these children, a parent session might
appear "done" while its subagents are still running. The tracker's SSE
subscription solves this by building a parent-child tree at runtime.

## Session Lifecycle State Machine

A session transitions through the following states from the tracker's
perspective:

```mermaid
stateDiagram-v2
    [*] --> Created: provider.createSession()
    Created --> PromptSent: promptAsync() or prompt()
    PromptSent --> Tracked: tracker.track(sessionId)

    state Tracked {
        [*] --> Busy: session in status map
        Busy --> Busy: pollOnce() — still in map
        Busy --> ChildTracking: SSE session.created (child spawned)
        ChildTracking --> ChildTracking: parent or children still in map
        ChildTracking --> ParentAndChildrenDone: parent AND all children absent
        Busy --> SessionAbsent: session absent from map (no children)
    }

    Tracked --> Done: "done" resolved
    Tracked --> TimedOut: now >= deadline
    Tracked --> Rejected: AuthExpiredError detected

    Done --> [*]
    TimedOut --> [*]
    Rejected --> [*]
```

### How the Tracker Detects Session Completion

The OpenCode server's `GET /session/status` endpoint returns a map of
`{ [sessionID: string]: SessionStatus }` where `SessionStatus.type` is
`"idle"`, `"busy"`, or `"retry"`. The critical insight is that **completed
sessions are removed entirely from this map**. The tracker exploits this
behavior:

- **Present in map** = session is actively processing (busy, idle between
  turns, or retrying).
- **Absent from map** = session has completed.

The tracker calls `session.status()` once per poll interval. For each tracked
session, it checks:

1. Has the deadline been exceeded? If so, resolve as `"timeout"`.
2. Is the session absent from the status map? If so, check children.
3. Are all descendant sessions also absent? If so, resolve as `"done"`.

This design means the tracker never receives an explicit "completed" signal --
it infers completion from absence. This is robust because it handles any form
of completion (success, error, crash) uniformly.

### What Happens When the OpenCode Server Crashes Mid-Session

If the OpenCode server process crashes, the `session.status()` call will fail
with a connection error. The tracker handles this gracefully:

- If the error triggers `isAuthExpired()`, all tracked sessions are rejected
  with `AuthExpiredError` and the poll loop stops.
- For all other errors (including connection failures), the tracker logs a
  warning and **skips that poll cycle**. The session continues to be tracked,
  and the next poll cycle will try again.
- If the server remains down, sessions will eventually hit their timeout
  deadline and resolve as `"timeout"`.

Sessions are not automatically recoverable after a server crash. The tracked
promises will either time out or be rejected by an auth error. The pipeline's
top-level error handler in the [orchestrator](../cli-and-pipeline/orchestrator.md) decides how to surface this to the
user. See [CLI Troubleshooting](../cli-and-pipeline/troubleshooting.md) for exit
code semantics and auth expiration handling.

## Subagent Parent-Child Tracking

The tracker builds a dynamic parent-child tree at runtime using SSE events.
This tree ensures that parent sessions are not resolved as "done" until all
their descendants have also completed.

```mermaid
flowchart TD
    A[SSE event: session.created] --> B{Extract childId and parentId}
    B --> C{parentId is a tracked session?}
    C -->|yes| D[Map childId → parentId in childToRoot]
    D --> E[Add childId to parent's children set]
    C -->|no| F{parentId is a known child?}
    F -->|yes| G[Trace to root via childToRoot]
    G --> H[Map childId → rootId]
    H --> I[Add childId to root's children set]
    F -->|no| J[Ignore — not related to tracked sessions]
```

### How It Works

1. The tracker subscribes to the SSE stream immediately on construction
   (before any `track()` call) to catch child sessions from the very first
   prompt.

2. For each `session.created` event, it extracts `childId` and `parentId`
   from `event.properties.session`.

3. **Direct child**: If `parentId` is a directly tracked session, the child
   is mapped to the parent in `childToRoot` and added to the parent's
   `children` set.

4. **Nested descendant**: If `parentId` is itself a known child (exists in
   `childToRoot`), the tracker traces to the root tracked session and
   registers the new child there. This handles chains of arbitrary depth
   (e.g., a subagent spawning its own subagent).

5. During polling, `allChildrenDone()` checks whether every entry in a
   parent's `children` set is absent from the status map. The parent only
   resolves as `"done"` when both it and all descendants have completed.

### What Happens When the SSE Subscription Fails

The SSE subscription is fire-and-forget. If `event.subscribe()` throws or the
stream errors mid-run:

- The catch block at `src/session.ts:278-282` logs a warning (if `verbose` is
  set) and exits the SSE loop.
- The tracker continues operating in **poll-only mode** with no child tracking.
- In degraded mode, the `children` set for every tracked session stays empty.
  This means `allChildrenDone()` always returns `true`, so parent sessions
  resolve as "done" as soon as they themselves disappear from the status map --
  **even if their children are still running**.

This is an intentional trade-off. The alternative (failing the entire pipeline
on SSE errors) would be worse. In practice, child sessions spawned by tracked
parents will still complete independently; the only consequence is that the
pipeline may proceed to the next phase slightly before all subagent work
finishes.

**Debugging SSE issues**: Enable verbose logging by passing a `verbose`
callback to `createSessionTracker()`. The tracker logs SSE subscription errors
with the prefix `[tracker] ⚠ SSE subscription error (degrading to poll-only)`.
For raw SSE event inspection, use the provider-level verbose logging -- the
OpenCode provider logs all SDK interactions when verbose mode is enabled.

There is no automatic reconnection if the SSE stream disconnects transiently.
The subscription is a single `for await` loop over the async generator. Once
the generator terminates (via error or normal completion), the tracker does
not attempt to re-subscribe. Reconnection logic would need to be added at the
provider level to handle transient disconnections.

## Timeout Values and Tuning

The module defines three timeout constants:

| Constant | Value | Purpose |
|---|---|---|
| `POLL_INTERVAL_MS` | 250 ms | How often the tracker polls `session.status()` |
| `MAX_PROMPT_TIMEOUT_MS` | 30 minutes | Hard ceiling for any session |
| `EXPLORATION_TIMEOUT_MS` | 5 minutes | Tighter timeout for exploration sessions |
| `DOCUMENTATION_TIMEOUT_MS` | 10 minutes | Timeout for documentation generation sessions |

### Why These Values

- **250 ms poll interval**: Balances responsiveness against HTTP request volume.
  With 20 concurrent sessions, this produces ~80 requests/second to the local
  OpenCode server, which is well within its capacity. Lower intervals (100 ms)
  would improve completion detection latency but increase server load. Higher
  intervals (1000 ms) would reduce load but add up to 1 second of latency per
  session completion.

- **30-minute ceiling**: The absolute maximum. Any session running longer than
  30 minutes is almost certainly hung. This prevents the pipeline from blocking
  indefinitely on a stuck LLM session.

- **5-minute exploration timeout**: Exploration sessions typically complete in
  2-3 minutes. A 5-minute timeout surfaces hangs 25 minutes earlier than the
  default ceiling, allowing the pipeline to fail fast and retry or skip.

- **10-minute documentation timeout**: Documentation generation is more complex
  than exploration (the agent writes files, runs tools, and may make multiple
  edits). A 10-minute timeout surfaces hangs 20 minutes earlier than the
  ceiling while giving complex sessions enough room.

### How to Tune

The poll interval and timeout ceiling can be overridden via
`createSessionTracker()` options:

```ts
createSessionTracker(client, {
  pollIntervalMs: 500,    // slower polling
  maxTimeoutMs: 15 * 60 * 1000,  // 15-minute ceiling
});
```

The per-session timeout constants (`EXPLORATION_TIMEOUT_MS`,
`DOCUMENTATION_TIMEOUT_MS`) are compile-time values. To change them, modify
the constants in `src/session.ts:30-36` and rebuild. There is no runtime or
CLI flag to override them.

**Trade-offs when tuning**:

- **Lower poll interval**: Faster completion detection, more HTTP requests.
  Could cause performance issues with many concurrent sessions on constrained
  systems.
- **Higher poll interval**: Fewer HTTP requests, slower completion detection.
  Acceptable for long-running sessions where a few seconds of latency is
  insignificant.
- **Lower timeout**: Surfaces hangs faster, but risks terminating legitimate
  long-running sessions prematurely.
- **Higher timeout**: Gives sessions more time, but delays hang detection and
  pipeline recovery.

## Concurrent Poll Handling

The tracker uses `setInterval()` for its poll loop (`src/session.ts:294`).
Node.js `setInterval` does **not** wait for the previous invocation to
complete before scheduling the next one. If a single `pollOnce()` call takes
longer than the poll interval (e.g., the OpenCode server is slow to respond),
multiple poll invocations can overlap.

### Is This a Problem?

In practice, this is unlikely to cause issues:

1. **`pollOnce()` is idempotent**: Each poll reads the status map and resolves
   sessions that have completed. If two polls run concurrently and both see
   the same completed session, only the first one will find it in the `tracked`
   map (the second will skip it because it was already deleted).

2. **`tracked.delete()`** is synchronous: JavaScript is single-threaded, so
   the `for...of` loop and `tracked.delete()` calls within a single
   `pollOnce()` invocation are atomic with respect to each other.

3. **The risk is wasted work, not incorrect behavior**: An overlapping poll
   might make an unnecessary HTTP request, but it will not resolve a session
   twice or produce incorrect results.

However, if the OpenCode server consistently takes longer than 250 ms to
respond to status requests (e.g., under heavy load with many sessions), the
overlapping polls could accumulate and put additional pressure on the server.
In such cases, increasing `pollIntervalMs` or switching to a `setTimeout`-based
chain (where each poll schedules the next only after completing) would be
advisable. The current implementation prioritizes simplicity over this edge
case.

## The `promptAndWait()` Helper

The `promptAndWait()` function (`src/session.ts:469-535`) coordinates the
complete async prompt flow:

```mermaid
sequenceDiagram
    participant Caller
    participant pAW as promptAndWait()
    participant Client as SessionClient
    participant Tracker as SessionTracker

    Caller->>pAW: promptAndWait(client, sessionId, parts, options)
    pAW->>Client: session.promptAsync(sessionId, parts)
    Client-->>pAW: Accepted (or AuthExpiredError)
    pAW->>Tracker: track(sessionId, label)
    Note over Tracker: Poll loop monitors completion
    Tracker-->>pAW: "done" or "timeout"
    pAW->>Client: session.messages(sessionId)
    Client-->>pAW: Message array
    pAW->>pAW: Find last assistant message
    pAW-->>Caller: MessagePart[]
```

### Step-by-Step

1. **Fire prompt** -- calls `session.promptAsync()` which sends the message
   to the server without blocking. If the server rejects the prompt (e.g.,
   auth error), the function throws immediately.

2. **Track completion** -- registers the session with the `SessionTracker` and
   awaits the returned promise. The tracker resolves it as `"done"` when the
   session disappears from the status map, or `"timeout"` when the deadline
   is exceeded.

3. **Read messages** -- calls `readSessionMessages()` to fetch all messages
   from the completed session. Auth errors at this stage are also detected and
   thrown.

4. **Extract response** -- finds the last message with `role === "assistant"`
   and returns its `parts` array. If no assistant message is found, returns an
   empty array.

On timeout, `promptAndWait()` does **not** throw. It returns whatever response
parts exist (which may be empty or partial). The caller decides how to handle
timeouts.

## SessionClient Interface

The `SessionClient` interface (`src/session.ts:78-125`) mirrors the subset of
the OpenCode SDK client needed for session lifecycle management. It exists so
that tests can provide mock implementations without importing the full SDK.

| Method | Purpose |
|---|---|
| `session.create()` | Create a new session |
| `session.promptAsync()` | Fire a prompt without blocking |
| `session.status()` | Poll session statuses |
| `session.messages()` | Read messages from a completed session |
| `session.abort()` | Abort an in-progress session |
| `session.delete()` | Delete/destroy a session |
| `event.subscribe()` | Subscribe to the SSE event stream |

The `SessionClient` is not instantiated directly. The [orchestrator](../cli-and-pipeline/orchestrator.md) creates an
OpenCode SDK client via `createOpencode()` from `@opencode-ai/sdk`, which
returns a client object that satisfies this interface. See the
[Provider Abstraction Layer](../providers/overview.md) for how the client is
created and managed.

### Relationship to the `Provider` Interface

The `SessionClient` interface and the `Provider` interface
(`src/providers/types.ts`) have overlapping method signatures (both define
`session.promptAsync`, `session.abort`, `session.delete`, and
`event.subscribe`). The key difference:

- **`SessionClient`** is consumed by `createSessionTracker()` and
  `promptAndWait()` -- the low-level session infrastructure.
- **`Provider`** is consumed by agents -- the high-level abstraction.

In practice, provider implementations internally use a `SessionClient`-shaped
object (the SDK client) and expose it through the `Provider` interface. The
`Provider.session` and `Provider.event` properties delegate to the underlying
client.

## MessagePart Type

The `MessagePart` interface (`src/session.ts:56-69`) represents a single part
of an LLM response message:

| Field | Type | Present On | Purpose |
|---|---|---|---|
| `type` | `string` | All parts | Part type: `"text"`, `"tool"`, `"patch"` |
| `text` | `string?` | `"text"` parts | The LLM's textual response |
| `files` | `string[]?` | `"patch"` parts | File paths the edit tool touched |
| `tool` | `string?` | `"tool"` parts | Name of the tool invoked |
| `state` | `{status?, input?, output?}?` | `"tool"` parts | Tool call state |

The type is intentionally loose to avoid coupling to every SDK part variant.
Callers inspect `type` to narrow. The exploration agent filters for
`type === "text"` to extract JSON findings. The documentation agent discards
the response entirely (it writes files directly via the edit tool). The
[LLM response parsing helpers](../helpers/llm-response-parsing.md) import
`MessagePart` from this module to implement `extractMarkdown()` and other
extraction utilities.

## Monitoring Active Sessions

To monitor which sessions are currently active on the OpenCode server during
a pipeline run:

1. **Verbose logging**: Pass a `verbose` callback to `createSessionTracker()`.
   The tracker logs session tracking, completion, and timeout events with the
   `[tracker]` prefix.

2. **Status polling**: The tracker's internal `pollOnce()` calls
   `session.status()`, which returns the full status map. The verbose callback
   logs the active session count with each completion event.

3. **Provider-level logging**: Enable the `verbose` option in `ProviderConfig`
   to get lower-level logging from the provider implementation, including
   prompt dispatch, SSE events, and session lifecycle operations.

There is no external dashboard or monitoring UI for active sessions. The
terminal UI dashboard (see
[Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md))
shows per-group progress status, but not individual session IDs.

## Related documentation

- [Overview](./overview.md) -- How BaseAgent, Provider, and SessionTracker fit
  together
- [BaseAgent Class](./base-agent.md) -- How agents create sessions with
  auth-error handling
- [Provider Contract](./provider-contract.md) -- The interface that providers
  implement
- [SSE Events and Broadcast Relay](../providers/sse-events.md) -- Event types
  consumed by the tracker
- [Session Management (Exploration)](../exploration-and-documentation/session-management.md) --
  How exploration and documentation agents consume sessions
- [Authentication Overview](../authentication/overview.md) -- How auth errors
  are detected and propagated
- [Organization Agent](../inter-agent-communication/organization-agent.md) --
  Primary consumer of low-level session and event APIs
- [Resource Management](../cli-and-pipeline/resource-management.md) -- concurrency
  limits that determine how many sessions the tracker monitors simultaneously
- [Orchestrator](../cli-and-pipeline/orchestrator.md) -- top-level pipeline
  error handler that surfaces tracker timeouts and auth errors to the user
- [CLI Troubleshooting](../cli-and-pipeline/troubleshooting.md) -- exit codes
  and auth expiry propagation path that starts from the tracker
- [Time Formatting](../helpers/time-formatting.md) -- `formatElapsedCompact`
  in `session.ts` and the equivalent `formatElapsed` helper used for elapsed
  time display
- [Cross-Reference Linking](../cross-references/overview.md) -- Another consumer of
  low-level session APIs for parallel worker coordination
