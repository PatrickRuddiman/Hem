# Session Management

The session management module (`src/session.ts`) provides shared infrastructure for communicating with the OpenCode server. It defines the `SessionClient` interface, the centralized `SessionTracker` for monitoring session completion, and the `promptAndWait()` helper for sending prompts. These components are used internally by the [Provider abstraction](../providers/overview.md) -- agents do not call them directly. The [Decision Queue](../inter-agent-communication/decision-queue.md) relies on worker completion events from this module to release blocked DELETEs.

## Current usage status

The session management infrastructure in `src/session.ts` occupies an important but indirect role in the codebase:

- **Types imported at runtime**: `SessionClient`, `MessagePart`, and `SseEvent` are imported by `src/providers/types.ts` and `src/helpers/parsing.ts`.
- **Functions not imported at runtime**: `createSessionTracker` and `promptAndWait` are **not imported by any file in `src/`**. They are exported but unused at the application level. The Provider abstraction (`src/providers/types.ts:78`) has internalized session tracking and prompt dispatch, making these functions legacy infrastructure.
- **Helper functions relocated**: `extractJSON()`, `extractMarkdown()`, `parseRelatedFiles()`, `toSlug()`, and `extractConcepts()` were previously in `session.ts` but have been moved to `src/helpers/parsing.ts` and `src/helpers/strings.ts`.

The `createSessionTracker` and `promptAndWait` functions remain exported for potential future use or for external consumers, but within Hem's own pipeline, agents call `this.provider.prompt()` which handles session lifecycle internally.

## SessionClient interface

The `SessionClient` interface (`src/session.ts:78-125`) is a minimal abstraction over the OpenCode SDK client. It mirrors the subset of `OpencodeClient` methods needed for session lifecycle management:

- **`session.create()`** -- Creates a new session, returns `{ data: { id: string } }`.
- **`session.promptAsync()`** -- Fires a prompt asynchronously (returns 204 No Content from the server). Takes a session ID, message parts, and an optional `agent` name.
- **`session.status()`** -- Polls session status. Returns a map of `{ [sessionID: string]: SessionStatus }` where `SessionStatus.type` is `"idle"`, `"busy"`, or `"retry"`.
- **`session.messages()`** -- Reads all messages from a session after completion.
- **`session.abort()`** -- Aborts an in-progress session.
- **`session.delete()`** -- Deletes a session.
- **`event.subscribe()`** -- Returns an SSE async generator (`AsyncGenerator<SseEvent>`) for real-time event streaming.

This interface is easy to mock in tests without importing the full SDK. The Provider implementations (`OpenCodeProvider`, `CopilotProvider`) accept a `SessionClient` and use it internally.

### How SessionClient is instantiated

