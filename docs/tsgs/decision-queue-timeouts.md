# TSG: Decision Queue Timeouts

Diagnosing and resolving issues with queued MERGE/DELETE operations timing
out or failing to release during parallel documentation organization.

## Symptoms

- Verbose logs show `timeout` as the release reason for queued DELETE
  operations
- DELETE operations execute before their corresponding MERGE completes
- Workers report file-not-found errors when reading files for merge
- Verbose logs show `Watcher failed to start` at the beginning of the
  parallel pass
- The parallel pass takes significantly longer than expected (operations
  waiting for 60-second timeouts instead of filesystem triggers)

## Background

The `DecisionQueue` (`src/decision-queue.ts`) sequences MERGE and DELETE
operations to prevent a race condition where a DELETE removes a file before
a MERGE has finished reading it. Queued DELETEs are released by one of
three triggers: filesystem watcher, worker completion, or a 60-second
timeout. When the first two triggers fail, all queued operations wait for
the full timeout before executing.

See [Decision Queue](../parallel-coordination/decision-queue.md) for the
full design.

## Root causes

### 1. Filesystem watcher failed to start

If `fs.watch` throws during `start()`, the queue falls back to
timeout-only mode. Common causes:

- **Destination directory does not exist yet** when `start()` is called
  (the directory is created by the pipeline, but timing issues could cause
  the watcher to start before creation)
- **inotify watcher limit exhausted** (Linux): The system has run out of
  inotify watchers. Check with:
  `cat /proc/sys/fs/inotify/max_user_watches`
- **Permission denied** on the destination directory

**Diagnostic**: Look for a watcher start failure message in verbose output
near the beginning of the parallel pass.

### 2. Watcher not detecting file changes

The watcher is running but not firing for merge target writes. Causes:

- **NFS or network filesystem**: `fs.watch` does not reliably detect
  changes on network-mounted filesystems
- **Docker volume mount**: Container-to-host volume mounts may not
  propagate filesystem events
- **Filename not provided by platform**: On some platforms, the `filename`
  argument to the watcher callback may be `null`, preventing the queue
  from matching the event to a pending merge

**Diagnostic**: If timeouts are firing for operations where the merge target
file clearly exists on disk, the watcher is likely not detecting changes.

### 3. Merge operation genuinely slow

In rare cases, the merge worker may take longer than 60 seconds to complete
the merge. This could happen if:

- The worker's LLM response is slow (provider latency, rate limiting)
- The worker is processing multiple DECISION messages in sequence
- The merge involves a very large file

**Diagnostic**: Check the worker's verbose output for timing between
receiving the MERGE decision and completing the write.

### 4. Worker stuck or unresponsive

If the merge worker's `promptAndWait` never resolves, neither the filesystem
trigger nor the worker-completion trigger will fire. The DELETE will wait
for the full timeout.

**Diagnostic**: Check if the worker session is still active. Look for any
output from the worker in verbose logs. See
[TSG: Worker Session Failures](./worker-session-failures.md).

## Impact of timeout-based release

When a DELETE is released by timeout instead of a confirmed trigger:

| Scenario | Outcome |
|----------|---------|
| MERGE completed before timeout | DELETE executes correctly (timeout was unnecessary wait) |
| MERGE still in progress at timeout | DELETE may remove a file the merge worker is reading |
| MERGE never executed | DELETE executes on a file that was never merged (content lost) |

The third scenario is the most damaging. It can occur if the merge worker
received the DECISION but failed silently, or if the SSE relay lost the
MERGE message.

## Diagnostic steps

1. **Run with `--verbose`** and look for decision queue log messages:
    - `handleDecision: MERGE ...` -- MERGE was received and recorded
    - `handleDecision: DELETE ... (queued, pending merge)` -- DELETE was
      queued behind a MERGE
    - `Released: ... reason=watch` -- Filesystem watcher triggered release
    - `Released: ... reason=worker` -- Worker completion triggered release
    - `Released: ... reason=timeout` -- 60-second timeout triggered release
    - `Released: ... reason=stop` -- Queue was stopped (cleanup)

2. **Check the release reason distribution**: If most releases are
   `reason=timeout`, the filesystem watcher is likely not working.

3. **Verify the filesystem type**: Run `df -T <destination-path>` to check
   if the destination is on a local filesystem or a network mount.

4. **Check inotify limits** (Linux only):
    - Current limit: `cat /proc/sys/fs/inotify/max_user_watches`
    - Current usage: `find /proc/*/fd -lname anon_inode:inotify 2>/dev/null | wc -l`
    - Increase if needed: `sysctl fs.inotify.max_user_watches=524288`

## Mitigation

### Increase the timeout

If merge operations legitimately take longer than 60 seconds, consider
modifying the timeout. The `DecisionQueue` constructor accepts a
`timeoutMs` parameter. Currently, `OrganizationAgent` passes `undefined`
to use the default.

### Ensure local filesystem

Run Hem with the destination directory on a local filesystem (ext4, APFS,
NTFS) rather than a network mount or Docker volume for reliable filesystem
event detection.

### Re-run the organization pass

If content was lost due to a premature DELETE, re-run the full `hem`
pipeline. The documentation agents will regenerate files, and a clean
organization pass will sequence operations correctly.

## Related documentation

- [Decision Queue](../parallel-coordination/decision-queue.md) -- Full
  design and sequencing protocol
- [Organization Agent](../parallel-coordination/organization-agent.md) --
  How decisions flow through the SSE relay
- [TSG: Worker Session Failures](./worker-session-failures.md) -- Stuck
  workers that prevent completion triggers
