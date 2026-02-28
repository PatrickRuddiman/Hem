# Organization agent

The `OrganizationAgent` is the top-level orchestrator for Hem's post-generation
documentation organization pass. It reviews all generated documentation files,
restructures them for consistency, and deduplicates content. For large file sets,
it runs multiple parallel workers coordinated by an [arbiter](arbiter-agent.md)
through the [broadcast relay](broadcast-mcp-server.md).

## What it does

After all documentation agents finish writing files, the organization agent:

1. Reviews every generated documentation file
2. Deduplicates overlapping content across files
3. Enforces consistent naming (kebab-case) and directory structure
4. Fixes internal links broken by renames or moves
5. Removes redundant files entirely (no redirect stubs)

The pipeline discovers the final file set by scanning disk afterward (see [Output Management -- File Scanning](../terminal-ui-and-progress/output-management.md#file-scanning)) -- the
organization agent's edits are the authoritative output.

See: `src/agents/organization-agent.ts`

## Parallel vs. single-agent mode

The agent automatically selects execution mode:

- **Single-agent mode** (`runSingle`): 8 or fewer files. One session handles
  everything sequentially. No broadcast, arbiter, or [decision queue](decision-queue.md).
- **Parallel mode** (`runParallel`): More than 8 files. Work is split across
  N workers with an [arbiter](arbiter-agent.md) coordinator.

The threshold is defined by `PARALLEL_THRESHOLD = 8` at
`src/agents/organization-agent.ts:34`.

### Why 8 files?

Below 8 files, a single LLM session can review all content within its context
window without losing coherence. Above 8, the combined file content risks
exceeding practical context limits, and splitting work across parallel workers
yields faster completion.

## Concurrency limits

The number of parallel workers is determined by:

```
effectiveMaxWorkers = min(MAX_WORKERS, computeMaxConcurrency())
numWorkers = min(effectiveMaxWorkers, fileCount)
```

Where:

- `MAX_WORKERS = 4` -- hard ceiling on worker count
- `computeMaxConcurrency()` -- resource-aware cap from `src/resources.ts`:
  `min(freemem / 512MB, cpuCount / 2)`, always at least 1
- `fileCount` -- no more workers than files

The **arbiter is excluded** from this cap. It is a lightweight agent that does
not edit files, so its resource footprint is minimal.

See: `src/agents/organization-agent.ts:36-41` and `src/resources.ts`

### `computeMaxConcurrency()` details

The `computeMaxConcurrency()` function in `src/resources.ts` calculates a
resource-aware concurrency ceiling:

```
maxConcurrency = min(freemem / 512MB, cpuCount / 2)
```

The result is always at least 1, ensuring at least one worker can run regardless
of system resources. Both `freemem` and `cpuCount` are read from the `os`
module at call time.

**User override behavior**: If the user passes a `--concurrency` flag, the
user's value is **clamped** to the computed maximum -- it can lower but never
exceed the resource-based ceiling. This prevents users from requesting more
workers than the system can support, which would cause memory pressure or
excessive context switching.

The arbiter session is excluded from the concurrency count because it does not
edit files and has a minimal resource footprint (it only reads broadcast
messages and issues short DECISION responses).

See: `src/resources.ts:1-67`

## File assignment algorithm

`assignFilesToWorkers()` distributes files using alphabetical sort + round-robin:

1. **Sort** all file paths alphabetically
2. **Deal** files in order: file 0 to worker 1, file 1 to worker 2, ...,
   wrapping around

This guarantees:

- **Balanced workloads**: Each worker gets exactly `floor(N/W)` or
  `ceil(N/W)` files (differ by at most 1)
- **Directory locality**: Alphabetical sorting groups files by directory prefix,
  so files in the same directory tend to land on the same or adjacent workers.
  This reduces cross-worker duplication issues since related files are co-located.

Workers are labeled `org-worker-1` through `org-worker-N`.

See: `src/agents/organization-agent.ts:1022-1046`

## Session tracking

During `runParallel()`, the orchestrator maintains four data structures:

| Structure | Type | Purpose |
|-----------|------|---------|
| `allSessions` | `Map<sessionId, label>` | All live sessions (removed on kill) |
| `workerSessionIds` | `Set<sessionId>` | Worker sessions only (for routing logic) |
| `completedSessions` | `Set<sessionId>` | Finished workers (excluded from relay) |
| `childSessions` | `Map<childId, parentId>` | Subagent-to-parent mapping |

These maps are updated throughout the lifecycle:

- **Session creation**: Added to `allSessions` and `workerSessionIds`
- **Worker completion**: Added to `completedSessions`, removed from `allSessions`
- **Session kill**: Abort + delete via OpenCode API
- **Subagent spawn**: Detected via `session.created` SSE events, added to
  `childSessions`

See: `src/agents/organization-agent.ts:219-223`

## Parallel execution flow

The `runParallel()` method follows this sequence:

1. **Compute worker count** from resource limits
2. **Assign files** to workers via round-robin
3. **Create DecisionQueue** with the destination path and a relay callback
4. **Start SSE relay** in the background (non-blocking `startSseRelay()`)
5. **Start DecisionQueue** filesystem watcher
6. **Create arbiter session** via `ArbiterAgent.run()` (fire-and-forget prompt)
7. **Create worker sessions** concurrently via `Promise.allSettled`
8. **Wait for all workers** to complete
9. **Check for auth errors** -- if any worker failed with `AuthExpiredError`,
   rethrow immediately
10. **Arbiter wrap-up** -- send final prompt for remaining DECISIONs
11. **Wait for pending recalls** -- any RECALL sessions spawned during wrap-up
12. **Kill arbiter session**
13. **Log results** -- successes and failures per worker
14. **Cleanup** (finally block) -- stop DecisionQueue, stop SSE relay

See: `src/agents/organization-agent.ts:194-625`

## Auth expiration detection

During `runParallel()`, auth expiration is checked at step 9 after all workers
complete. The `isAuthExpired()` function from `src/auth.ts` recognizes several
patterns:

| Detection method | Patterns matched |
|-----------------|------------------|
| HTTP status codes | `401`, `403` |
| String error codes | `unauthorized`, `forbidden`, `authentication_error`, `invalid_api_key`, `expired_token` |
| Message substrings | Case-insensitive matching against the error message text |

If any worker's rejection matches these patterns, the orchestrator throws an
`AuthExpiredError` with the provider name. This error propagates to the
top-level pipeline, which can prompt the user to re-authenticate.

The `promptAndWait()` function (see [Session Management](../exploration-and-documentation/session-management.md#promptandwait)) also performs its own auth checks internally at
every API boundary (session creation, prompt send, status poll, message read),
so auth errors are typically caught before the worker promise rejects.

See: `src/auth.ts` and `src/agents/organization-agent.ts:537-547`

## Path validation and symlink behavior

The organization agent operates on files within the destination directory. Path
confinement relies on two functions from the output and discovery modules:

- **`resolveOutputPath()`** (from `src/output.ts`) -- Validates that a resolved
  path stays within the destination directory using `path.resolve()`,
  `path.normalize()`, and `path.relative()`.
- **`isPathWithin()`** (from `src/discovery.ts`) -- Checks whether one path is
  within another using `path.resolve()` followed by a string prefix comparison.

**Symlink limitation**: `isPathWithin()` uses `path.resolve()`, which resolves
`.` and `..` segments but does **not** follow symbolic links (it does not call
`fs.realpath()`). This means:

- A symlink inside the destination directory that points outside it would pass
  the `isPathWithin()` check, because the check operates on the logical path,
  not the physical target.
- In practice, this is acceptable because the destination directory is typically
  a freshly created directory without symlinks. The OpenCode permission system
  provides an additional layer of confinement that prevents agents from writing
  outside allowed directories.

See: `src/discovery.ts` and `src/output.ts:69-84`

## SSE event subscription

The orchestrator subscribes to OpenCode's SSE event stream via
`client.event.subscribe()`, which returns an async iterable of events. This is the same [SSE subscription pattern](../exploration-and-documentation/session-management.md#sse-subscription-and-graceful-degradation) used by the `SessionTracker`, but with different event handling logic. Two event
types are processed:

### `message.part.updated`

Used to detect broadcast tool calls. The relay checks:

- `part.type === "tool"`
- `part.tool === "hem-broadcast_broadcast"`
- `part.state.status === "running"`

When matched, the message content and sender session ID are extracted.

### `session.created`

Used to track subagent sessions. When a session is created with a `parentID`
matching a known session (worker or arbiter), the child is recorded in
`childSessions`. Nested subagents (child of a child) are also tracked, mapped
back to the root parent.

Subagent tracking enables the relay to deliver messages to active subagents of
a target session, ensuring broadcasts reach agents that have spawned helper
sessions.

See: `src/agents/organization-agent.ts:266-463`

## Session cleanup

When a worker completes:

1. Session ID is added to `completedSessions` (relay stops sending to it)
2. Session ID is removed from `allSessions`
3. `decisionQueue.releaseForWorker(label)` releases any blocked DELETEs
4. `killSession()` calls `client.session.abort()` then `client.session.delete()`

The abort-then-delete pattern ensures any in-flight work is cancelled before the
session is removed. Both calls are best-effort -- abort failures are silently
ignored (the session may already be idle), and delete failures are logged but
do not halt the pipeline.

See: `src/agents/organization-agent.ts:556-564` and
`src/agents/organization-agent.ts:631-651`

### Orphaned session risk

If the orchestrator crashes between creating a session and the `finally` cleanup
block, sessions may be orphaned (left running on the OpenCode server). Since
OpenCode sessions have no built-in TTL, orphaned sessions persist until the
OpenCode server is shut down.

Mitigations:

- The `finally` block ensures cleanup runs even on exceptions
- `Promise.allSettled` (not `Promise.all`) is used for workers, so one failure
  does not prevent cleanup of others
- The SSE relay loop has a `sseLoopDone` flag and a 1-second race timeout to
  ensure it exits promptly

## RECALL handling

When the arbiter broadcasts `RECALL: @org-worker-N <instructions>`:

1. The SSE relay matches the `RECALL:` prefix via regex
2. The target worker label and instructions are extracted
3. The original file assignment is looked up from `assignmentsByLabel`
4. `runRecalledWorker()` creates a new session with a focused prompt
5. The promise is added to `pendingRecalls`
6. After arbiter wrap-up, all pending recalls are awaited

RECALL messages are **not relayed** to other agents -- the orchestrator handles
them directly.

See: `src/agents/organization-agent.ts:317-347`

## Worker prompt structure

`buildWorkerPrompt()` gives each worker:

| Section | Content |
|---------|---------|
| Role | Worker identity, parallel context, edit permissions |
| Destination directory | Absolute path |
| Assigned files | This worker's file subset |
| All files | Full list for cross-reference (read-only awareness) |
| Tasks | Dedup, naming, structure, directory org, link fixes |
| Coordination | Broadcast tool usage, message types, DECISION handling |
| When done | Stop after edits; session will be terminated |

Workers are explicitly told:

- Their broadcasts go **only to the arbiter** (not other workers)
- They **must use the edit tool** directly (not delegate to the arbiter)
- Their session **will be terminated** when they finish
- They should **not** create redirect stubs or placeholder files

See: `src/agents/organization-agent.ts:829-1004`

## Single-agent prompt

For small file sets, `buildPrompt()` produces a simpler prompt without
broadcast instructions. The single agent reviews all files and makes edits
directly, with the same task list (dedup, naming, structure, directory org,
link fixes).

See: `src/agents/organization-agent.ts:748-817`

## Related documentation

- [Overview](overview.md) -- architecture context and mode selection
- [Arbiter Agent](arbiter-agent.md) -- the coordinator driven by this agent
- [Decision Queue](decision-queue.md) -- MERGE/DELETE sequencing
- [Message Routing](message-routing.md) -- routing rules implemented in `runParallel`
- [Broadcast MCP Server](broadcast-mcp-server.md) -- the tool agents use to communicate
- [Troubleshooting](troubleshooting.md) -- operational debugging
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAndWait()`, `SessionTracker`, and `SessionClient` interface used throughout
- [Documentation Agent](../exploration-and-documentation/documentation-agent.md) -- upstream agent whose output this layer reorganizes
- [Index Agent](index-agent.md) -- downstream post-processing agent that generates `index.md` after organization completes
- [Output Management](../terminal-ui-and-progress/output-management.md) -- file scanning and cleanup after organization completes
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- renders the `organization` phase in the terminal UI
- [Exploration Agent](../exploration-and-documentation/exploration-agent.md) -- upstream read-only agent whose findings drive the documentation that this layer organizes
- [Diff Scoping](../incremental-generation/diff-scoping.md) -- how `scopeToChangedFiles()` narrows the source file set before generation begins
- [Incremental Generation](../incremental-generation/overview.md) -- how diff-scoping determines the file set before generation; the organization agent may encounter stale docs from [deleted source files](../incremental-generation/overview.md#stale-documentation-for-deleted-files)
- [Shared Type Definitions](../terminal-ui-and-progress/shared-types.md) -- `CLIOptions`, `GenerationResult`, and other types referenced by this agent
