# Session Infrastructure

The session infrastructure in `src/session.ts` provides shared utilities used by
both the ExplorationAgent and DocumentationAgent. It defines the `SessionClient`
interface, the centralized `SessionTracker` for poll-based completion detection,
the `promptAndWait()` async prompt helper, and JSON/Markdown extraction
utilities.

## Why this module exists

Hem runs many OpenCode sessions concurrently — one per file group during
exploration and documentation phases. The OpenCode SDK provides a low-level HTTP
API for session management, but Hem needs:

1. A **mockable interface** for testing without a live server.
2. A **centralized completion tracker** that efficiently monitors many sessions
   with a single poll loop rather than one poll per session.
3. A **fire-and-forget prompt helper** (`promptAndWait`) that abstracts the
   async prompt lifecycle.
4. **Response extraction utilities** that handle the unpredictable formatting
   of LLM output (JSON wrapped in commentary, Markdown with preamble text).

## SessionClient interface

The `SessionClient` interface at `session.ts:70-117` defines the minimal subset
of the OpenCode SDK client that agents need. It mirrors the `OpencodeClient` API
surface for:

- **Session management**: `session.create()`, `session.delete()`, `session.abort()`
- **Async prompting**: `session.promptAsync()` — fires a prompt without blocking
- **Status polling**: `session.status()` — returns a map of active session statuses
- **Message reading**: `session.messages()` — retrieves all messages from a session
- **SSE events**: `event.subscribe()` — subscribes to server-sent events

This interface makes it easy to mock the SDK in tests without importing the full
`@opencode-ai/sdk` package.

### SSE event subscription

The `event.subscribe()` method at `session.ts:110-117` returns an async
generator of `SseEvent` objects. In Hem's architecture, SSE events are consumed
by the orchestrator and the broadcast MCP system for inter-agent communication:

- The orchestrator subscribes to SSE events to intercept broadcast tool calls
    from organization workers (`src/broadcast-mcp.ts`).
- When an agent calls the `broadcast()` tool, the MCP server returns
    immediately, and the orchestrator detects the tool call in the SSE stream.
- The orchestrator then relays broadcast messages to peer agent sessions using
    `promptAsync()`.

The `SseEvent` type at `session.ts:125-128` is intentionally minimal — it only
needs `type` and `properties` fields to match `message.part.updated` and
`session.created` events.

### Relationship to the SDK

`SessionClient` is a **strict subset** of `OpencodeClient`. It only declares
methods Hem actually uses, which means:

- **SDK additions** do not break Hem — new methods are simply absent from the
  interface.
- **SDK signature changes** to any of the declared methods **will** break
  Hem at compile time, which is intentional — the interface acts as a compile-
  time compatibility check.
- The actual SDK client is created in `src/orchestrator.ts:36` via
  `createOpencode()` and passed to agents that accept `SessionClient`.

### Why event.subscribe() exists despite polling

The `event.subscribe()` method at `src/session.ts:110-117` returns an
`AsyncGenerator<SseEvent>` for real-time SSE streaming. The `SessionTracker`
does **not** use it — it uses polling. However, `event.subscribe()` is used by:

- The **Organization Agent** (`src/agents/organization-agent.ts`) for
  intercepting MCP broadcast messages between parallel workers.
- The **Arbiter Agent** system for routing `DECISION` directives to workers.

The SSE stream and the polling tracker serve different purposes: SSE provides
real-time message content for inter-agent communication, while polling provides
session lifecycle status for completion detection.

## SessionTracker: completion detection

The `SessionTracker` (created via `createSessionTracker()` at
`session.ts:190-329`) is a centralized mechanism for detecting when OpenCode
sessions have completed.

### How it works

The OpenCode server's `GET /session/status` endpoint returns a map of
**actively-processing** sessions. Completed sessions are removed from this map
entirely. The SessionTracker exploits this behavior:

