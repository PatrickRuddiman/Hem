# TSG: Session Timeout & Completion Issues

This guide covers diagnosis and resolution for session timeout, stuck sessions,
partial work recovery, and OpenCode server crash scenarios during the Hem
documentation pipeline.

## 30-minute timeout reached

### Symptom

The verbose log shows a timeout message for a session:

```
[tracker] ✗ "doc:my-group" timed out (2 active, 30m 0s)
```

Or the pipeline completes but a group's documentation is incomplete or missing.

### How it works

The `SessionTracker` enforces a hard ceiling of `MAX_PROMPT_TIMEOUT_MS`
(30 minutes, defined at `src/session.ts:28`). When the deadline is exceeded:

1.  The `pollOnce()` loop at `src/session.ts:263-274` detects
    `now >= entry.deadline`.
2.  The session is **resolved** as `"timeout"` (not rejected — timeout is a
    normal completion path).
3.  `promptAndWait()` at `src/session.ts:402-407` receives `"timeout"` and
    proceeds to read whatever messages exist in the session.
4.  For `hem-doc` agents: any files already written to disk before the timeout
    are **preserved**. The pipeline scans the destination directory afterward
    and picks up partial results.
5.  For `hem-explore` agents: the response may be empty or contain partial
    JSON, causing `parseResponse()` to return `null` and the exploration to
    fail for that group.

### Why timeout resolves (not rejects)

The design resolves timeouts instead of rejecting because:

-   `hem-doc` agents write files incrementally via the edit tool. A timeout
    after 25 minutes may still have produced substantial documentation.
-   Rejecting would discard all partial work and trigger error handling
    rather than graceful degradation.

### Diagnosis

1.  **Check verbose logs** for the timeout message and elapsed time.
2.  **Check the destination directory** for partial documentation files:
    ```sh
    find ./docs/my-group/ -name "*.md" -newer /tmp/run-start-marker
    ```
3.  **Check session messages** (if the OpenCode server is still running):
    The `GET /session/:id/message` endpoint returns all messages exchanged
    in the session, including tool call history.

### Resolution

1.  **Re-run the pipeline** — the existing partial docs will be detected as
    merge context for the next run, so the doc agent can continue where it
    left off.
2.  **Increase the timeout** — if your codebase is very large, the 30-minute
    ceiling may be insufficient. The timeout is configurable via the
    `maxTimeoutMs` option in `createSessionTracker()` at
    `src/session.ts:196`.
3.  **Split large groups** — if a single group has many files, consider
    adjusting grouping parameters so no group exceeds a manageable size.

## Stuck "busy" session

### Symptom

The verbose log shows a session remaining in the `busy` state for an
unexpectedly long time without producing output:

```
[tracker] · Tracking "explore:my-group" (3 active)
```

No subsequent `done` or `timed out` message appears for minutes.

### How it works

A session appears as `"busy"` in the `GET /session/status` response when
the OpenCode server is actively processing it. The SessionTracker at
`src/session.ts:276-289` does nothing for busy sessions — it waits for
them to either disappear from the map (done) or exceed the deadline (timeout).

Possible causes of a stuck session:

-   **Long-running LLM call**: The model is generating a large response or
    performing many sequential tool calls.
-   **Rate limiting**: The LLM provider is throttling requests. The session
    status may show `"retry"` with an `attempt` count.
-   **Deadlock**: A tool call is waiting on a resource that is not available
    (rare, but possible with bash commands).

### Diagnosis

1.  **Check the session status** for `retry` vs `busy`:
    -   `"busy"` = actively processing.
    -   `"retry"` with `attempt` count = the server is retrying after a
        transient failure.
2.  **Check OpenCode server stderr** for error messages or rate limit
    warnings.
3.  **Wait** — sessions may legitimately take 10-15 minutes for large
    groups with many files.

### Resolution

1.  **Wait for the timeout** — the 30-minute ceiling will eventually
    resolve the session.
