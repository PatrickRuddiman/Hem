# Decision Queue

How Hem prevents race conditions between MERGE and DELETE operations during
parallel documentation organization.

## What it does

The `DecisionQueue` (`src/decision-queue.ts`) solves a critical race condition
in the parallel organization pass. When the arbiter issues a MERGE and DELETE
for the same source file, the worker performing the MERGE must finish reading
the source file before the worker performing the DELETE removes it. Without
sequencing, the DELETE could execute first, causing the MERGE to fail because
its source file no longer exists.

## Why it exists

Consider this scenario:

1. Arbiter sends: `DECISION: @org-worker-1 MERGE auth/api-keys.md INTO auth/overview.md`
2. Arbiter sends: `DECISION: @org-worker-2 DELETE auth/api-keys.md`

Both decisions are relayed nearly simultaneously. If worker-2 deletes
`auth/api-keys.md` before worker-1 reads it for the merge, the merge fails.
The DecisionQueue ensures the DELETE waits until the MERGE completes.

## How it works

### Three-step protocol

```mermaid
stateDiagram-v2
    [*] --> NoRead: Initial state
    NoRead --> PendingRead: MERGE issued for source file
    PendingRead --> PendingRead: DELETE queued (blocked)
    PendingRead --> Released: fs.watch detects target written
    PendingRead --> Released: Worker completes
    PendingRead --> Released: 60s timeout expires
    Released --> [*]: DELETE relayed to worker
    NoRead --> [*]: DELETE relayed immediately (no MERGE pending)
```

1. **MERGE `src` INTO `dst`** — Relayed to the target worker immediately. The
   queue records that `src` has a pending read (the merge worker needs to read
   it). A filesystem watcher monitors `dst` for changes.

2. **DELETE `filepath`** — If `filepath` has a pending MERGE read, the DELETE
   is queued (blocked). Otherwise, it is relayed immediately.

3. **UPDATE-LINKS / free-form** — Always relayed immediately. These decisions
   do not involve file-level sequencing.

### Release triggers

A queued DELETE is released (relayed to the worker) when any of these three
conditions fires first:

| Trigger | Mechanism | Confidence |
|---------|-----------|------------|
| **Filesystem watcher** | `fs.watch` detects the merge target file being written | High — direct confirmation |
| **Worker completion** | The merge worker's `promptAndWait` resolves; `releaseForWorker()` is called | Medium — worker may have finished without writing |
| **Timeout** | 60-second deadline expires (configurable via `opts.timeoutMs`) | Fallback — no confirmation the MERGE completed |

### Decision routing flow

```mermaid
flowchart TD
    A[Arbiter broadcasts DECISION] --> B{Is it a DECISION\nwith @org-worker-N?}
    B -->|No| C[Direct SSE relay\nto all workers]
    B -->|Yes| D{parseDecision}
    D -->|MERGE| E[Record pending read\nRelay immediately]
    D -->|DELETE| F{Source file has\npending MERGE?}
    F -->|Yes| G[Queue DELETE\nStart timeout timer]
    F -->|No| H[Relay immediately]
    D -->|UPDATE-LINKS| H
    D -->|freeform| H
    G --> I{Wait for release trigger}
    I -->|fs.watch| J[Release: relay DELETE]
    I -->|Worker complete| J
    I -->|Timeout 60s| J
```

## Decision parsing

The `parseDecision` function (`src/decision-queue.ts:72-88`) uses regex
patterns to parse arbiter DECISION messages into structured actions:

| Pattern | Kind | Extracted fields |
|---------|------|------------------|
| `DECISION: @org-worker-N MERGE src INTO dst` | `merge` | worker, src, dst |
| `DECISION: @org-worker-N DELETE filepath` | `delete` | worker, filePath |
| `DECISION: @org-worker-N UPDATE-LINKS filepath` | `update-links` | worker, filePath |
| `DECISION: @org-worker-N ...` | `freeform` | worker |

### Why `@all-workers` decisions bypass the queue

The `parseDecision` regex only matches `@org-worker-\d+`. When a DECISION uses
`@all-workers`, `parseDecision` returns `undefined`, and the message is
broadcast directly to all workers via the SSE relay without passing through the
DecisionQueue. This is correct because:

