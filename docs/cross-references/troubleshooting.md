# Troubleshooting Cross-Reference Linking

Operational guide for diagnosing and resolving issues with the cross-reference
phase of Hem's documentation pipeline.

## Enabling verbose logging

All cross-reference operations log to stderr when a `verbose` callback is
provided. The pipeline passes this callback when running with `--verbose`.
Log lines are prefixed with tags:

| Tag | Source |
|-----|--------|
| `[xref-agent]` | Single-agent mode |
| `[xref-parallel]` | Parallel orchestrator |
| `[xref-arbiter]` | Arbiter agent |
| `[recall-xref-worker-N]` | Recalled worker session |

Look for these prefixes in stderr output to trace the cross-reference phase.

## SSE relay issues

### SSE subscription failure

**Symptom**: Log message `Failed to subscribe to SSE events` at startup.

**Cause**: The provider's `event.subscribe()` call failed. This typically
means the OpenCode server is not running or the connection was refused.

**Impact**: Without SSE, broadcasts are never relayed. Workers still edit
files independently, but the arbiter never receives messages and cannot
coordinate cross-worker link consistency. Reciprocal links may be missing.

**Resolution**:
1. Check that the OpenCode server is running and healthy
2. Review provider initialization logs for errors
3. The cross-reference phase will still produce output, but links may be
   incomplete

See: `src/agents/crossref-agent.ts:200-207`

### SSE stream drops mid-run

**Symptom**: Log message `SSE stream error: <message>` during the parallel
pass.

**Cause**: The SSE connection was interrupted (network issue, server restart,
or resource exhaustion).

**Impact**: Same as subscription failure -- broadcasts stop being relayed.
Workers continue independently. The arbiter cannot issue DECISIONs for
cross-worker issues that arise after the drop.

**What the code does**: The error is caught and logged as a warning. The SSE
loop exits. There is **no reconnection logic** -- the relay is best-effort.

**Resolution**:
1. Check server health and network stability
2. If links are inconsistent, re-run the pipeline
3. Consider whether the provider's underlying SSE implementation has
   reconnection support (this depends on the provider, not the cross-ref agent)

See: `src/agents/crossref-agent.ts:385-391`

### Messages not being relayed

**Symptom**: Workers broadcast messages (visible in verbose logs as
`Broadcast from xref-worker-N`) but the arbiter does not respond, or
vice versa.

**Diagnostic steps**:

1. **Check SSE subscription**: Look for `SSE relay started` in logs. If
   missing, the relay never started.
2. **Check sender identification**: The relay requires the sender session ID
   to be in `allSessions`. If the session was not properly registered, the
   broadcast is ignored.
3. **Check completion status**: If the target session is in
   `completedSessions`, the relay excludes it. Look for `Killed session`
   messages before the broadcast timestamp.
4. **Check relay success**: Look for `Relayed to <label>` messages. If
   missing, look for `Relay to <label> failed` errors.

### Messages silently dropped for terminated workers

**Symptom**: The arbiter issues a DECISION but no ACK follows, and the
targeted worker's files are not updated.

**Cause**: The targeted worker completed and was killed before the DECISION
arrived. The relay excludes completed sessions from targets, so the message
is silently dropped.

**Resolution**: This is expected behavior. The arbiter should issue remaining
changes via RECALL during wrap-up. If the arbiter does not issue a RECALL:
1. Check wrap-up logs for arbiter activity
2. The arbiter may have determined no further changes were needed
3. Re-running the pipeline will address any missed links

## Worker failures

### Single worker failure

**Symptom**: Log message `xref-worker-N failed: <error>`.

**Impact**: The failed worker's assigned files may have incomplete
cross-references. Other workers are unaffected. The pipeline continues.

**Resolution**:
1. Check the error message for specifics (token limit, API error, timeout)
2. The pipeline wraps the entire cross-reference phase in a try-catch
   (`src/index.ts:851-859`) and adds a warning on failure
3. Re-running the pipeline will retry the cross-reference phase

### AuthExpiredError

**Symptom**: Pipeline fails with an authentication error during cross-references.

**Cause**: The LLM provider's authentication token expired mid-run. This is
the only worker error that causes the entire cross-reference phase to fail
(all other errors are tolerated).

**Detection**: The code scans `Promise.allSettled` results for
`AuthExpiredError` instances. If found, the error is re-thrown.

**Resolution**:
1. Re-authenticate with `hem auth login`
2. If using API keys, verify the key has not been revoked
3. If using OAuth, the token may have expired -- re-run will trigger
   re-authentication
4. Consider whether the pipeline run was long enough for token expiry

See: `src/agents/crossref-agent.ts:451-458`

### All workers fail

**Symptom**: Multiple `xref-worker-N failed` messages.

**Impact**: Cross-references are incomplete or absent. The pipeline still
continues (the try-catch in `src/index.ts:851-859` catches the phase).

