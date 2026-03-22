# Arbiter Agent

The arbiter is a lightweight coordinator agent that runs alongside parallel
organization workers. It receives all worker broadcasts, evaluates cross-subset
issues, and issues DECISION directives telling specific workers what to do. It
does not edit files itself.

## Why a separate arbiter

In the parallel organization architecture, each worker owns a disjoint subset of
files. Workers can reorganize within their subset independently, but cross-subset
issues (duplicate files across workers, conflicting conventions, link updates
after renames) require centralized decision-making. See [Organization Agent](organization-agent.md) for how workers are set up.

The arbiter fills this role:

- It has full awareness of all file assignments (which worker owns which files)
- It receives all worker broadcasts through the [routing rules](message-routing.md)
- It can direct any worker to take action via DECISION messages
- It runs as a long-lived session, outlasting individual workers

Without the arbiter, workers would need to negotiate directly with each other,
which would require N-to-N communication and complex consensus protocols.

See: `src/agents/arbiter-agent.ts`

## Two-phase lifecycle

The arbiter has a two-phase lifecycle, both driven by
`OrganizationAgent.runParallel()`:

### Phase 1: `run()` -- passive monitoring

1. The `ArbiterAgent.buildPrompt()` method constructs the system prompt with:
   - The project name and destination directory
   - All documentation files (full list for awareness)
   - Worker assignments (which worker owns which files)
   - DECISION message format instructions
   - RECALL mechanism instructions
   - Decision guidelines

2. A new OpenCode session is created with title `"Hem: arbiter"`.