The `SessionClient` is not instantiated directly. The orchestrator calls `createOpencode()` from `@opencode-ai/sdk`, which starts both the OpenCode server and returns a `client` object. This client satisfies the `SessionClient` interface and is passed to the Provider constructor. See [Pipeline Overview -- OpenCode Server Integration](./overview.md#opencode-server-integration).

## SessionTracker

The `SessionTracker` (`src/session.ts:170-447`) is a centralized completion tracker that monitors multiple concurrent OpenCode sessions. It determines when a session is "done" by exploiting the server's status map behavior: sessions present in `GET /session/status` are actively processing; sessions absent from the map have completed.

### Lifecycle state diagram

```mermaid
stateDiagram-v2
    [*] --> Idle: createSessionTracker()
    Idle --> Tracking: track(sessionId) called
    Tracking --> Tracking: pollOnce() — session still in status map
    Tracking --> ChildTracking: SSE session.created event (child spawned)
    ChildTracking --> ChildTracking: pollOnce() — parent or children still busy
    ChildTracking --> Done: parent AND all children absent from status map
    Tracking --> Done: session absent from status map (no children)
    Tracking --> TimedOut: now >= deadline
    ChildTracking --> TimedOut: now >= deadline
    Done --> Idle: tracked set empty → poll loop pauses
    TimedOut --> Idle: tracked set empty → poll loop pauses
    Tracking --> Rejected: AuthExpiredError detected
    ChildTracking --> Rejected: AuthExpiredError detected
    Idle --> [*]: stop() called
    Tracking --> [*]: stop() called (resolves as timeout)
```

Key behaviors:

- **Lazy poll loop**: The `setInterval` poll loop starts on the first `track()` call and pauses when the tracked set becomes empty. This avoids unnecessary polling when no sessions are active.
- **Subagent awareness**: The tracker subscribes to SSE `session.created` events. When a child session is spawned by a tracked parent (or a descendant of a tracked parent), it is added to the parent's `children` set via the `childToRoot` map. A parent is only resolved as `"done"` when both the parent and all descendants have disappeared from the status map.
- **Per-session deadlines**: Each tracked session gets a deadline of `Date.now() + ceiling` (where `ceiling` defaults to `MAX_PROMPT_TIMEOUT_MS`). Timeout is checked before completion in each poll cycle.

### SSE subscription and graceful degradation

The tracker starts an SSE subscription immediately on construction (before any `track()` call) so it catches child sessions spawned by the very first prompt. The subscription logic:

1. Calls `client.event.subscribe()` to get an `AsyncGenerator<SseEvent>`.
2. Iterates events, looking for `event.type === "session.created"`.
3. For each `session.created` event, extracts `childId` and `parentId` from `event.properties.session`.
4. If `parentId` is a directly tracked session, maps `childId → parentId` in `childToRoot` and adds `childId` to the parent's `children` set.
5. If `parentId` is itself a known child (exists in `childToRoot`), traces to the root tracked session and registers the new child there. This handles nested subagent chains.

**Graceful degradation**: The SSE subscription is fire-and-forget. If `event.subscribe()` throws or the stream errors, the tracker logs a warning (if `verbose` is set) and continues with poll-only behavior. No child tracking occurs in degraded mode, which means parent sessions may resolve before their children complete. This is an acceptable trade-off -- the alternative (failing the entire pipeline) would be worse.

### SseEvent interface

The `SseEvent` interface (`src/session.ts:133-136`) is deliberately minimal:

- `type: string` -- The event type (e.g., `"session.created"`, `"message.part.updated"`, `"server.connected"`)
- `properties: Record<string, unknown>` -- Event payload, cast as needed by consumers

The tracker only inspects `session.created` events. The first SSE event from the server is always `server.connected`, which the tracker ignores.

## promptAndWait()

The `promptAndWait()` function (`src/session.ts:469-535`) is an async prompt helper that coordinates session prompting and completion tracking. While exported, it is **not called directly by any agent in the current codebase** -- the Provider abstraction handles this internally. It remains as reusable infrastructure.

The function coordinates a four-step process:

1. **Fire prompt**: Calls `session.promptAsync()` which sends the message without blocking (server returns 204).
2. **Track completion**: Registers the session with the `SessionTracker` and awaits the returned promise. This resolves to `"done"` or `"timeout"`.
3. **Read messages**: Calls `readSessionMessages()` to fetch all messages from the completed session.
4. **Extract response**: Finds the last assistant message and returns its parts array.

On timeout, `promptAndWait()` returns whatever response parts exist (which may be empty). It does not throw on timeout -- the caller decides how to handle partial results.

### Timeout handling

Three timeout constants are defined in `session.ts`:

| Constant | Value | Location | Purpose |
|---|---|---|---|
| `POLL_INTERVAL_MS` | 250ms | `session.ts:24` | How often the tracker polls session status |
| `EXPLORATION_TIMEOUT_MS` | 5 minutes | `session.ts:32` | Tighter timeout for exploration sessions (typically complete in 2-3 min) |
| `DOCUMENTATION_TIMEOUT_MS` | 10 minutes | `session.ts:36` | Timeout for documentation generation sessions |
| `MAX_PROMPT_TIMEOUT_MS` | 30 minutes | `session.ts:28` | Hard ceiling timeout for any session |

When a timeout is exceeded:

- The tracker resolves the session's promise with `"timeout"` (`session.ts:377`).
- `promptAndWait()` logs the timeout (if verbose) but still reads messages and returns any available parts.
- For exploration, a timeout typically means the response is incomplete. The agent returns whatever text was produced.
- For documentation, a timeout means files may have been partially written. The pipeline's disk scan discovers whatever was produced.

The poll interval and timeout ceiling can be overridden via the `options` parameter to `createSessionTracker()`:

```
createSessionTracker(client, { pollIntervalMs: 500, maxTimeoutMs: 10 * 60 * 1000 })
```

Trade-offs for the poll interval:

- **Lower interval** (e.g., 100ms): Faster detection of session completion, but more HTTP requests. Could cause rate limiting with many concurrent sessions.
- **Higher interval** (e.g., 1000ms): Fewer HTTP requests, but up to 1 second of latency before detecting completion.
- **Default (250ms)**: A reasonable balance for typical pipelines with 5-20 concurrent sessions.

## AuthExpiredError propagation

`AuthExpiredError` (imported from `src/auth.ts`) is checked at every API call boundary in the session lifecycle:

1. **`promptAsync()` call** (`src/session.ts:486-504`): Checks both the return value's `error` field and caught exceptions via `isAuthExpired()`.
2. **`session.status()` polling** (`src/session.ts:325-358`): If auth expires during polling, the tracker rejects ALL currently tracked sessions with `AuthExpiredError` and stops the poll loop.
3. **`readSessionMessages()` call** (`src/session.ts:544-566`): Checks both return value errors and caught exceptions.

The propagation pattern is consistent: `isAuthExpired()` inspects HTTP 401/403 status codes, string error codes, and message patterns. When detected, a new `AuthExpiredError` is constructed with the provider name and original error, then thrown or used to reject promises.

This means a single auth expiration during any poll cycle terminates all in-flight sessions, allowing the orchestrator to surface the error to the user promptly rather than having sessions time out individually.

## MessagePart type

The `MessagePart` interface (`src/session.ts:56-69`) is a loose union that avoids coupling to every SDK part variant:

- **`type: string`** -- The part type. Common values: `"text"`, `"tool"`, `"patch"`.
- **`text?: string`** -- Present on `"text"` parts. Contains the LLM's textual response.
- **`files?: string[]`** -- Present on `"patch"` parts. Lists file paths that the edit tool touched during the session.
- **`tool?: string`** -- Present on `"tool"` parts. The name of the tool invoked (e.g., `"edit"`, `"bash"`, `"webfetch"`).
- **`state?: { status?, input?, output? }`** -- Present on `"tool"` parts. Contains the tool call's status, input parameters, and output.

Callers narrow by inspecting `type`.

## Relocated helper functions

Several utility functions that were previously in `session.ts` have been moved to dedicated helper modules:

| Function | New Location | Purpose |
|---|---|---|
| `extractJSON()` | [`src/helpers/parsing.ts:62`](../helpers/llm-response-parsing.md) | Extracts a JSON string from LLM responses (fenced blocks, brace matching, or full-string fallback) |
| `extractMarkdown()` | [`src/helpers/parsing.ts:19`](../helpers/llm-response-parsing.md) | Strips wrapping code fences and preamble from LLM Markdown responses |
| `parseRelatedFiles()` | [`src/helpers/parsing.ts:106`](../helpers/llm-response-parsing.md) | Extracts file paths from "Source Files" or "Related Files" sections |
| `extractConcepts()` | [`src/helpers/parsing.ts:141`](../helpers/llm-response-parsing.md) | Extracts backtick-quoted identifiers from section content |
| `toSlug()` | [`src/helpers/strings.ts:32`](../helpers/string-transformations.md#toslugheading) | Converts heading text to URL-friendly kebab-case |

These functions are imported by other agents (e.g., `index-agent.ts`, `architecture-agent.ts`, `grouping-agent.ts`) from their new locations. The exploration and documentation agents do not use them -- the exploration agent returns raw text, and the documentation agent writes files via the edit tool.

## Related documentation

- [Pipeline Overview](./overview.md) -- End-to-end pipeline architecture and error handling
- [Exploration Agent](./exploration-agent.md) -- How the exploration agent uses the Provider to send prompts
- [Documentation Agent](./documentation-agent.md) -- How the documentation agent uses the Provider to send prompts
- [Merge Utilities](./merge-utils.md) -- How parallel exploration findings are merged
- [Terminal UI & Progress Reporting](../terminal-ui-and-progress/overview.md) -- How session status is displayed in the dashboard
- [Shared Type Definitions (Terminal UI)](../terminal-ui-and-progress/shared-types.md) -- `ExplorationFindings`, `GroupStatus`, and other types consumed by session callers
- [Shared Type Definitions (Discovery)](../discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` types that flow into session prompts
- [Decision Queue](../inter-agent-communication/decision-queue.md) -- uses worker completion events from session management to release blocked DELETEs
- [Cross-Reference Parallel Orchestration](../cross-references/parallel-orchestration.md) -- uses the same SSE subscription and session tracking patterns
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- Uses low-level session methods and SSE subscription for parallel coordination
- [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md) -- Tool calls that generate SSE events intercepted by the organization agent's relay
- [Provider Troubleshooting](../providers/troubleshooting.md) -- Diagnosing provider issues that surface during session lifecycle (auth failures, timeouts, retry behavior)
