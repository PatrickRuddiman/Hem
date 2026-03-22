# Troubleshooting & Operations

Operational guidance for diagnosing issues in Hem's inter-agent communication
layer. All issues in this guide relate to the parallel organization pass
(file count > 8). For cross-reference phase troubleshooting, see [Cross-Reference Parallel Orchestration](../cross-references/parallel-orchestration.md) which follows a similar parallel pattern.

## Broadcast tool call failures

**Symptom:** Agent logs show a tool error when calling `broadcast()`, or the
orchestrator's SSE relay never detects the broadcast.

**Possible causes:**

1. **MCP server not running.** The `hem-broadcast` MCP server may have crashed
   or failed to start. Check stderr for `[hem-broadcast] Fatal: ...`. OpenCode
   should restart it automatically, but if the restart also fails, agents will
   see tool errors.

2. **Tool name mismatch.** The orchestrator matches
   `part.tool === "hem-broadcast_broadcast"` in SSE events. If the MCP server
   name in `opencode.json` is changed from `"hem-broadcast"`, the composite
   tool name changes and the relay will not detect broadcasts.
   See: `src/agents/organization-agent.ts:47`

3. **SSE subscription failed.** If `client.event.subscribe()` threw an error (see [SSE Subscription and Graceful Degradation](../exploration-and-documentation/session-management.md#sse-subscription-and-graceful-degradation)),
   the relay loop never started. Check for the log line
   `[org-parallel] Failed to subscribe to SSE events: ...`.

**Resolution:**

- Verify the MCP server configuration in the OpenCode config matches
  `hem-broadcast` as the server name.
- Check that the broadcast MCP server binary exists at `dist/broadcast-mcp.js`.
- Enable verbose mode to see all SSE events and relay activity.

## SSE relay issues

**Symptom:** Agents call `broadcast()` successfully (get `{ status: "sent" }`
back) but target agents never receive the message.

**Possible causes:**

1. **Sender not in `allSessions` map.** The relay looks up the sender by
   session ID. If the session was not registered (e.g., a recalled worker
   whose session ID was not added to `allSessions`), the broadcast is ignored.

2. **Target session already completed.** The relay filters out sessions in
   `completedSessions`. If the target worker finished before the message was
   relayed, it will not receive it.

3. **`promptAsync` failed silently.** Relay errors are caught and logged but
   not retried. If the target session was killed between target selection and
   relay, the message is lost.

4. **SSE stream dropped.** The async generator from `client.event.subscribe()`
   can end unexpectedly on network issues. The relay loop exits and no further
   events are processed. Check for the log line
   `[org-parallel] SSE stream error: ...`.

**Resolution:**

- Enable verbose mode to trace all relay activity.
- Look for `Broadcast from <label>: <message>` followed by
  `Relayed to <target>` or `Relay to <target> failed`.
- If the SSE stream dropped, the only recovery is to restart the pipeline.

## Filesystem watcher issues

**Symptom:** DELETEs blocked by the [Decision Queue](decision-queue.md) are not
released when the merge target file is written. They are eventually released by
the 60-second timeout instead.

**Possible causes:**

1. **Destination directory did not exist at queue start.** The watcher is started
   in `decisionQueue.start()`, which is called before workers begin. If the
   directory does not exist yet, `fs.watch` fails and the queue falls back to
   timeout-only mode. Check for:
   `[decision-queue] Could not start watcher -- using timeout fallback`.

2. **Platform-specific `fs.watch` behavior.** On Linux, recursive `fs.watch`
   requires Node.js 19+ (inotify-based). On older Node.js versions, the
   recursive option may silently fail. The `filename` argument in the callback
   may also be `null` on some platforms; the queue guards against this but the
   event is effectively lost.

3. **Watcher error suppressed.** The watcher has an `error` event handler that
   silently ignores errors (e.g., `ENOENT` if the watched directory is
   deleted). If the directory is removed and recreated during the organization
   pass, the watcher may stop receiving events.

4. **Path normalization mismatch.** The watcher normalizes backslashes to
   forward slashes, but if the `blockedBy` path uses a different format than
   what `fs.watch` reports, the match will fail.

**Resolution:**

- Ensure the destination directory exists before `decisionQueue.start()` is
  called.
- Verify Node.js version is 19+ for Linux recursive `fs.watch` support.
- If watcher-based release is unreliable, the 60-second timeout provides a
  safe fallback. Adjust `QUEUE_TIMEOUT_MS` if needed.
- Enable verbose mode to see `[decision-queue]` log lines showing file change
  detection and release events.

## Arbiter issues

**Symptom:** The arbiter does not issue DECISION messages, or its DECISIONs
are malformed and not parsed by the Decision Queue.

**Possible causes:**

1. **Arbiter session creation failed.** Check for
   `Failed to create arbiter session: ...`. This is fatal and halts the
   parallel pass.

2. **Initial prompt not sent.** The `promptAsync` call in `run()` is
   fire-and-forget. If it fails silently (unlikely but possible on network
   issues), the arbiter's context is empty and it cannot coordinate.

3. **DECISION format mismatch.** The Decision Queue parser expects:
   `DECISION: @org-worker-N <VERB> <args>`. If the LLM produces a slightly
   different format (e.g., missing the `@` prefix, using a different worker
   label format), the parser returns `undefined` and the message is relayed
   directly without sequencing.

4. **Auth expiry during wrap-up.** The arbiter's `wrapUp()` is non-fatal (see [AuthExpiredError Propagation](../exploration-and-documentation/session-management.md#authexpirederror-propagation)).
   If auth expires, wrap-up is skipped and the arbiter may not issue final
   DECISIONs.

**Resolution:**

- Enable verbose mode and check arbiter log lines (`[arbiter] ...`).
- For format issues, the prompt at `src/agents/arbiter-agent.ts:188-380`
  defines the expected format. Verify the LLM is following instructions.
- Auth expiry during wrap-up is informational only -- workers have already
  completed their work.

## Orphaned sessions

**Symptom:** OpenCode sessions remain active after the pipeline completes or
crashes.

**Possible causes:**

1. **Crash before cleanup.** If the orchestrator process exits unexpectedly
   between session creation and the `finally` block in `runParallel()`,
   sessions are left running.

2. **Subagent sessions not tracked.** Only subagents whose `session.created`
   event is received before the SSE loop ends are tracked. Late subagent
   spawns may be missed.

3. **Kill failure.** `killSession()` calls `abort` then `delete`. If `delete`
   fails (logged as a warning), the session persists.

**Resolution:**

- OpenCode sessions persist until the OpenCode server is shut down. Restarting
  the OpenCode server cleans up all sessions.
- The `finally` block in `runParallel()` should handle normal cleanup. For
  crash scenarios, external process supervision (e.g., systemd, Docker restart
  policies) should restart the OpenCode server.
- Monitor for `Failed to delete session` log lines.

## Worker completion order

**Symptom:** Workers complete in an unexpected order, or some workers take
significantly longer than others.

Workers run via `Promise.allSettled` -- all N worker promises are launched
concurrently. Completion order depends on:

- Number of files assigned (balanced by round-robin, but +-1 file difference)
- Complexity of assigned files (some files need more reorganization)
- DECISION messages from the arbiter (MERGE/DELETE adds work)
- Model response latency (variable per request)

This is expected behavior. The orchestrator waits for all workers via
`Promise.allSettled` regardless of order, and the arbiter wrap-up only runs
after every worker has finished.

## Timeout tuning

The Decision Queue's default timeout is 60 seconds (`QUEUE_TIMEOUT_MS`). This
covers the typical case where a MERGE takes 10-30 seconds for the LLM to
process. If you observe:

- **DELETEs timing out regularly**: The merge target is not being written within
  60 seconds. This may indicate model slowness or merge failures. Consider
  increasing the timeout.
- **Pipeline feels slow**: If timeouts are the bottleneck (visible in verbose
  logs as `Releasing DELETE ... (timeout)`), the filesystem watcher may not be
  working. Fix the watcher issue rather than reducing the timeout.

The timeout is configurable via the `timeoutMs` option in the `DecisionQueue`
constructor. Currently the orchestrator passes `undefined` to use the default.

See: `src/decision-queue.ts:39` and `src/agents/organization-agent.ts:258`

## Monitoring checklist

When running the parallel organization pass, enable verbose mode and check for
these key log lines:

| Log pattern | Meaning |
|-------------|---------|
| `[org-parallel] Splitting N files across M workers + 1 arbiter` | Parallel mode activated |
| `[org-parallel] SSE relay started` | Event stream connected |
| `[org-parallel] Broadcast from <label>: ...` | Broadcast intercepted |
| `[org-parallel] Relayed to <label>` | Message delivered |
| `[org-parallel] Relay to <label> failed` | Delivery failure |
| `[decision-queue] MERGE ... pending read recorded` | MERGE tracked |
| `[decision-queue] DELETE ... queued` | DELETE blocked |
| `[decision-queue] Releasing DELETE ... (fs-watch)` | Watcher release |
| `[decision-queue] Releasing DELETE ... (timeout)` | Timeout release |
| `[decision-queue] Releasing DELETE ... (worker-complete)` | Worker done |
| `[arbiter] initial prompt sent` | Arbiter ready |
| `[arbiter] wrap-up response` | Arbiter finished |
| `[org-parallel] Killed session <label>` | Session cleaned up |

## Related documentation

- [Overview](overview.md) -- architecture context
- [Broadcast MCP Server](broadcast-mcp-server.md) -- MCP server details
- [Decision Queue](decision-queue.md) -- sequencing internals
- [Arbiter Agent](arbiter-agent.md) -- arbiter lifecycle
- [Organization Agent](organization-agent.md) -- orchestrator details
- [Message Routing](message-routing.md) -- routing rules
- [Session Management](../exploration-and-documentation/session-management.md) -- `SessionTracker`, `promptAndWait`, SSE subscription, and `AuthExpiredError` propagation
- [Resource Management](../cli-and-pipeline/resource-management.md) -- `computeOrgWorkers()` and `computeMaxConcurrency()` that determine worker count
- [Cross-Reference Parallel Orchestration](../cross-references/parallel-orchestration.md) -- analogous parallel architecture for the cross-reference phase
- [Output Management](../terminal-ui-and-progress/output-management.md) -- destination directory management and `removeEmptyDirs()` post-cleanup
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- terminal UI rendering during the `organization` phase
- [LLM Grouping Agent](../discovery-and-grouping/llm-grouping-agent.md) -- upstream grouping agent whose failures may affect downstream organization
- [Exploration Agent](../exploration-and-documentation/exploration-agent.md) -- upstream agent whose session issues may surface during pipeline debugging
- [Index Agent](../post-processing/index-agent.md) -- post-processing agent whose session and auth issues are covered by the same debugging patterns
- [Integration Reference](../terminal-ui-and-progress/integration-reference.md) -- Ink and React details for debugging rendering issues during organization phase
