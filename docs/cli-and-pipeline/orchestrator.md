# Orchestrator

The orchestrator (`src/orchestrator.ts`) implements Hem's parallel documentation
generation engine. Its central design contribution is the **streaming pipeline**
that overlaps exploration and documentation phases per group, coupled with
relevance-based context filtering and automatic retry logic.

## Streaming pipeline architecture

The key insight is that group B's documentation does not need to wait for group
A's exploration. Each group's documentation agent only needs its *own*
exploration findings to start. The orchestrator implements this with per-group
Promise gates.

```mermaid
sequenceDiagram
    participant O as Orchestrator
    participant E as Exploration (parallel)
    participant G1 as Gate: Group 1
    participant G2 as Gate: Group 2
    participant G3 as Gate: Group 3
    participant D as Documentation (parallel)

    O->>E: Launch all explorations (p-limit controlled)
    O->>D: Launch all doc agents (p-limit controlled)

    Note over D,G1: Doc agents wait on their group's gate

    E->>G1: Group 1 exploration complete
    G1->>D: Resolve → doc agent 1 starts writing

    E->>G3: Group 3 exploration complete
    G3->>D: Resolve → doc agent 3 starts writing

    E->>G2: Group 2 exploration complete
    G2->>D: Resolve → doc agent 2 starts writing

    Note over D: Doc agents receive accumulated findings<br/>at launch time (cross-group awareness)
```

### Gate mechanism

The gate mechanism uses a `Map` of group IDs to Promise resolve/reject
functions (`src/orchestrator.ts:1015-1030`):

1. For each group, a Promise is created and stored in `groupGatePromises`.
2. The exploration phase calls `onGroupComplete(groupId, findings)` when each
   group finishes. This resolves the corresponding gate Promise with the
   group's findings.
3. Each documentation agent awaits `groupGatePromises.get(group.id)` before
   proceeding.
4. When all explorations settle, any remaining gates (for groups whose
   exploration failed) are resolved with `undefined`, allowing doc agents to
   proceed without findings.
5. On `AuthExpiredError`, remaining gates are **rejected** to propagate the
   abort signal to all waiting doc agents.

Unhandled-rejection suppression: each gate Promise has a `.catch(() => {})`
attached immediately after creation (`src/orchestrator.ts:1027`) to prevent
Node.js warnings when a gate is rejected before its doc agent starts awaiting.

### Accumulated cross-group context

Each documentation agent receives `[...allFindings]` -- a snapshot of all
exploration findings collected so far at the moment the agent launches. This
means:

- Group 1's doc agent may only see group 1's findings.
- Group 3's doc agent (launching later) sees groups 1, 2, and 3's findings.
- The last group's doc agent sees all findings.

This design trades perfect cross-group awareness (which would require waiting
for all explorations) for pipeline throughput.

## Relevance scoring

When many existing docs are present, including all of them in every doc agent's
prompt would exceed context limits. The orchestrator filters docs to the most
relevant subset per group using a scoring algorithm.

### Scoring function

`scoreDoc()` (`src/orchestrator.ts:324-383`) computes a relevance score for
each existing doc relative to a file group. Three signals contribute
additively:

| Signal | Points | How it works |
|--------|--------|--------------|
| Path overlap | 3 per match | Shared directory segments between the doc path and the group's file paths or common directory |
| Label match | 2 per word | Words from the group label appearing in the doc's first 300 characters (heading area) |
| ID match | 2 per segment | Group ID segments (split on `-_`) appearing in the doc heading area |
| Topic keywords | 1 per hit (first 5), 0.3 per hit (after 5) | Keywords from exploration findings appearing in doc content, with diminishing returns |

### Filtering

`filterRelevantDocs()` (`src/orchestrator.ts:407-441`) returns:

- **`relevantDocs`**: up to 5 docs with full content (capped at 3072 chars
  each), sorted by score descending.
- **`mentionedPaths`**: paths of remaining docs (no content) so the agent
  knows they exist for linking purposes.

When fewer than 5 total docs exist, all are returned with full content.

### Search index path

When a `SearchIndex` is available (the default path), relevance resolution
uses FTS5 full-text search instead of the in-memory scoring algorithm. The
query is built from the group's label, ID, and exploration findings text
(`buildGroupSearchQuery()` at `src/orchestrator.ts:451-463`). See
[Search Index Pipeline Integration](../search-index/pipeline-integration.md)
for the full query construction and index update lifecycle. The top 5
results are read from disk. All other indexed paths are returned as
`mentionedPaths`. The in-memory `filterRelevantDocs` serves as the fallback
when no search index is provided.