- **Present in status map** = session is busy (still processing)
- **Absent from status map** = session has completed

The tracker runs a single poll loop that:

1. Calls `client.session.status()` every `POLL_INTERVAL_MS` (1000ms by default).
2. For each tracked session, checks if it has exceeded its deadline (timeout).
3. For sessions absent from the status map, resolves their promise as `"done"`.
4. For sessions still present as `"busy"` or `"retry"`, does nothing (waits).

### Session lifecycle state machine

```mermaid
stateDiagram-v2
    [*] --> Tracked: track(sessionId)
    Tracked --> Polling: poll loop running
    
    state Polling {
        [*] --> CheckTimeout
        CheckTimeout --> TimedOut: deadline exceeded
        CheckTimeout --> CheckStatus: within deadline
        CheckStatus --> Done: absent from status map
        CheckStatus --> BusyRetry: present as busy/retry
        BusyRetry --> CheckTimeout: next poll cycle
    }
    
    Done --> [*]: resolve("done")
    TimedOut --> [*]: resolve("timeout")
    
    Tracked --> AuthRejected: auth expiry detected
    AuthRejected --> [*]: reject(AuthExpiredError)
    
    Tracked --> StopResolved: stop() called
    StopResolved --> [*]: resolve("timeout")
```

### Why polling instead of SSE

This polling model was chosen over SSE event listening because:

1. **Simplicity**: A single `GET /session/status` call checks all sessions at
   once, whereas SSE-based tracking would require parsing individual events,
   maintaining per-session state machines, and handling reconnection logic.
2. **Reliability**: The status endpoint is a simple HTTP GET that returns the
   current truth. SSE streams can drop events, require reconnection handling,
   and introduce ordering issues.
3. **Resource efficiency**: One HTTP request per second for all sessions is
   cheaper than maintaining a persistent SSE connection per session.

### Polling interval and performance

The poll interval is set to `POLL_INTERVAL_MS = 1_000` (1 second) at
`session.ts:24`. This means one HTTP request per second regardless of how many
sessions are being tracked — the tracker makes a single `status()` call that
returns all active sessions.

**Performance with many concurrent sessions**: The polling approach scales well
because:

- Only one HTTP request per second total (not per session).
- The status response is a lightweight JSON map of session IDs to status objects.
- The tracker iterates the tracked set (Map) against the status map.

For typical Hem runs with 5-15 concurrent groups, the 1-second poll adds
negligible overhead. For very large codebases with 50+ groups, the poll
frequency can be adjusted via the `pollIntervalMs` option in
`createSessionTracker()`.

### Lazy poll loop lifecycle

The poll loop uses a lazy start/stop pattern to prevent resource leaks
(`session.ts:205-215`):

1. **startLoop()**: Called on the first `track()` call. If the loop is already
   running (interval handle exists), does nothing.
2. **stopLoop()**: Clears the interval handle and sets it to null.
3. **Auto-pause**: At the end of each `pollOnce()` cycle, if `tracked.size === 0`,
   the loop stops itself (`session.ts:292-294`).
4. **Restart**: The next `track()` call restarts the loop.

This ensures:
- No timer runs when no sessions are being tracked.
- The interval handle is properly cleaned up.
- There is no timer accumulation from repeated start/stop cycles.

### Session status types

The `SessionStatus` type at `src/session.ts:35-41` reports three states from
the OpenCode server:

| Type     | Meaning                                                      |
|----------|--------------------------------------------------------------|
| `idle`   | Session exists but is not currently processing               |
| `busy`   | Session is actively processing a prompt                      |
| `retry`  | Session is retrying after a transient failure                |

The `retry` status includes:
- `attempt`: The current retry attempt number (controlled by the OpenCode
  server, not Hem).
- `next`: Timestamp of the next retry attempt.