2.  **Abort the session** — call `session.abort()` via the SDK if you
    have access to the running OpenCode server. The orchestrator calls
    abort during cleanup at `src/orchestrator.ts`.
3.  **Restart the pipeline** — kill the Hem process (Ctrl+C) and re-run.
    Partial files on disk are preserved.

## What happens when stop() is called

### Symptom

The pipeline is interrupted (e.g., Ctrl+C or programmatic shutdown) and
some sessions show as timed out.

### How it works

The `SessionTracker.stop()` method at `src/session.ts:320-327`:

1.  Stops the poll loop (clears the interval timer).
2.  Iterates ALL remaining tracked sessions.
3.  **Resolves** each one as `"timeout"` (not rejected).
4.  Deletes them from the tracked map.

This means:

-   `promptAndWait()` receives `"timeout"` for each session and reads
    whatever messages are available.
-   The orchestrator's shutdown sequence calls `stop()` to cleanly resolve
    all in-flight work.
-   Files written by `hem-doc` agents before `stop()` are preserved on disk.

### Resolution

No action needed — this is normal shutdown behavior. Re-run the pipeline
to complete remaining groups.

## OpenCode server crash mid-session

### Symptom

The pipeline hangs or produces connection errors, and sessions eventually
time out after 30 minutes.

### How it works

If the OpenCode server process crashes while sessions are active:

1.  All `session.status()` calls in the poll loop will fail with connection
    errors (e.g., `ECONNREFUSED`).
2.  The SessionTracker at `src/session.ts:245-258` treats connection errors
    as **transient** — it logs a warning and skips the poll cycle.
3.  The poll loop continues retrying every second, but all calls fail.
4.  Eventually, each session hits the 30-minute deadline and resolves as
    `"timeout"`.
5.  Files written by `hem-doc` agents before the crash are preserved.

The SessionTracker does **not** detect server crashes as a special case.
It relies on the timeout ceiling to eventually resolve sessions.

### Diagnosis

1.  **Check for connection errors** in verbose logs:
    ```
    [tracker] Status poll error: Error: connect ECONNREFUSED 127.0.0.1:PORT
    ```
2.  **Check if the OpenCode server process is still running**:
    ```sh
    ps aux | grep opencode
    ```
3.  **Check OpenCode server logs** (stderr output) for crash information.

### Where are OpenCode session logs?

Session logs are managed by the OpenCode server internally. To access them:

-   **While the server is running**: Query `GET /session/:id/message` for
    the full message history of any session.
-   **Server stderr**: The OpenCode server writes diagnostic output to
    stderr, which Hem captures if running in verbose mode.
-   **After a crash**: Session data may be lost if the server did not
    persist it. Files written to disk by `hem-doc` agents are the primary
    recovery source.

### Resolution

1.  **Re-run the pipeline** — a fresh OpenCode server is started on each
    `hem` invocation.
2.  **Check system resources** — server crashes may indicate out-of-memory
    conditions, especially when running many concurrent sessions.
3.  **Report a bug** if the crash is reproducible.

## Polling performance with many sessions

### Symptom

Concern about overhead when tracking many sessions simultaneously.

### How it works

The SessionTracker makes exactly **one** HTTP request per poll cycle
(`session.status()` at `src/session.ts:226`), regardless of how many
sessions are tracked. The response is a lightweight JSON map of session
IDs to status objects.

For typical runs (5-15 concurrent groups), the 1-second poll interval adds
negligible overhead. For very large runs (50+ groups), the poll interval
can be adjusted via the `pollIntervalMs` option in
`createSessionTracker()` at `src/session.ts:194`.

## Related pages

-   [Session Infrastructure](../exploration-and-documentation/session-infrastructure.md)
-   [Data Pipeline & Architecture](../exploration-and-documentation/data-pipeline.md)
-   [Authentication Failures During Sessions](./authentication-failures-during-sessions.md)
-   [JSON Extraction & Parse Failures](./json-extraction-and-parse-failures.md)
