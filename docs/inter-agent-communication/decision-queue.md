# Decision Queue

The `DecisionQueue` prevents race conditions when the arbiter issues a MERGE
and a DELETE for the same source file. It ensures the MERGE completes (the worker
reads the source and writes the merged target) before the DELETE removes the
source. This pattern is analogous to the [session state tracking](../cross-references/parallel-orchestration.md#session-state-machine) in the cross-reference phase, where session completion gates subsequent operations.

## What problem it solves

During parallel organization, the arbiter frequently resolves duplicates with a
two-step pattern:

1. `DECISION: @org-worker-2 MERGE auth/api-keys.md INTO auth/overview.md`
2. `DECISION: @org-worker-2 DELETE auth/api-keys.md`

Both decisions are broadcast in quick succession. Without sequencing, the DELETE
could be relayed and executed before the worker finishes reading the source file
for the MERGE, destroying content that has not yet been merged.

The `DecisionQueue` solves this by:

- Recording which source files have pending MERGE reads
- Holding back DELETEs that target those files
- Releasing held DELETEs once the merge target file is written to disk

See: `src/decision-queue.ts`

## State machine

The queue operates as a per-file state machine. Each source file mentioned in a
MERGE transitions through states that determine whether a DELETE on that file is
relayed or held:

```mermaid
stateDiagram-v2
    [*] --> Idle: No pending MERGE

    Idle --> PendingRead: MERGE src INTO dst received
    note right of PendingRead: src recorded in pendingReads Map<br/>MERGE relayed immediately

    PendingRead --> Idle: fs.watch detects dst written
    PendingRead --> Idle: Worker completes
    PendingRead --> Idle: 60s timeout

    state PendingRead {
        [*] --> Blocked: DELETE src received
        Blocked --> Released: Release trigger fires
        note right of Blocked: DELETE held in queue[]<br/>Timer started
    }

    note right of Idle: DELETE relayed immediately<br/>(no pending MERGE)
```

**States:**

- **Idle** -- No pending MERGE for this file. DELETEs are relayed immediately.
- **PendingRead** -- A MERGE referencing this file as the source has been relayed.
  The file is tracked in the `pendingReads` Map (source path to merge target path).
  Any DELETE targeting this source is blocked.
- **Blocked** -- A DELETE for a file with a pending MERGE has been received. It is
  stored in the `queue` array with a timeout timer. The DELETE waits for a release
  trigger.
- **Released** -- A release trigger fired. The DELETE is relayed to the worker,
  removed from the queue, and the `pendingReads` entry is cleared.

## DECISION message parsing

The queue relies on `parseDecision()` to convert raw broadcast messages into
structured `DecisionAction` objects. The parser uses regex matching against
four patterns:

| Pattern | Regex | Extracted fields |
|---------|-------|-----------------|
| MERGE | `DECISION: @org-worker-N MERGE <src> INTO <dst>` | worker, src, dst |
| DELETE | `DECISION: @org-worker-N DELETE <filepath>` | worker, filePath |
| UPDATE-LINKS | `DECISION: @org-worker-N UPDATE-LINKS <filepath>` | worker, filePath |
| Freeform | `DECISION: @org-worker-N <anything>` | worker |

The patterns are matched in order (MERGE, DELETE, UPDATE-LINKS, freeform), and
the first match wins. Messages that do not start with `DECISION:` return
`undefined`.

**`@all-workers` bypass:** The regex patterns only match `@org-worker-\d+`.
Messages addressed to `@all-workers` intentionally return `undefined` from
`parseDecision()`, which means they skip the queue entirely and are relayed
directly by the SSE relay loop. This is correct because `@all-workers` messages
are informational broadcasts that do not require file-based sequencing.

See: `src/decision-queue.ts:57-88`

## How each decision type is handled

| Decision | Queue behavior | Rationale |
|----------|---------------|-----------|
| MERGE | Relayed immediately; source file added to `pendingReads` | The worker needs to receive the instruction to start the merge |
| DELETE | Queued if source has a pending MERGE; relayed immediately otherwise | Prevents deleting a file before its content has been read |
| UPDATE-LINKS | Relayed immediately | Link updates do not destroy content |
| Freeform | Relayed immediately | Arbitrary instructions have no sequencing requirement |

See: `src/decision-queue.ts:222-257` (`handleDecision` method)

## Release triggers

Three mechanisms can release a blocked DELETE:

### 1. Filesystem watcher (`fs.watch`)

The queue starts a recursive filesystem watcher on the documentation destination
directory (see [Output Management](../terminal-ui-and-progress/output-management.md) for how this directory is managed). When the merge target file is written (detected by a change event
matching `blockedBy`), all DELETEs waiting on that target are released.

The watcher uses Node.js's callback-based `fs.watch` (not the async iterator
from `fs/promises`) so it can be `.close()`d cleanly during shutdown.

