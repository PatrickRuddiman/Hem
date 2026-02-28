# Session management

The session management module (`src/session.ts`) provides the shared infrastructure that both the [ExplorationAgent](./exploration-agent.md) and [DocumentationAgent](./documentation-agent.md) use to communicate with the OpenCode server. It handles async prompt submission, session completion tracking (including subagent awareness), response extraction, and error propagation.

## SessionClient interface

The `SessionClient` interface (`src/session.ts:70-117`) is a minimal abstraction over the OpenCode SDK client. It mirrors the subset of `OpencodeClient` methods needed for session lifecycle management:

- **`session.create()`** -- Creates a new session, returns `{ data: { id: string } }`.
- **`session.promptAsync()`** -- Fires a prompt asynchronously (returns 204 No Content from the server). Takes a session ID, message parts, and an optional `agent` name.
- **`session.status()`** -- Polls session status. Returns a map of `{ [sessionID: string]: SessionStatus }` where `SessionStatus.type` is `"idle"`, `"busy"`, or `"retry"`.
- **`session.messages()`** -- Reads all messages from a session after completion.
- **`session.abort()`** -- Aborts an in-progress session.
- **`session.delete()`** -- Deletes a session.
- **`event.subscribe()`** -- Returns an SSE `AsyncGenerator<SseEvent>` for real-time event streaming. This same subscription pattern is used by the [inter-agent communication layer](../inter-agent-communication/message-routing.md) for broadcast relay.

This interface is easy to mock in tests without importing the full SDK. Both agent classes accept a `SessionClient` in their constructor. The [organization agent](../inter-agent-communication/organization-agent.md) also uses `SessionClient` methods directly for its SSE relay and session lifecycle management. The [index agent](../inter-agent-communication/index-agent.md) and [arbiter agent](../inter-agent-communication/arbiter-agent.md) also use these methods for their respective session flows.

### How SessionClient is instantiated

