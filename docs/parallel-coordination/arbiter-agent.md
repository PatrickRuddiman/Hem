# Arbiter Agent

How the lightweight coordinator directs cross-worker operations without editing
files itself.

## What it is

The `ArbiterAgent` (`src/agents/arbiter-agent.ts`) is a coordinator session
that runs alongside N parallel org workers during a parallel organization pass.
It receives all worker broadcast messages, evaluates SUGGESTION messages, and
issues structured DECISION directives telling specific workers what to do. The
arbiter never edits files directly.

## Why a separate coordinator exists

Workers are scoped to their own file subsets. When cross-subset issues arise
(e.g., duplicate files owned by different workers), no single worker has
authority to resolve the conflict. The arbiter fills this role:

- It has full visibility over all worker assignments and all documentation
  files
- It receives every worker broadcast (workers only send to the arbiter, not
  to each other)
- It issues targeted DECISION directives to specific workers
- It can RECALL terminated workers for post-completion fixes

Keeping coordination in a dedicated session avoids workers making conflicting
decisions independently.

## Two-phase lifecycle

The arbiter has a deliberately simple two-phase lifecycle, both phases driven
by `OrganizationAgent.runParallel`:

```mermaid
sequenceDiagram
    participant OrgAgent as OrganizationAgent
    participant Arbiter as ArbiterAgent
    participant Session as OpenCode Session

    OrgAgent->>Arbiter: run(params)
    Arbiter->>Session: session.create({ title: "Hem: arbiter" })
    Session-->>Arbiter: sessionId
    Arbiter->>Session: session.promptAsync (fire-and-forget)
    Arbiter-->>OrgAgent: { sessionId }

    Note over Arbiter: Arbiter idles until broadcasts arrive
    Note over OrgAgent: Workers execute in parallel...

    OrgAgent->>Arbiter: wrapUp(sessionId)
    Arbiter->>Session: promptAndWait (blocking)
    Session-->>Arbiter: { status: "complete" }
    Arbiter-->>OrgAgent: void

    OrgAgent->>Session: killSession(arbiterSessionId)
```

### Phase 1: `run()` -- fire-and-forget

1. Builds the arbiter prompt (role, worker assignments, all documentation
   files, coordination rules)
2. Creates a new OpenCode session titled `"Hem: arbiter"`
3. Sends the initial prompt via `promptAsync` (fire-and-forget)
4. Returns `{ sessionId }` to the caller

The initial prompt is fire-and-forget because the arbiter has no work to do
until workers start broadcasting. It sits idle in its session, waiting for
injected broadcast messages to arrive as user prompts via the SSE relay.

`promptAsync` is used instead of `promptAndWait` because blocking here would
prevent the orchestrator from creating worker sessions -- the arbiter must be
started before workers so it is ready to receive their broadcasts.

### Phase 2: `wrapUp()` -- blocking

Called after all workers have completed. Sends a final prompt asking the
arbiter to:

1. Issue any remaining DECISION messages (e.g., fixes spotted after reviewing
   all worker outputs)
2. Output `{ "status": "complete" }` when finished

This uses `promptAndWait` (blocking) because the orchestrator needs to wait
for the arbiter's final decisions before killing its session.

### Why `wrapUp()` is intentionally non-fatal

The entire `wrapUp()` method is wrapped in a try/catch that swallows all
errors (`src/agents/arbiter-agent.ts:148-176`). If the arbiter fails during
wrap-up, the pipeline continues without it. This is safe because:

- Workers have already completed their tasks and produced their manifests
- The arbiter's wrap-up is an optimization pass, not a correctness requirement
- Any DECISION messages the arbiter issues during wrap-up are for
  refinements, not critical operations
- The pipeline discovers the final file set by scanning disk afterward,
  independent of the arbiter

If the wrap-up fails, a warning is logged (visible with `--verbose`) but no
error is thrown.

## DECISION message formats

The arbiter issues four structured DECISION formats. The orchestrator's
`parseDecision` function in `src/decision-queue.ts` parses these for
sequencing.

### MERGE

Instructs a worker to merge content from one file into another:

```
DECISION: @org-worker-2 MERGE auth/api-keys.md INTO auth/authentication-overview.md
Merge all API key setup instructions into the authentication overview.
```

The first line is the structured directive. Subsequent lines are free-form
instructions for the worker. The DecisionQueue records the source file as
having a pending read and monitors the target file for writes.

### DELETE

Instructs a worker to delete a file:

