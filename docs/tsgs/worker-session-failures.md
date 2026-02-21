# TSG: Worker Session Failures

Diagnosing individual worker failures, authentication error propagation,
and session cleanup during parallel documentation organization.

## Symptoms

- Verbose logs show `org-worker-N failed: <error message>` after the
  parallel pass completes
- The pipeline exits with an `AuthExpiredError` during the organization
  pass
- Some documentation files are not reorganized (workers that failed did
  not process their assigned files)
- Sessions appear to hang indefinitely during the organization pass
- Verbose logs show `Failed to delete session` warnings during cleanup

## Background

During a parallel organization pass, `OrganizationAgent.runParallel` creates
N worker sessions plus one arbiter session. Worker sessions run concurrently
using `Promise.allSettled`, meaning individual failures do not abort other
workers. However, `AuthExpiredError` is a special case that is rethrown to
fail the entire pipeline.

## Root causes

### 1. Authentication expiry (`AuthExpiredError`)

The most critical failure mode. When a worker session encounters an expired
or revoked authentication token, `isAuthExpired()` returns true and an
`AuthExpiredError` is thrown.

**How propagation works** (`src/agents/organization-agent.ts:570-578`):

1. All worker promises settle via `Promise.allSettled`
2. Results are scanned for `AuthExpiredError` specifically
3. The first such error is rethrown immediately
4. This aborts the arbiter wrap-up, recall sessions, and cleanup
5. The `finally` block still runs (DecisionQueue stop, SSE relay stop)
6. The error propagates to the CLI for user intervention

Auth errors are special-cased because they affect all sessions (the token
is shared across all OpenCode API calls). Continuing with expired auth
wastes time on guaranteed failures.

**Diagnostic**: The error message includes the provider name:
`AuthExpiredError: Authentication expired for <provider>`. The user must
re-authenticate before retrying.

### 2. Session creation failure

If `session.create` fails for a worker
(`src/agents/organization-agent.ts:511-533`):

- Auth errors are thrown as `AuthExpiredError`
- Other errors are thrown with the original error stringified
- The worker promise rejects and is captured by `Promise.allSettled`
- Other workers continue unaffected

**Diagnostic**: Look for `Failed to create session for org-worker-N` in
verbose output.

### 3. `promptAndWait` failure

If the worker's prompt execution fails (model error, context window
exceeded, rate limiting):

- The error propagates from `promptAndWait`
- The worker's session cleanup (completion marking, kill) does not happen
  because the error is thrown before those steps
- The session may be orphaned until the `finally` block or server shutdown

**Diagnostic**: Check for model-specific errors in verbose output. Rate
limit errors typically include retry-after timing.

### 4. Worker session hangs (stuck `promptAndWait`)

If a worker's `promptAndWait` never resolves:

- The parallel pass hangs at `Promise.allSettled` indefinitely
- No per-worker timeout exists at the orchestrator level
- The DecisionQueue and SSE relay continue running
- Other completed workers have already been killed and freed

**Diagnostic**: If the parallel pass appears to hang, check which workers
have logged completion messages. Workers that have not logged
`org-worker-N completed` may be stuck.

**Common causes of stuck sessions**:
- Provider API is down or responding extremely slowly
- The worker's context window is exhausted and the model is in a retry
  loop
- The OpenCode server lost connection to the provider

### 5. Worker session kill failure

If `killSession` fails to abort or delete a session
(`src/agents/organization-agent.ts:631-651`):

- `session.abort()` failure is silently ignored (the session may already
  be idle)
- `session.delete()` failure is logged as a warning but not thrown
- The session remains on the OpenCode server until the server shuts down
- Orphaned sessions consume provider API quota if they are still active

**Diagnostic**: Look for `Failed to delete session org-worker-N` in verbose
output.

## Session cleanup guarantees

### What the `finally` block ensures

The `finally` block (`src/agents/organization-agent.ts:612-624`) runs
regardless of whether the parallel pass succeeds, fails, or throws:

