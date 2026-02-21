# OpenCode Session API Integration

The [LLM grouping agent](../llm-grouping-agent.md) uses the OpenCode SDK
(`@opencode-ai/sdk`) to create sessions and send prompts. This page documents
how the grouping agent interacts with the OpenCode Session API, how to monitor
sessions, and how errors are handled.

## Session lifecycle in the grouping agent

The grouping agent follows this session lifecycle:

1. **Create**: `client.session.create()` at `src/agents/grouping-agent.ts:99`
   creates a new session titled `"Hem: grouping — <projectName>"`.

2. **Prompt**: `promptAndWait()` (from `src/session.ts:351`) sends the
   structured prompt to the session. Internally, this:
    - Calls `client.session.promptAsync()` to fire the prompt without blocking.
    - Registers the session with the centralized `SessionTracker`.
    - Waits for the tracker to report session completion (the session
      disappears from the server's status map).
    - Reads `client.session.messages()` to extract the response.

3. **Read response**: Text parts are extracted and parsed as JSON.

The session is not explicitly deleted after use. OpenCode manages session
cleanup.

## How to monitor or debug grouping sessions

### Verbose logging

Run Hem with `--verbose` to get detailed logs on stderr:

    hem --verbose

The grouping agent logs at each stage:

- `[grouping-agent] Read N files (X bytes)` — files loaded.
- `[grouping-agent] Found N import relationships` — dependency analysis done.
- `[grouping-agent] Prompt: N chars` — prompt size.
- `[grouping-agent] Session created: <sessionId>` — OpenCode session ID.
- `[grouping-agent] Response: N chars` — raw response size.
- `[grouping-agent] Parsed N groups from LLM` — successful parse.
- `[grouping-agent] Group "<label>" (type): file1, file2, ...` — group details.
- `[grouping-agent] Error: <message>` — failure with reason.

### OpenCode server inspection

If you have access to the OpenCode server (e.g., via `opencode serve`), you
can inspect sessions directly:

- **List sessions**: `GET /session` returns all sessions including those
  created by Hem.
- **Get session details**: `GET /session/:id` returns session metadata.
- **Read messages**: `GET /session/:id/message` returns the full message
  history including the prompt and LLM response.
- **Session status**: `GET /session/status` returns a map of session IDs to
  their current status (`idle`, `busy`, or `retry`).

Using the SDK:

```
const sessions = await client.session.list()
const hemSessions = sessions.data.filter(s => s.title?.startsWith("Hem:"))
```

### Event stream

Subscribe to real-time events via `GET /event` (SSE stream) to watch session
state changes as they happen.

## Cost and rate limits

Session costs depend entirely on the configured LLM provider. The grouping
agent:

- Creates **one session** per Hem run.
- Sends **one prompt** containing file summaries (first 40 lines each) and
  the import dependency graph.
- Receives **one response** containing the JSON grouping result.

**Prompt size**: Scales with the number of files. For a project with N files,
the prompt includes ~40 lines per file plus the dependency graph. A typical
50-file project produces a prompt of 10,000–30,000 characters.

**Rate limits**: Governed by the underlying LLM provider (Anthropic, OpenAI,
OpenCode Zen, etc.). Hem does not impose its own rate limits on top. If the
provider rate-limits the request, the error will surface as a session creation
or prompt failure, causing fallback to heuristic grouping.

## Timeout behavior

The `promptAndWait()` function uses a centralized `SessionTracker` that polls
the OpenCode server every 1 second (`src/session.ts:24`). The hard ceiling
timeout is **30 minutes** (`src/session.ts:28`).

If 30 minutes elapse without the session completing:

- `promptAndWait()` returns whatever response parts exist at that point (may
  be empty or incomplete).
- The grouping agent will likely fail to parse valid JSON from an incomplete
  response.
- The result is `null`, triggering heuristic fallback.

The timeout is not configurable at the caller level; it is a constant in
`src/session.ts`.

## Error handling

### Authentication errors

The grouping agent distinguishes authentication failures from other errors:

| Error type | Detection | Behavior |
|-----------|-----------|----------|
| Auth expired (session create) | `isAuthExpired(err)` at `src/agents/grouping-agent.ts:103` | Throws `AuthExpiredError` — propagates up |
| Auth expired (API response) | `isAuthExpired(createResult.error)` at `src/agents/grouping-agent.ts:110` | Throws `AuthExpiredError` — propagates up |
| Other session create error | `createResult.error` at `src/agents/grouping-agent.ts:109` | Returns `null` — falls back to heuristic |

`AuthExpiredError` is the only error that propagates out of `run()`. It
indicates that the configured credentials are invalid and the pipeline should
prompt for re-authentication (handled by the CLI entry point in `src/index.ts`).

### Non-auth session errors

Errors that are not authentication-related cause the agent to return `null`:

- **Network errors**: Connection refused, DNS failure, timeout.
- **Server errors**: 500 Internal Server Error, 503 Service Unavailable.
- **Invalid response**: The server returns a response that cannot be parsed.

In all cases, the orchestrator falls back to heuristic grouping, which
requires no network access.

### Troubleshooting non-auth session creation failures

When session creation fails with a non-auth error:

1. **Check OpenCode server status**: Ensure the server is running and
   reachable. The grouping agent relies on the server started by the
   orchestrator (`src/orchestrator.ts`).

2. **Check verbose logs**: The error message is logged at
   `src/agents/grouping-agent.ts:117-120`.

3. **Verify provider configuration**: Ensure the model specified via
   `--model` or preferences is available and the provider is connected.

4. **Check the OpenCode server health endpoint**: `GET /global/health` should
   return `{ healthy: true }`.

See [Troubleshooting: LLM Grouping Failures](../tsgs/llm-grouping-failures.md)
for detailed diagnostic steps.

## Related pages

- [LLM-Assisted Grouping Agent](../llm-grouping-agent.md)
- [Session Infrastructure](../exploration-and-documentation/session-infrastructure.md)
- [Authentication & User Preferences](../authentication-and-preferences/overview.md)
- [Troubleshooting: LLM Grouping Failures](../tsgs/llm-grouping-failures.md)
