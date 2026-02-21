# TSG: SSE Stream Disconnection

Diagnosing and recovering from lost broadcasts during parallel documentation
organization.

## Symptoms

- Workers complete without receiving arbiter DECISION messages
- The arbiter does not respond to worker SUGGESTION broadcasts
- Verbose logs show `SSE stream error` followed by no further relay activity
- Organization output has unresolved duplicates or broken cross-references
  that should have been caught by the arbiter

## Background

The parallel organization pass relies on the OpenCode SSE event stream to
intercept broadcast tool calls and relay messages between sessions. The SSE
relay loop in `OrganizationAgent.runParallel`
(`src/agents/organization-agent.ts:266-472`) subscribes once at the start
and iterates the stream for the duration of the pass. If the stream
disconnects, all broadcast-based coordination stops.

## Root causes

### 1. OpenCode server shutdown or restart

If the OpenCode server process restarts during a parallel pass, the SSE
connection drops. The relay loop catches the error and exits. Since the
server restarted, existing sessions may also be invalid.

**Diagnostic**: Check for OpenCode server logs indicating a restart or crash.
Verbose output will show `SSE stream error` with a connection-related message.

### 2. Network interruption (remote providers)

When using a remote model provider, network instability between the local
machine and the provider can cause the SSE connection to drop.

**Diagnostic**: Check network connectivity. Look for timeout or
connection-reset errors in the verbose output.

### 3. `event.subscribe()` failure at startup

If the initial SSE subscription fails (`src/agents/organization-agent.ts:268-275`),
the relay never starts. The warning is logged but the parallel pass continues
without broadcast coordination.

**Diagnostic**: Look for `Failed to subscribe to SSE events` in verbose
output at the start of the parallel pass.

## Why there is no auto-reconnect

The SSE stream implementation in the OpenCode SDK does not support automatic
reconnection. The `event.subscribe()` call returns a one-time async generator.
When it errors, the generator is exhausted and cannot be restarted without a
new `subscribe()` call.

The relay loop does not attempt reconnection because:

- Reconnecting would miss events that occurred during the disconnection
  (no server-side buffering or replay)
- Sessions may have progressed past the point where missed broadcasts
  are relevant
- The complexity of maintaining message ordering across reconnections
  outweighs the benefit given that disconnections are rare in practice

## Impact of lost broadcasts

| Scenario | Impact |
|----------|--------|
| Worker broadcasts SUGGESTION | Arbiter never sees it; cross-subset duplicates remain |
| Arbiter broadcasts DECISION | Target worker never receives it; files not merged/deleted |
| Worker broadcasts RENAMED | Arbiter does not know about rename; may issue stale decisions |
| Worker broadcasts ACK | Arbiter does not know action completed; may re-issue or RECALL unnecessarily |

Lost DECISION messages are the most impactful because they result in
operations that never execute. Lost informational messages (RENAMED, ACK)
are less critical because the pipeline discovers the final file set by
scanning the disk.

## Diagnostic steps

1. **Run with `--verbose`** to see SSE relay activity. Every intercepted
   broadcast is logged with the sender label and message content.

2. **Check for the relay start message**: `SSE relay started` should appear
   early in the verbose output. If it is missing, the subscription failed.

3. **Check for relay activity**: Lines like `Relayed to org-worker-1` or
   `Relayed to arbiter` confirm the relay is working. If these stop
   appearing mid-run, the stream disconnected.

4. **Check for the error message**: `SSE stream error: <details>` indicates
   when and why the stream failed.

5. **Check MCP server health**: If the broadcast MCP server itself crashed
   (not the SSE stream), agents cannot call the broadcast tool. Look for
   tool call errors in the OpenCode server logs. The SSE relay would still
   be running but would have nothing to intercept.

## Mitigation

### Re-run the organization pass

The simplest recovery is to re-run `hem` with the same parameters. The
organization pass is idempotent -- it reads all documentation files and
reorganizes them. A clean run with a stable SSE connection will resolve
any issues from the previous run.

### Check system resources

SSE disconnections can be caused by resource exhaustion (file descriptor
limits, memory pressure). Ensure the system has adequate resources for the
number of concurrent sessions.

### Monitor inotify limits (Linux)

On Linux, the filesystem watcher used by the DecisionQueue also consumes
inotify watchers. If the system runs out of inotify watchers, other
file-descriptor-dependent operations (including SSE) may be affected.
Check `cat /proc/sys/fs/inotify/max_user_watches` and increase if needed.

## Related documentation

- [Organization Agent](../parallel-coordination/organization-agent.md) --
  SSE relay implementation
- [Broadcast MCP Server](../parallel-coordination/broadcast-mcp-server.md) --
  How the broadcast tool works
- [Parallel Coordination Overview](../parallel-coordination/overview.md) --
  Architecture context