```
DECISION: @org-worker-2 DELETE auth/api-keys.md
This file has been merged into auth/authentication-overview.md.
```

If the source file has a pending MERGE read, the DecisionQueue blocks the
DELETE until the MERGE completes. See
[Decision Queue](./decision-queue.md) for the sequencing protocol.

### UPDATE-LINKS

Instructs a worker to update internal links in a file:

```
DECISION: @org-worker-3 UPDATE-LINKS guides/setup.md
Update the link to auth/api-keys.md -> auth/authentication-overview.md
```

Always relayed immediately (no sequencing needed).

### Free-form

For anything that does not fit the structured patterns:

```
DECISION: @org-worker-1 Rename the 'overview' section heading to 'Introduction' for consistency
```

Parsed by `parseDecision` as `kind: "freeform"` and relayed immediately.

### Addressing rules

- Every DECISION must target a specific worker using `@org-worker-N`
- Messages without an `@` tag are broadcast to all workers (wasteful)
- `@all-workers` broadcasts to every live worker (use only when all workers
  need to act)
- When resolving duplicates, issue the MERGE first, then the DELETE -- the
  DecisionQueue sequences them automatically

## RECALL mechanism

Workers are terminated immediately after they finish (`killSession` is called
as soon as `promptAndWait` resolves). If the arbiter discovers during wrap-up
that a terminated worker's files need further changes, it can recall the
worker:

```
RECALL: @org-worker-2 Fix the broken links in auth/overview.md -- update references to the renamed api/endpoints.md
```

### How RECALL works

1. The arbiter broadcasts a message with the `RECALL:` prefix followed by
   `@org-worker-N` and instructions
2. The SSE relay in `OrganizationAgent` intercepts the RECALL message
   (matched by regex at `src/agents/organization-agent.ts:317`)
3. The orchestrator looks up the worker's original file assignment
4. A new session is created with the worker's original files and the
   arbiter's fix instructions as the prompt
5. The recalled worker makes edits directly, then the session is killed

RECALL messages are not relayed to other sessions -- the orchestrator handles
them entirely. The recalled worker operates independently (it does not
participate in the broadcast relay).

### When RECALL is used

- The arbiter spots cross-reference issues after reviewing all worker outputs
- A worker's files have broken links due to renames by other workers
- The arbiter's analysis reveals issues that were not visible until all
  workers completed

### Limitations

- RECALL creates a fresh session with no memory of the original worker's
  context
- The recalled worker only receives its file assignment and the fix
  instructions
- Multiple workers can be recalled concurrently (each spawns a separate
  session)
- RECALL failures are logged but do not fail the pipeline

## Prompt structure

The `buildPrompt` static method (`src/agents/arbiter-agent.ts:188-379`)
constructs the arbiter's initial prompt with these sections:

| Section | Content |
|---------|---------|
| **Role** | Identity as coordinator; explicit instruction not to edit files |
| **Workers** | List of all worker labels |
| **Destination directory** | Absolute path to documentation output |
| **Worker file assignments** | Per-worker file lists (for targeted decisions) |
| **All documentation files** | Flat list for cross-reference awareness |
| **How this works** | Message prefix definitions (RENAMED, DELETED, etc.) |
| **Your job** | Five numbered responsibilities |
| **RECALL mechanism** | Instructions for recalling terminated workers |
| **Decision guidelines** | Rules for MERGE/DELETE ordering, link updates |
| **Output format** | Produce `{ "status": "complete" }` when finished |

## Error handling

### `AuthExpiredError` propagation

Both `run()` and `wrapUp()` check for authentication expiry using
`isAuthExpired()` from `src/auth.ts`. In `run()`, an `AuthExpiredError` is
thrown immediately -- this is fatal because the arbiter cannot function
without a valid session. In `wrapUp()`, all errors (including auth errors)
are caught and logged as warnings because the wrap-up is non-fatal.

### Session creation failure

If `session.create` returns an error response (not an exception), the error
is checked for auth expiry. Non-auth errors produce a generic error with the
original error stringified.

## Related documentation

- [Parallel Coordination Overview](./overview.md) -- Architecture and lifecycle
- [Organization Agent](./organization-agent.md) -- SSE relay and message
  routing
- [Decision Queue](./decision-queue.md) -- MERGE/DELETE sequencing
- [Broadcast MCP Server](./broadcast-mcp-server.md) -- How the broadcast
  tool works
- [TSG: Worker Session Failures](../tsgs/worker-session-failures.md) --
  Auth error propagation and recovery