| Action | Purpose |
|--------|---------|
| `decisionQueue.stop()` | Releases all queued items, closes filesystem watcher |
| `sseLoopDone = true` | Signals the SSE relay loop to exit |
| Race with 1s timeout | Prevents hanging on SSE relay cleanup |

### What the `finally` block does NOT do

- It does not kill individual sessions that were not already killed during
  normal flow. If the pass throws before reaching the worker kill step,
  those sessions may remain active on the server.
- It does not wait for pending recall sessions beyond what was already
  awaited in step 9 of `runParallel`.

### Session lifecycle and cleanup order

```mermaid
flowchart TD
    A[Worker promptAndWait resolves] --> B[Add to completedSessions]
    B --> C[Remove from allSessions]
    C --> D[releaseForWorker in DecisionQueue]
    D --> E[killSession: abort + delete]

    F[All workers settled] --> G{Any AuthExpiredError?}
    G -->|Yes| H[Rethrow first auth error]
    G -->|No| I[Arbiter wrapUp]
    I --> J[Await pending recalls]
    J --> K[Kill arbiter session]
    K --> L[Log worker results]

    H --> M[finally: cleanup]
    L --> M
    M --> N[decisionQueue.stop]
    N --> O[sseLoopDone = true]
    O --> P[Race SSE relay vs 1s timeout]
```

## Impact of worker failures

| Failure type | Impact on pipeline | Impact on output |
|--------------|--------------------|------------------|
| `AuthExpiredError` | Pipeline aborted | No documentation changes from this pass |
| Session creation failure | One worker's files not processed | Partial organization (other workers succeeded) |
| `promptAndWait` failure | One worker's files not processed | Partial organization |
| Stuck session | Pipeline hangs | No output until timeout/intervention |
| Kill failure | Orphaned session | No impact on output (worker already finished) |

## Diagnostic steps

1. **Run with `--verbose`** for full session lifecycle logging. Key messages
   to look for:
    - `org-worker-N: session <id>` -- Session was created
    - `org-worker-N completed` -- Worker finished successfully
    - `org-worker-N failed: <error>` -- Worker failed with specific error
    - `Killed session org-worker-N` -- Session was cleaned up
    - `Failed to delete session org-worker-N` -- Cleanup issue

2. **Check for auth errors first**: If the error is `AuthExpiredError`,
   re-authenticate and retry. No other debugging is needed.

3. **Check provider status**: If workers fail with model errors or
   timeouts, the model provider may be experiencing issues.

4. **Check resource usage**: `computeMaxConcurrency()` limits workers
   based on system resources. If the system is under memory or CPU
   pressure, workers may fail or hang.

5. **Check for the `finally` block output**: Messages from `decisionQueue.stop()`
   and `sseLoopDone` confirm cleanup ran.

## Mitigation

### Re-authenticate and retry

For `AuthExpiredError`, run the appropriate auth command and re-run `hem`.

### Reduce concurrency

If workers are failing due to resource exhaustion or provider rate limits,
the number of concurrent workers can be reduced. `MAX_WORKERS` is currently
hardcoded to 4 in `src/agents/organization-agent.ts:41`. Reducing this
constant or ensuring `computeMaxConcurrency()` returns a lower value (by
running on a machine with fewer resources) will reduce concurrent sessions.

### Re-run the organization pass

The organization pass is idempotent. Workers that failed did not modify
their assigned files. Re-running will re-process all files from scratch.

### Monitor orphaned sessions

If kill failures are frequent, check that the OpenCode server is healthy
and accessible. Orphaned sessions will be cleaned up when the server
restarts.

## Related documentation

- [Organization Agent](../parallel-coordination/organization-agent.md) --
  Worker lifecycle and error handling
- [Arbiter Agent](../parallel-coordination/arbiter-agent.md) -- Non-fatal
  wrap-up design
- [Parallel Coordination Overview](../parallel-coordination/overview.md) --
  Architecture and lifecycle
- [TSG: SSE Stream Disconnection](./sse-stream-disconnection.md) --
  Related communication failure
- [TSG: Decision Queue Timeouts](./decision-queue-timeouts.md) --
  Related sequencing issues
