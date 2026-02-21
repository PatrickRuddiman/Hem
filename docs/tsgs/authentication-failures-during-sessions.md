# TSG: Authentication Failures During Sessions

This guide covers diagnosis and resolution for authentication failures that
occur during active OpenCode sessions in the Hem pipeline. For general
authentication setup issues (API keys, OAuth, preferences), see the
[Authentication Troubleshooting TSG](./auth-troubleshooting.md).

## Auth expiry during active sessions

### Symptom

The pipeline aborts with an `AuthExpiredError` after some groups have already
started processing. The error message:

```
Authentication expired for the configured provider.
  Run `npx hem auth login` to re-authenticate.
```

Multiple groups may report failures simultaneously.

### How it works

Authentication failures during sessions are detected at three points in the
pipeline:

1.  **Session creation** (`exploration-agent.ts:71-76`,
    `documentation-agent.ts:71-76`): If `session.create()` returns an auth
    error, the agent throws `AuthExpiredError` immediately.

2.  **Prompt submission** (`session.ts:374-386`): If `session.promptAsync()`
    returns or throws an auth error, `promptAndWait()` throws
    `AuthExpiredError`.

3.  **Status polling** (`session.ts:228-258`): If `session.status()` returns
    or throws an auth error during the poll loop, the SessionTracker rejects
    **ALL** tracked sessions with the same `AuthExpiredError`.

### Why ALL sessions are rejected on poll auth failure

The `pollOnce()` function at `src/session.ts:228-258` handles auth errors by
rejecting every tracked session, not just the one that triggered the error.
This is intentional because:

-   The `session.status()` endpoint is a **global** call — it does not target
    a specific session. An auth failure on this call means the credential is
    invalid for ALL sessions.
-   Continuing to poll would produce the same auth error every second.
-   Rejecting all sessions allows the orchestrator to surface the error
    immediately rather than waiting 30 minutes for timeouts.

The rejection flow:

1.  `pollOnce()` detects auth expiry via `isAuthExpired()`.
2.  Creates a single `AuthExpiredError` instance.
3.  Iterates all entries in the `tracked` Map and calls `entry.reject(err)`.
4.  Deletes all entries and stops the poll loop.
5.  Each `promptAndWait()` caller receives the rejection and propagates it.
6.  The orchestrator catches the error and aborts the pipeline.

### Diagnosis

1.  **Check the error cause** — `AuthExpiredError` includes the original
    error as `error.cause`. This may contain the HTTP status code or
    provider-specific error message.
2.  **Check when the failure occurred** — if it happened during polling
    (not session creation), the credential expired mid-run. Common with
    short-lived OAuth tokens.
3.  **Check provider rate limits** — some providers return 403 for rate
    limit violations, which `isAuthExpired()` will match.

### Resolution

1.  **Re-authenticate**:
    ```sh
    npx hem auth login
    ```
2.  **Check token expiration** — OAuth tokens may have a short lifetime.
    For long-running pipelines (many groups), consider using API keys
    instead of OAuth tokens.
3.  **Check for rate limit 403s** — if the provider returns 403 for rate
    limiting (not auth failure), this is a false positive. See
    "False positive auth detection" below.

## Transient errors vs auth errors in polling

### Symptom

Verbose logs show poll errors that do not abort the pipeline:

```
[tracker] Status poll error: Error: connect ECONNREFUSED 127.0.0.1:3456
```

Or the pipeline continues despite intermittent errors.

### How it works

The SessionTracker distinguishes between auth errors and transient errors
in `pollOnce()` at `src/session.ts:225-258`:

| Error type | Detection | Action |
|---|---|---|
| Auth error (result.error) | `isAuthExpired(result.error)` returns `true` | Reject ALL sessions, stop loop |
| Auth error (thrown) | `isAuthExpired(err)` returns `true` | Reject ALL sessions, stop loop |
| Transient error (result.error) | `isAuthExpired()` returns `false` | Log warning, skip poll cycle |
| Transient error (thrown) | `isAuthExpired()` returns `false` | Log warning, skip poll cycle |

Transient errors include:

-   Connection refused (server temporarily unavailable)
-   Network timeouts
-   HTTP 500/502/503 from the server
-   Any error that does not match the auth expiry heuristics

The poll loop continues after transient errors. If the error persists,
sessions will eventually hit the 30-minute timeout.

## False positive auth detection

### Symptom

The pipeline aborts with `AuthExpiredError` but your credentials are valid.
This can happen when a provider returns 403 for reasons other than auth
failure (e.g., rate limiting, geo-blocking, content policy).

### How isAuthExpired() detects auth errors

The `isAuthExpired()` function at `src/auth.ts:377-436` uses heuristic
matching. It checks:

| Check | Values matched |
|---|---|
| `error.status` / `error.statusCode` | 401, 403 |
| `error.code` (string) | `"unauthorized"`, `"forbidden"`, `"authentication_error"`, `"invalid_api_key"`, `"expired_token"` |
| `error.message` (substring) | `"401"`, `"403"`, `"unauthorized"`, `"forbidden"`, `"authentication"`, `"expired"`, `/invalid\s*(api[_\s-]?)?key/i` |
| Primitive errors | String conversion checked for the same keywords |

### Known false positive triggers

-   **HTTP 403 for rate limiting**: Some providers (especially when using
    free tiers) return 403 instead of 429 for rate limits.
-   **Content policy 403**: If the LLM refuses a request due to content
    policy, the 403 status code triggers auth detection.
-   **Proxy/firewall 403**: Corporate proxies may return 403 for blocked
    domains.

### Resolution

1.  **Check the error cause** — inspect `error.cause` for the original
    provider error message to distinguish auth from rate limiting.
2.  **Retry the pipeline** — rate limit 403s are transient and may not
    recur.
3.  **Use a different provider or tier** — if rate limiting is persistent,
    upgrade the API plan or switch providers.
4.  **Check network/proxy configuration** — ensure the OpenCode server can
    reach the LLM provider without interference.

## Auth failure propagation through the streaming pipeline

### Symptom

An auth failure in one exploration session causes all documentation agents
to fail, even those for groups whose exploration had already completed.

### How it works

Auth failures propagate through multiple paths:

1.  **Via SessionTracker**: If auth expires during polling, ALL tracked
    sessions (exploration and documentation) are rejected simultaneously.

2.  **Via per-group gates**: The orchestrator at `src/orchestrator.ts` uses
    per-group gates (promises) to coordinate exploration-to-documentation
    handoff. If an `AuthExpiredError` propagates through the exploration
    phase, remaining gates may be rejected, blocking doc agents from
    launching.

3.  **Via shared client**: All sessions share the same `SessionClient`
    instance and therefore the same credentials. An expired credential
    affects every session.

### Resolution

1.  **Re-authenticate and re-run** — the only reliable fix for expired
    credentials.
2.  **Partial results are preserved** — any `hem-doc` agent files written
    before the auth failure remain on disk. Re-running will detect them as
    existing docs for merge.

## Related pages

-   [Authentication Troubleshooting (General)](./auth-troubleshooting.md)
-   [Session Infrastructure](../exploration-and-documentation/session-infrastructure.md)
-   [Data Pipeline & Architecture](../exploration-and-documentation/data-pipeline.md)
-   [Session Timeout & Completion](./session-timeout-and-completion.md)
-   [JSON Extraction & Parse Failures](./json-extraction-and-parse-failures.md)