3. The prompt is sent via `promptAsync` (fire-and-forget). This function is part of the [session management infrastructure](../exploration-and-documentation/session-management.md#promptandwait) shared across all agents. This is intentional:
   the arbiter has nothing to do until workers start broadcasting. The
   fire-and-forget call seeds the arbiter's context so it is ready to respond
   when messages arrive.

4. The session ID is returned to the orchestrator, which registers it in the
   `allSessions` map for SSE relay routing.

See: `src/agents/arbiter-agent.ts:64-127`

### Phase 2: `wrapUp()` -- final decisions

After all workers complete, the orchestrator calls `wrapUp(sessionId)`:

1. A final prompt is sent via `promptAndWait` (synchronous -- see [session management](../exploration-and-documentation/session-management.md#promptandwait)): "All workers have
   completed their tasks. If you have any remaining DECISION messages to issue,
   broadcast them now."

2. The arbiter reviews the accumulated broadcast history and issues any last
   DECISION messages (e.g., cross-worker link updates discovered late).

3. The arbiter responds with `{ "status": "complete" }` when done.

**Non-fatal behavior:** If `wrapUp()` fails (network error, auth expiry, model
error), the error is caught and logged. This is intentional -- by the time
wrap-up runs, all workers have already produced their output. The arbiter's
wrap-up is an optimization, not a critical path.

See: `src/agents/arbiter-agent.ts:138-177`

## DECISION directive format

The arbiter issues DECISION messages through the [broadcast tool](broadcast-mcp-server.md). Each message
follows a structured format that the [Decision Queue](decision-queue.md) parses:

### MERGE

Tells a worker to read content from a source file and merge it into a target:

```
DECISION: @org-worker-2 MERGE auth/api-keys.md INTO auth/authentication-overview.md
Merge all API key setup instructions into the authentication overview.
```

The Decision Queue records the source file as having a pending read and relays
the MERGE immediately.

### DELETE

Tells a worker to delete a file:

```
DECISION: @org-worker-2 DELETE auth/api-keys.md
This file has been merged into auth/authentication-overview.md.
```

If the file has a pending MERGE read, the Decision Queue holds this DELETE until
the merge target is written.

### UPDATE-LINKS

Tells a worker to update internal links in a file:

```
DECISION: @org-worker-3 UPDATE-LINKS guides/setup.md
Update the link to auth/api-keys.md -> auth/authentication-overview.md
```

Relayed immediately (no sequencing needed).

### Freeform

Any DECISION that does not match the above patterns:

```
DECISION: @org-worker-1 Rename the 'overview' section heading to 'Introduction'
```

Relayed immediately.

### `@all-workers`

Messages addressed to `@all-workers` bypass the Decision Queue entirely (the
parser intentionally does not match this tag). They are broadcast to all live
worker sessions by the SSE relay.

```
DECISION: @all-workers Use kebab-case for all filenames going forward.
```

## Worker file ownership

The arbiter prompt includes a complete map of worker-to-file assignments. This
allows the arbiter to:

- Direct DECISION messages to the correct worker
- Understand which worker can act on a given file
- Issue MERGE decisions that span two workers (directing each worker separately)

The assignments are generated by `assignFilesToWorkers()` using alphabetical
sort + round-robin distribution, which preserves directory locality -- files in
the same directory tend to land on the same or adjacent workers. See
[Organization Agent -- File Assignment](organization-agent.md#file-assignment-algorithm) for details.

See: `src/agents/organization-agent.ts:1022-1046`

## RECALL mechanism

Workers are terminated immediately after they finish to free resources. If the
arbiter discovers during wrap-up that a completed worker's files need further
changes, it can recall that worker by broadcasting:

```
RECALL: @org-worker-2 Fix the broken links in auth/overview.md
```

The orchestrator intercepts `RECALL:` messages (they are not relayed to other
agents) and:

1. Looks up the original file assignment for the target worker
2. Spawns a new session with a focused prompt containing:
   - The worker's original file assignment
   - The arbiter's fix instructions verbatim
3. Waits for the recalled session to complete
4. Kills the recalled session

Recall sessions are tracked in the `pendingRecalls` array and awaited after the
arbiter's wrap-up completes.

**When routing reaches a wrong worker:** If the arbiter tags a DECISION to a
worker that does not own the target file, the worker will still receive the
message (routing is by `@tag` match, not file ownership validation). The worker
may fail to execute the DECISION if it cannot find the file in its assigned
subset. This is a prompt-level issue, not a system-level one -- the arbiter's
prompt explicitly lists file assignments to prevent this.

See: `src/agents/organization-agent.ts:317-347` (RECALL interception) and
`src/agents/organization-agent.ts:661-743` (`runRecalledWorker`)

## Prompt construction

`ArbiterAgent.buildPrompt()` assembles the prompt from these sections:

| Section | Content |
|---------|---------|
| Role | Identifies the agent as the arbiter, states it does not edit files |
| Workers | Lists worker labels (`org-worker-1`, `org-worker-2`, ...) |
| Destination directory | Absolute path to the docs output |
| Worker file assignments | Per-worker file lists (which worker owns what) |
| All documentation files | Flat list for cross-reference awareness |
| How this works | Explains [broadcast message types](broadcast-mcp-server.md#message-prefixes) (RENAMED, DELETED, CONVENTION, SUGGESTION, ACK) |
| Your job | Detailed instructions: monitor, act on SUGGESTIONs, issue DECISIONs, resolve conflicts |
| RECALL mechanism | How to recall completed workers |
| Decision guidelines | Rules for MERGE/DELETE ordering, link updates, specificity |
| Output format | Respond with `{ "status": "complete" }` when done |

The prompt is static text (no few-shot examples or dynamic context beyond file
lists). It relies on the LLM's instruction-following to produce correctly
formatted DECISION messages.

See: `src/agents/arbiter-agent.ts:188-380`

## Session and auth handling

Both `run()` and `wrapUp()` check for authentication expiry using `isAuthExpired()`.
This follows the same [AuthExpiredError propagation pattern](../exploration-and-documentation/session-management.md#authexpirederror-propagation) used across all session-based agents:

- In `run()`: session creation failure or initial prompt failure due to expired
  auth throws `AuthExpiredError`, which propagates up to `runParallel()` and
  halts the pipeline.
- In `wrapUp()`: auth errors are caught within the try/catch and logged. Since
  wrap-up is non-fatal, the pipeline continues.

See: `src/agents/arbiter-agent.ts:82-86` and `src/agents/arbiter-agent.ts:171-176`

## Related documentation

- [Overview](overview.md) -- architecture context and sequence diagram
- [Organization Agent](organization-agent.md) -- the orchestrator that drives the arbiter lifecycle
- [Decision Queue](decision-queue.md) -- how DECISION messages are sequenced
- [Message Routing](message-routing.md) -- how broadcasts reach the arbiter
- [Troubleshooting](troubleshooting.md#arbiter-issues) -- debugging arbiter failures
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAsync`, `promptAndWait`, and `AuthExpiredError` propagation used by the arbiter
- [Documentation Agent](../exploration-and-documentation/documentation-agent.md) -- upstream agent whose output the arbiter helps organize
- [Output Management](../terminal-ui-and-progress/output-management.md) -- destination directory operations affected by MERGE/DELETE decisions
- [Cross-Reference Message Protocol](../cross-references/message-protocol.md) -- the cross-ref phase that adapts this same broadcast/routing pattern
- [Authentication Overview](../authentication/overview.md) -- auth flow and `AuthExpiredError` that may halt the arbiter
- [OpenCode Provider](../providers/opencode-provider.md) -- SSE event streaming and session API used by the arbiter
- [CLI Entry Point](../cli-and-pipeline/overview.md) -- pipeline phase that invokes the organization pass containing the arbiter
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- renders the `organization` phase in the terminal UI