The `SessionClient` is not instantiated directly. The orchestrator calls `createOpencode()` from `@opencode-ai/sdk`, which starts both the OpenCode server and returns a `client` object. This client satisfies the `SessionClient` interface and is passed to agent constructors. See [Pipeline Overview -- OpenCode Server Integration](./overview.md#opencode-server-integration).

## SessionTracker

The `SessionTracker` (`src/session.ts:162-439`) is a centralized completion tracker that monitors multiple concurrent OpenCode sessions. It determines when a session is "done" by exploiting the server's status map behavior: sessions present in `GET /session/status` are actively processing; sessions absent from the map have completed.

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
    Tracking --> TimedOut: now >= deadline (MAX_PROMPT_TIMEOUT_MS)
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
- **Per-session deadlines**: Each tracked session gets a deadline of `Date.now() + MAX_PROMPT_TIMEOUT_MS`. Timeout is checked before completion in each poll cycle.
- **Worker completion triggers**: When a tracked session resolves, its completion can trigger downstream actions such as releasing queued DELETEs in the [Decision Queue](../inter-agent-communication/decision-queue.md).

### SSE subscription and graceful degradation

The tracker starts an SSE subscription immediately on construction (before any `track()` call) so it catches child sessions spawned by the very first prompt. The subscription logic:

1. Calls `client.event.subscribe()` to get an `AsyncGenerator<SseEvent>`.
2. Iterates events, looking for `event.type === "session.created"`.
3. For each `session.created` event, extracts `childId` and `parentId` from `event.properties.session`.
4. If `parentId` is a directly tracked session, maps `childId → parentId` in `childToRoot` and adds `childId` to the parent's `children` set.
5. If `parentId` is itself a known child (exists in `childToRoot`), traces to the root tracked session and registers the new child there. This handles nested subagent chains.

**Graceful degradation**: The SSE subscription is fire-and-forget. If `event.subscribe()` throws or the stream errors, the tracker logs a warning (if `verbose` is set) and continues with poll-only behavior. No child tracking occurs in degraded mode, which means parent sessions may resolve before their children complete. This is an acceptable trade-off -- the alternative (failing the entire pipeline) would be worse.

### SseEvent interface

The `SseEvent` interface (`src/session.ts:125-128`) is deliberately minimal:

- `type: string` -- The event type (e.g., `"session.created"`, `"message.part.updated"`, `"server.connected"`)
- `properties: Record<string, unknown>` -- Event payload, cast as needed by consumers

The tracker only inspects `session.created` events. The first SSE event from the server is always `server.connected`, which the tracker ignores. The [broadcast MCP server](../inter-agent-communication/broadcast-mcp-server.md) tool calls also generate SSE events (`message.part.updated`), but these are handled by the organization agent's relay loop, not by the tracker.

## promptAndWait()

The `promptAndWait()` function (`src/session.ts:461-527`) is the primary async prompt flow used by both agents. It coordinates the four-step process:

1. **Fire prompt**: Calls `session.promptAsync()` which sends the message without blocking (server returns 204).
2. **Track completion**: Registers the session with the `SessionTracker` and awaits the returned promise. This resolves to `"done"` or `"timeout"`.
3. **Read messages**: Calls `readSessionMessages()` to fetch all messages from the completed session.
4. **Extract response**: Finds the last assistant message and returns its parts array.

On timeout, `promptAndWait()` returns whatever response parts exist (which may be empty). It does not throw on timeout -- the caller decides how to handle partial results.

### Timeout handling

When `MAX_PROMPT_TIMEOUT_MS` (30 minutes, defined at `src/session.ts:28`) is exceeded:

- The tracker resolves the session's promise with `"timeout"`.
- `promptAndWait()` logs the timeout (if verbose) but still reads messages and returns any available parts.
- For the exploration agent, a timeout typically means the response is incomplete or missing, which causes `parseResponse()` to return `null` and the agent to throw. See [Exploration Agent -- Response Parsing](./exploration-agent.md).
- For the documentation agent, a timeout means files may have been partially written. The pipeline's disk scan (see [Output Management -- File Scanning](../terminal-ui-and-progress/output-management.md#file-scanning)) discovers whatever was produced.

The poll interval (`POLL_INTERVAL_MS = 1000`, defined at `src/session.ts:24`) and timeout ceiling can be overridden via `createSessionTracker()` options, but `promptAndWait()` uses whatever tracker is passed to it.

## AuthExpiredError propagation

`AuthExpiredError` (imported from `src/auth.ts`) is checked at every API call boundary in the session lifecycle:

1. **`promptAsync()` call** (`src/session.ts:484-496`): Checks both the return value's `error` field and caught exceptions via `isAuthExpired()`.
2. **`session.status()` polling** (`src/session.ts:320-349`): If auth expires during polling, the tracker rejects ALL currently tracked sessions with `AuthExpiredError` and stops the poll loop.
3. **`readSessionMessages()` call** (`src/session.ts:536-558`): Checks both return value errors and caught exceptions.

The propagation pattern is consistent: `isAuthExpired()` inspects HTTP 401/403 status codes, string error codes, and message patterns. When detected, a new `AuthExpiredError` is constructed with the provider name and original error, then thrown or used to reject promises.

This means a single auth expiration during any poll cycle terminates all in-flight sessions, allowing the orchestrator to surface the error to the user promptly rather than having sessions time out individually.

## MessagePart type

The `MessagePart` interface (`src/session.ts:48-61`) is a loose union that avoids coupling to every SDK part variant:

- **`type: string`** -- The part type. Common values: `"text"`, `"tool"`, `"patch"`.
- **`text?: string`** -- Present on `"text"` parts. Contains the LLM's textual response.
- **`files?: string[]`** -- Present on `"patch"` parts. Lists file paths that the edit tool touched during the session. This is how the pipeline can discover which files an agent wrote without scanning disk. See also [Output Management -- File Scanning](../terminal-ui-and-progress/output-management.md#file-scanning) for the disk-scan alternative.
- **`tool?: string`** -- Present on `"tool"` parts. The name of the tool invoked (e.g., `"edit"`, `"bash"`, `"webfetch"`).
- **`state?: { status?, input?, output? }`** -- Present on `"tool"` parts. Contains the tool call's status, input parameters, and output.

Callers narrow by inspecting `type`. The exploration agent filters for `type === "text"` parts to extract JSON (see [ExplorationFindings](../terminal-ui-and-progress/shared-types.md#explorationfindings-and-its-consumers) for the expected structure). The documentation agent discards the response entirely (it writes files directly).

## extractJSON()

The `extractJSON()` function (`src/session.ts:634-667`) extracts a JSON string from LLM responses that may contain preamble text. It uses three strategies in priority order:

1. **Fenced code block**: Matches `` ```json ... ``` `` and returns the inner content. This is the most reliable strategy since well-behaved LLMs wrap JSON in fences.
2. **First brace/bracket matching**: Finds the first `{` or `[` in the string and the last matching `}` or `]`, returning everything between them. This handles responses where the LLM writes JSON inline after commentary.
3. **Full string fallback**: Returns the entire input unchanged. The caller's `JSON.parse()` will validate whether it is actually valid JSON.

The function returns a string, not a parsed object. `ExplorationAgent.parseResponse()` calls `JSON.parse()` on the result and performs structural validation afterward.

### Handling malformed LLM output

If the LLM produces output that none of the three strategies can salvage into valid JSON:

- Strategy 3 returns the full string.
- `JSON.parse()` in `parseResponse()` throws a `SyntaxError`.
- The `catch` block in `parseResponse()` returns `null`.
- The exploration agent throws: `"Failed to parse exploration findings for group ... The model did not return valid JSON."`

There is no automatic retry at the `extractJSON` level. Retry logic exists at the orchestrator level for the documentation agent (one retry), but the exploration agent fails immediately on parse failure.

## extractMarkdown()

The `extractMarkdown()` function (`src/session.ts:591-617`) processes LLM text responses into clean Markdown:

1. Filters response parts to only `type === "text"` with a non-empty `text` field.
2. Joins all text parts with newlines.
3. Strips wrapping `` ```markdown ... ``` `` or `` ```md ... ``` `` fences if present.
4. Strips preamble text before the first `# ` heading. LLMs often produce commentary like "Now I have a thorough understanding of the codebase..." before the actual document content. The function finds the first line matching `/^# .+/m` and discards everything before it.

This function is used by post-processing stages that need clean Markdown from agent responses. The documentation agent does not use it directly since it writes files via the edit tool rather than returning Markdown in its response text.

## Utility helpers

`src/session.ts` also exports several utility functions:

- **`parseRelatedFiles(content)`** (`src/session.ts:678-703`): Extracts file paths from a "Source Files" or "Related Files" section in generated Markdown. Looks for backtick-quoted entries in list items under the matching heading.
- **`toSlug(heading)`** (`src/session.ts:711-718`): Converts heading text to a URL-friendly kebab-case slug (e.g., "Related Files" becomes "related-files").
- **`extractConcepts(content)`** (`src/session.ts:728-738`): Extracts backtick-quoted identifiers from section content as a heuristic for key concepts.

## Tuning the poll interval

The default `POLL_INTERVAL_MS` is 1000ms (1 second). This can be overridden via the `pollIntervalMs` option passed to `createSessionTracker()`:

```
createSessionTracker(client, { pollIntervalMs: 2000 })
```

Trade-offs:

- **Lower interval** (e.g., 500ms): Faster detection of session completion, but more HTTP requests to the OpenCode server. Could cause rate limiting issues with many concurrent sessions.
- **Higher interval** (e.g., 3000ms): Fewer HTTP requests, but up to 3 seconds of latency before detecting completion. Acceptable for long-running doc generation sessions.
- **Default (1000ms)**: A reasonable balance for typical pipelines with 5-20 concurrent sessions.

The timeout ceiling (`maxTimeoutMs`) can also be overridden, defaulting to `MAX_PROMPT_TIMEOUT_MS` (30 minutes).

## Related documentation

- [Pipeline Overview](./overview.md) -- End-to-end pipeline architecture and error handling
- [Exploration Agent](./exploration-agent.md) -- How the exploration agent uses `promptAndWait()` and `extractJSON()`
- [Documentation Agent](./documentation-agent.md) -- How the documentation agent uses `promptAndWait()`
- [Terminal UI & Progress Reporting](../terminal-ui-and-progress/overview.md) -- How session status is displayed in the dashboard
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- Ink-based UI that renders `GroupStatus` driven by session events
- [Shared Type Definitions (Terminal UI)](../terminal-ui-and-progress/shared-types.md) -- `ExplorationFindings`, `GroupStatus`, and other types consumed by session callers
- [Shared Type Definitions (Discovery)](../discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` types that flow into session prompts
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- Uses `SessionClient` methods and SSE subscription for parallel coordination
- [Index Agent](../inter-agent-communication/index-agent.md) -- Post-processing agent that uses `promptAndWait()` to generate the landing page
- [Arbiter Agent](../inter-agent-communication/arbiter-agent.md) -- Coordination agent that uses `promptAsync` and `promptAndWait` for its two-phase lifecycle
- [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md) -- Tool calls that generate SSE events intercepted by the organization agent's relay
- [Decision Queue](../inter-agent-communication/decision-queue.md) -- Worker completion triggers that release queued DELETEs
- [Message Routing](../inter-agent-communication/message-routing.md) -- SSE event interception that shares the `event.subscribe()` pattern
- [Incremental Generation](../incremental-generation/overview.md) -- Pipeline-level retry and session recovery that interacts with changelog writes
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- Debugging SSE relay, orphaned sessions, and auth expiration during organization