**Retry semantics**: Retries are managed by the **OpenCode server**, not by
Hem. The server automatically retries failed LLM calls with provider-specific
backoff. Hem's tracker simply observes the `retry` status and waits — it does
not influence the retry count or backoff timing. The `GenerationSession.retryCount`
in `src/types.ts:129` tracks Hem's own retry at the pipeline level (max 1
retry per group), which is separate from the server's internal retries.

### What happens when stop() is called

The `stop()` method at `session.ts:320-327`:

1. Stops the poll loop (clears the interval).
2. Iterates all remaining tracked sessions.
3. **Resolves** each one as `"timeout"` (not rejected).
4. Deletes them from the tracked map.

Sessions are resolved (not rejected) because timeout is a normal completion
path. The caller (`promptAndWait`) handles `"timeout"` by returning whatever
response parts are available, which may represent partial work.

## promptAndWait: the async prompt flow

The `promptAndWait()` function at `session.ts:351-417` is the primary interface
for sending prompts to OpenCode sessions. It coordinates multiple async
operations:

```mermaid
sequenceDiagram
    participant Agent as ExplorationAgent / DocumentationAgent
    participant PAW as promptAndWait()
    participant SDK as OpenCode Session API
    participant ST as SessionTracker

    Agent->>PAW: promptAndWait(client, sessionId, parts, options)
    PAW->>SDK: session.promptAsync(parts, agent)
    SDK-->>PAW: accepted (204 No Content)
    PAW->>ST: tracker.track(sessionId, label)
    Note over ST: Poll loop detects completion
    ST-->>PAW: "done" or "timeout"
    PAW->>SDK: session.messages(sessionId)
    SDK-->>PAW: message list
    PAW->>PAW: findLastAssistantMessage()
    PAW-->>Agent: MessagePart[]
```

### Step-by-step flow

1. **Fire prompt asynchronously**: Calls `session.promptAsync()` which sends the
   prompt without blocking. The server returns immediately (204 No Content).
2. **Register with tracker**: Calls `tracker.track(sessionId)` which returns a
   promise that resolves when the session completes or times out.
3. **Read messages**: After the tracker resolves, reads all messages from the
   session via `session.messages()`.
4. **Extract response**: Finds the last assistant message and returns its parts.

### Timeout behavior

The hard ceiling timeout is `MAX_PROMPT_TIMEOUT_MS = 30 * 60 * 1000` (30
minutes) at `session.ts:28`. When the timeout is reached:

- The tracker resolves the session as `"timeout"` (not rejected).
- `promptAndWait()` still reads whatever messages exist in the session.
- For the DocumentationAgent, any files already written to disk are preserved.
- For the ExplorationAgent, the response may be empty or partial, causing a
    parse failure.

The system does **not** automatically recover partial work from tool history.
The comment at `session.ts:406` notes: "No files recovered — return whatever
response parts exist (may be empty)."

**Timed-out sessions are leaked on the server side.** They continue consuming
resources until the server's own timeouts clean them up or the server is shut
down. The calling code (typically in `src/orchestrator.ts`) does not perform
post-timeout cleanup of the server session.

See the [Session Timeout TSG](../tsgs/session-timeout-and-completion.md) for
diagnosis steps.

## OpenCode SDK session API

Hem interacts with the OpenCode server through the `@opencode-ai/sdk` package.
Key session API endpoints used:

| SDK Method | Server Endpoint | Purpose |
|------------|----------------|---------|
| `session.create()` | `POST /session` | Create a new session |
| `session.promptAsync()` | `POST /session/:id/prompt_async` | Send prompt without blocking |
| `session.status()` | `GET /session/status` | Get active session statuses |
| `session.messages()` | `GET /session/:id/message` | Read all messages |
| `session.abort()` | `POST /session/:id/abort` | Abort a running session |
| `session.delete()` | `DELETE /session/:id` | Delete a session |
| `event.subscribe()` | `GET /event` | SSE event stream |

### How to monitor active sessions