- `@all-workers` decisions are informational or convention-setting
- They do not involve file-specific operations that need sequencing
- Routing them through the queue would require tracking per-worker state for
  a broadcast that goes to everyone

## Filesystem watcher details

### How it starts

The `start()` method creates a recursive `fs.watch` on the destination
directory:

```
watch(this.destPath, { recursive: true }, (eventType, filename) => { ... })
```

### Platform behavior

Node.js `fs.watch` with `{ recursive: true }` has platform-specific behavior:

| Platform | Backend | Recursive support | Reliability |
|----------|---------|-------------------|-------------|
| **Linux** | inotify | Supported (Node 19+) | Generally reliable; may miss events on NFS mounts |
| **macOS** | FSEvents | Fully supported | Reliable |
| **Windows** | ReadDirectoryChangesW | Fully supported | Reliable |

Known limitations (from Node.js documentation):

- The `filename` argument is not always provided on all platforms
- On Linux, recursive watching uses inotify watchers which are a limited
  system resource (`fs.inotify.max_user_watches`)
- `fs.watch` may report multiple events for a single file change
- Network filesystems (NFS, SMB) and Docker volume mounts may not emit
  events reliably

### What happens if the watcher fails to start

If `fs.watch` throws (e.g., the directory does not exist yet, or the system
has exhausted inotify watchers), the `start()` method catches the error and
continues without the watcher. In this degraded mode:

- Queued decisions are released **only** by the timeout (60 seconds default)
  or worker completion callbacks
- There is no direct filesystem confirmation that a merge completed
- This is a graceful degradation — the system still works, just with higher
  latency for DELETE operations

See [TSG: Decision Queue Timeouts](../tsgs/decision-queue-timeouts.md) for
diagnosing this situation.

### Performance impact

The recursive watcher monitors the entire documentation destination directory.
For typical Hem runs (tens to low hundreds of files), the performance impact
is negligible. For very large directories (thousands of files), inotify on
Linux may consume significant watcher slots. The watcher is stopped in the
`finally` block of `runParallel()`, ensuring resources are released promptly.

## The 60-second timeout

The `QUEUE_TIMEOUT_MS` constant defaults to 60,000 milliseconds (60 seconds).
After this period, a queued DELETE is released regardless of whether the MERGE
completed.

### Configuring the timeout

The timeout is configurable via the constructor:

```
new DecisionQueue({
  destPath: destinationPath,
  relay: async (target, text) => { ... },
  timeoutMs: 120_000, // 2 minutes instead of default 60s
})
```

Currently, Hem passes `timeoutMs: undefined` to use the default.

### What happens if a MERGE takes longer than 60 seconds

If the merge worker has not finished reading the source file within 60
seconds, the DELETE is released anyway. This means the source file may be
deleted while the merge worker is still reading it, potentially causing:

- The merge worker fails to read the file (file not found error)
- The merge produces incomplete content
- The worker logs an error but continues with other tasks

In practice, 60 seconds is generous for a merge operation (reading one file
and writing merged content into another). If merges consistently take longer
than 60 seconds, this may indicate a stuck session rather than a genuinely
slow operation. See [TSG: Decision Queue Timeouts](../tsgs/decision-queue-timeouts.md).

## Cleanup and lifecycle

| Method | When called | What it does |
|--------|-------------|--------------|
| `start()` | Before SSE relay loop | Creates filesystem watcher |
| `stop()` | In `finally` block of `runParallel()` | Closes watcher, releases all queued items |
| `releaseForWorker(label)` | When a worker completes | Releases decisions targeting that worker |

The `stop()` method releases all remaining queued decisions with reason
`"stop"`, ensuring no operations are permanently blocked if the pass ends
before all triggers fire.

## Related documentation

- [Parallel Coordination Overview](./overview.md) — Architecture and lifecycle
- [Organization Agent](./organization-agent.md) — How decisions flow through
  the SSE relay
- [Arbiter Agent](./arbiter-agent.md) — How the arbiter issues MERGE/DELETE
  pairs
- [TSG: Decision Queue Timeouts](../tsgs/decision-queue-timeouts.md) —
  Troubleshooting timeout and watcher issues