**Resolution**:
1. Check if it's an auth issue (see above)
2. Check provider rate limits -- multiple concurrent sessions may trigger
   throttling
3. Reduce concurrency with `--concurrency 2` or `--concurrency 1`
4. Check system resources -- the concurrency limit may be too aggressive

## Arbiter issues

### Arbiter fails to start

**Symptom**: Error during arbiter session creation.

**Impact**: Workers still run and add cross-references to their own files, but
cross-worker coordination does not happen. Reciprocal links may be missing.

**Resolution**: Check provider connectivity and authentication.

### Arbiter wrap-up failure

**Symptom**: Log message `wrap-up failed: <error>`.

**Impact**: Non-fatal. Workers have already completed their edits. Any
remaining cross-worker issues (that the arbiter would have addressed via
RECALL) are left unresolved.

**Resolution**: This is handled gracefully. Re-run the pipeline if link
consistency is critical.

See: `src/agents/crossref-arbiter-agent.ts:131-136`

### RECALL failure

**Symptom**: Log message `Recall of xref-worker-N failed: <error>`.

**Impact**: The specific fixes requested by the arbiter were not applied.
Other cross-references are unaffected.

**Resolution**: Re-run the pipeline. The recalled fixes will be addressed
during the next cross-reference pass.

See: `src/agents/crossref-agent.ts:268-272`

## Resource and performance issues

### Fewer workers than expected

**Symptom**: Log shows fewer workers than the expected maximum of 4.

**Cause**: `computeMaxConcurrency()` determined that system resources cannot
support more sessions. Check the resource log:

```
Resource cap: N sessions (arbiter excluded)
```

**Resolution**:
1. Free system memory (close other applications)
2. The floor of 4 should prevent extreme serialization for cloud-hosted LLMs
3. Use `--concurrency N` to override (value is clamped to resource ceiling)

### Session hangs

**Symptom**: A worker or arbiter does not complete.

**Cause**: The LLM provider session may be stuck. There is no explicit timeout
in the cross-reference agent for `provider.prompt()` calls. Timeouts are
managed at the provider layer.

**Resolution**:
1. Check provider-level timeout configuration
2. The pipeline's overall structure will eventually move past the phase
3. Use Ctrl+C to terminate and re-run

### High token usage

The cross-reference phase can spawn 5+ LLM sessions: up to 4 workers + 1
arbiter + recalled workers. Each worker receives the full file list for
cross-reference awareness, plus its assigned file subset.

**To monitor token usage**:
1. Enable verbose logging (`--verbose`)
2. Look for prompt size in characters: `xref-worker-N: prompt X chars`
3. Token usage is tracked at the provider level (varies by provider)
4. The arbiter is lightweight (receives broadcasts, not file contents)

**To reduce token usage**:
1. Reduce the number of documentation files (improve grouping)
2. Use `--concurrency 1` to prevent parallel mode (falls back to single-agent
   if file count allows, but does not change the threshold)
3. Generate fewer documentation pages in earlier phases

## Provider-specific notes

### Rate limiting

If the LLM provider rate-limits concurrent sessions, workers may experience
delays or failures. The cross-reference agent does not implement retry logic
for rate-limited requests. Retry behavior depends on the provider
implementation.

To mitigate: reduce concurrency with `--concurrency` flag.

### Provider session timeout

The `provider.prompt()` call blocks until the LLM session completes. If a
session hangs, there is no cross-ref-level timeout. The provider layer may
implement its own timeout (see [Session Tracker](../agent-base-and-lifecycle/session-tracker.md)
for `MAX_PROMPT_TIMEOUT_MS` of 30 minutes in `src/session.ts:28`).

## Verifying cross-reference quality

After a pipeline run, check the generated documentation for:

1. **"Related Documentation" sections**: Each page should have one at the
   bottom
2. **Inline links**: Body text should link to related pages where concepts
   are mentioned
3. **Bidirectional links**: If page A links to page B, page B should link
   back to page A
4. **Relative paths**: All links should use relative paths (e.g.,
   `../auth/overview.md`)
5. **No broken links**: Verify that link targets exist in the documentation
   set

## Related documentation

- [Overview](overview.md) -- cross-reference phase architecture
- [Parallel Orchestration](parallel-orchestration.md) -- session lifecycle details
- [Message Protocol](message-protocol.md) -- broadcast routing and delivery semantics
- [Organization Agent Troubleshooting](../inter-agent-communication/troubleshooting.md) -- debugging the analogous organization phase
- [Provider Troubleshooting](../providers/troubleshooting.md) -- SSE
  subscription issues and authentication errors at the provider level
- [Session Tracker](../agent-base-and-lifecycle/session-tracker.md) -- session
  timeout values and SSE subscription failure behavior
- [Authentication Troubleshooting](../authentication/troubleshooting.md) --
  diagnosing auth expiry, re-authentication, and token management
- [CLI Troubleshooting](../cli-and-pipeline/troubleshooting.md) -- exit codes
  and pipeline-level error handling for the cross-reference phase