Active OpenCode sessions and their status can be monitored by calling the
`GET /session/status` endpoint on the OpenCode server. This returns a JSON map:

```text
{
  "session-id-1": { "type": "busy" },
  "session-id-2": { "type": "retry", "attempt": 2 }
}
```

When running Hem with `--verbose`, the SessionTracker logs session transitions:

```text
[tracker] · Tracking "explore:my-group" (3 active)
[tracker] ✓ "explore:my-group" done (2 active, 45s)
[tracker] ✗ "doc:other-group" timed out (1 active, 30m 0s)
```

### OpenCode server configuration

The OpenCode server is started by `createOrchestrator()` in
`src/orchestrator.ts:117-263`. Configuration includes:

- **Port**: Dynamically allocated via `findFreePort()`.
- **Model**: Set from the resolved `ModelSelection` (provider/model format).
- **Permissions**: Global deny-all baseline with per-agent overrides.
- **MCP servers**: The `hem-broadcast` MCP server for inter-agent communication.

### What happens if the OpenCode server crashes

If the OpenCode server process crashes mid-session:

- All pending `session.status()` calls will fail with connection errors.
- The SessionTracker treats connection errors as transient (skips the poll
    cycle) unless they look like auth failures.
- If the server does not recover, sessions will eventually time out (30 minutes).
- The orchestrator's `shutdown()` function calls `server.close()`, but cannot
    recover an already-crashed server.
- Files written by the `hem-doc` agent before the crash are preserved on disk.

Session logs are stored by the OpenCode server in its internal data directory.
Access them by checking the OpenCode server's log output (stderr) or by querying
the `GET /session/:id/message` endpoint while the server is running.

## JSON and Markdown extraction

The session module provides helper functions for extracting structured content
from LLM responses.

### extractJSON()

Defined at `session.ts:524-557`. Tries three strategies in order:

1. **Fenced code block**: Extracts from `` ```json ... ``` `` fences.
2. **First brace/bracket**: Finds the first `{` or `[` and the last matching
   `}` or `]`.
3. **Entire string**: Returns the full input as-is.

See the [JSON Extraction TSG](../tsgs/json-extraction-and-parse-failures.md)
for failure modes.

### extractMarkdown()

Defined at `session.ts:481-507`. Concatenates all text parts and:

1. Strips wrapping `` ```markdown ... ``` `` fences.
2. Strips preamble text before the first `# ` heading (LLMs sometimes produce
   commentary like "Now I have a thorough understanding...").

**Multiple H1 handling**: The function searches for the **first** `# ` heading
and discards everything before it. If the LLM produces multiple H1 headings,
all subsequent H1s are preserved. Only the text before the first H1 is removed.
This means the output may contain multiple H1 headings, which is technically
valid but may not match the Google Markdown style guide's single-H1 convention.

### Other helpers

- `parseRelatedFiles()` at `session.ts:568-593`: Extracts file paths from a
    "Source Files" or "Related Files" section.
- `toSlug()` at `session.ts:601-608`: Converts headings to URL-friendly slugs.
- `extractConcepts()` at `session.ts:618-628`: Extracts backtick-quoted
    identifiers as concept names.

## Related pages

- [Overview](./overview.md) — high-level pipeline description
- [Exploration Agent](./exploration-agent.md) — uses promptAndWait + extractJSON
- [Documentation Agent](./documentation-agent.md) — uses promptAndWait
- [Data Pipeline & Architecture](./data-pipeline.md) — sequence diagrams
- [Shared Types](../shared-types.md) — data model definitions used by session utilities
- [OpenCode Session API Integration](../integrations/opencode-session-api.md)
- [Session Timeout TSG](../tsgs/session-timeout-and-completion.md)
- [JSON Extraction TSG](../tsgs/json-extraction-and-parse-failures.md)
- [Authentication Failures TSG](../tsgs/authentication-failures-during-sessions.md)