## Multi-agent partitioning

When the total file count exceeds 200 (`LARGE_PROJECT_THRESHOLD`), both
exploration and documentation phases partition each group's files into
sub-groups for parallel processing.

### Partitioning algorithm

`partitionGroupFiles()` (`src/orchestrator.ts:94-127`):

1. Files are sorted by path for deterministic assignment.
2. Round-robin distribution assigns files to N sub-groups.
3. Each sub-group becomes a new `FileGroup` with ID `{group.id}:sub-{n}`.
4. If the group has fewer files than `MIN_FILES_PER_AGENT * 2` (6 files),
   no splitting occurs -- the group is returned as-is.

### Exploration merging

`mergeExplorationFindings()` (`src/orchestrator.ts:142-160`) combines findings
from multiple sub-agents that explored different partitions of the same group.
The merged result concatenates the text from all successful sub-findings,
separated by double newlines, and uses the original group ID.

### Partial success

In multi-agent mode, a group is marked as completed if **at least one**
sub-agent succeeds. Only when all sub-agents fail is the group marked as
failed. This ensures partial exploration or documentation coverage is
preserved.

## Retry strategy

Both exploration and documentation phases implement a single-retry strategy:

1. First attempt runs normally.
2. If it fails with a non-auth error, a second attempt runs.
3. If the retry also fails, the group is marked as failed.
4. `AuthExpiredError` is **never retried** -- it propagates immediately to
   abort the pipeline.

This applies at both the group level (single-agent mode) and the sub-agent
level (multi-agent mode). The retry is a full re-run of the agent, not a
resume -- the agent starts a new session from scratch.

### Retry in multi-agent mode

Each sub-agent is independently retried. A sub-agent that fails after retry
does not prevent other sub-agents from completing. The group-level result is
determined by the aggregate: at least one success means the group succeeds.

## Existing docs scanning

Before launching documentation agents, the orchestrator scans the destination
directory for existing `.md` files via `scanExistingDocs()`
(`src/orchestrator.ts:228-287`). This scan runs concurrently with the
exploration phase. The results are used to provide merge context to doc agents
so they can reference, extend, or avoid duplicating existing documentation.

When a search index is available, this scan is skipped entirely -- relevant
docs are fetched on demand per group via FTS5 queries.

## Concurrency control

Both exploration and documentation phases use `p-limit` for concurrency
control. The effective concurrency is computed from system resources via
`computeMaxConcurrency()`. All sub-agents across all groups share the same
`p-limit` instance, ensuring the total number of concurrent sessions never
exceeds the system ceiling.

See [Resource Management](./resource-management.md) for the concurrency
computation details.

## Source files

| File | Key functions |
|------|---------------|
| `src/orchestrator.ts` | `generateDocumentation()`, `runExploration()`, `runDocAgent()`, `filterRelevantDocs()`, `scoreDoc()`, `partitionGroupFiles()`, `mergeExplorationFindings()`, `createOrchestrator()`, `getExitCode()` |

## Related documentation

- [Overview](./overview.md) -- CLI commands and option reference
- [Pipeline Phases](./pipeline-phases.md) -- step-by-step phase walkthrough
- [Resource Management](./resource-management.md) -- concurrency and scaling
- [Troubleshooting](./troubleshooting.md) -- error handling and exit codes
- [Exploration Agent](../exploration-and-documentation/exploration-agent.md) --
  the agent that produces findings consumed by the gate mechanism
- [Documentation Agent](../exploration-and-documentation/documentation-agent.md) --
  the agent that writes docs, gated by exploration completion
- [Session Management](../exploration-and-documentation/session-management.md) --
  the SessionTracker used by exploration and documentation agents
- [LLM Grouping Agent](../discovery-and-grouping/llm-grouping-agent.md) --
  upstream agent that produces the `FileGroup[]` consumed by the orchestrator
- [Incremental Generation](../incremental-generation/overview.md) -- how
  diff-scoping narrows the file set before it reaches the orchestrator
- [Search Index Pipeline Integration](../search-index/pipeline-integration.md) --
  how the search index is updated and queried during generation