**Platform behavior:** Recursive `fs.watch` is natively supported on macOS and
Windows. On Linux, recursive support was added in Node.js 19+ using inotify.
The `filename` argument may not always be provided on all platforms; the callback
guards against this with `if (!filename) return`. Path separators are normalized
to forward slashes to handle Windows-style backslashes.

See: `src/decision-queue.ts:169-197` (`start` method)

### 2. Worker completion

When a worker's `promptAndWait` resolves (see [session management](../exploration-and-documentation/session-management.md#promptandwait)), the orchestrator calls
`decisionQueue.releaseForWorker(label)`. This releases any queued DELETEs whose
`target.label` matches the completed worker. The rationale: if the worker
finished, its MERGE must have completed (or failed), so holding the DELETE
further serves no purpose. This is similar to the [worker completion and session teardown](../cross-references/parallel-orchestration.md#step-6-worker-completion-and-session-teardown) pattern in the cross-reference phase.

See: `src/decision-queue.ts:264-274` and `src/agents/organization-agent.ts:563`

### 3. Timeout

Each queued DELETE gets a `setTimeout` set to `QUEUE_TIMEOUT_MS` (default:
60,000 ms). If neither the filesystem watcher nor worker completion releases the
DELETE within 60 seconds, the timeout fires and releases it unconditionally.

This prevents permanent blocking when:

- The filesystem watcher fails to start (e.g., the destination directory does not
  exist yet)
- The `fs.watch` event is missed due to platform-specific quirks
- The merge worker encounters an error and never writes the target file

The timeout is configurable via the `timeoutMs` constructor option.

See: `src/decision-queue.ts:39` and `src/decision-queue.ts:300-302`

## Lifecycle
The `DecisionQueue` is instantiated once per `runParallel()` invocation:

1. **Construction** -- The queue is created with the destination path, a relay
   callback (which wraps `promptAsync`), and an optional timeout override.
2. **`start()`** -- Starts the filesystem watcher. Called before the SSE relay
   loop begins processing events. If `fs.watch` fails (e.g., directory not yet
   created), the queue logs a warning and continues -- timeouts and worker
   completion still work as fallbacks.
3. **Processing** -- The SSE relay loop calls `handleDecision()` for each parsed
   DECISION from the arbiter.
4. **Worker completion** -- The orchestrator calls `releaseForWorker()` as
   each worker finishes.
5. **`stop()`** -- Called in the `finally` block of `runParallel()`. Closes the
   filesystem watcher and releases all remaining queued DELETEs unconditionally.

See: `src/agents/organization-agent.ts:238-260` (construction) and
`src/agents/organization-agent.ts:478` (start) and
`src/agents/organization-agent.ts:614` (stop)

## Failure modes

| Scenario | Behavior |
|----------|----------|
| `fs.watch` cannot start | Queue logs warning, continues without watcher. Timeouts and worker completion still release items. |
| `fs.watch` event missed | The 60-second timeout releases the blocked DELETE. |
| Relay callback (`promptAsync`) fails | Error is caught and logged. The DELETE is removed from the queue regardless (fire-and-forget). |
| Worker crashes before completing MERGE | Worker completion callback fires (Promise rejection is caught by `Promise.allSettled`), releasing queued DELETEs for that worker. |
| Queue `stop()` called with items pending | All items are released immediately via `releaseAll("stop")`. |
| Multiple DELETEs blocked on the same MERGE target | All are released together when the target file is written. |

## Concurrency safety

The queue runs in a single-threaded Node.js event loop, so there are no true
race conditions between the SSE relay loop, filesystem watcher callbacks, and
timeout callbacks. However, the design is careful about:

- **Mutation during iteration**: `releaseAll()` copies the queue array before
  iterating to avoid issues when `release()` splices items from the array.
- **Double release**: `release()` checks `indexOf` and returns early if the
  item has already been removed, preventing duplicate relay calls.
- **Timer cleanup**: `clearTimeout` is called on every release, even on the
  timeout path itself, to prevent stale timer references.

## Related documentation

- [Overview](overview.md) -- architecture context
- [Message Routing](message-routing.md) -- how DECISION messages reach the queue
- [Arbiter Agent](arbiter-agent.md) -- the agent that issues MERGE/DELETE decisions
- [Troubleshooting](troubleshooting.md#filesystem-watcher-issues) -- fs.watch debugging
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAndWait` whose completion triggers `releaseForWorker()`
- [Output Management](../terminal-ui-and-progress/output-management.md) -- destination directory management and `removeEmptyDirs()` post-cleanup
- [Parallel Worker Orchestration](../cross-references/parallel-orchestration.md) -- similar parallel coordination pattern in the cross-reference phase
- [Per-Agent Permission Matrix](../providers/permission-matrix.md) -- org agent's extended `rm` permission that enables DELETE execution
- [Cross-Reference Message Protocol](../cross-references/message-protocol.md) -- explains why the cross-reference system uses its own broadcast protocol instead of DecisionQueue
