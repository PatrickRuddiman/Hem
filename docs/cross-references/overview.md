# Cross-Reference Linking

The cross-reference phase is the final post-processing step in Hem's
documentation pipeline. After the [organization agent](../inter-agent-communication/overview.md)
has arranged and consolidated documentation files, the `CrossRefAgent` reads
all generated docs and inserts inter-document hyperlinks -- inline references
and "Related Documentation" sections -- to improve navigation.

## Why cross-references exist

Documentation generated group-by-group lacks the connective tissue that makes
a documentation set navigable. A reader looking at the authentication overview
has no way to discover the related API endpoints page unless explicit links
exist. The cross-reference phase solves this by:

1. Reading every generated documentation file
2. Identifying conceptual relationships between pages
3. Adding bidirectional links (inline and in "Related Documentation" sections)
4. Ensuring link consistency across the entire documentation set

## How the phase is triggered

The cross-reference phase is invoked from the CLI pipeline in `src/index.ts`
after the organization phase completes (see [Pipeline Phases -- Step 10g](../cli-and-pipeline/pipeline-phases.md#step-10g-cross-references)). It is wrapped in a try-catch so
failures are non-fatal -- the pipeline adds a warning and continues with
whatever cross-references were successfully added.

See: `src/index.ts:834-859`

## Execution modes

The agent automatically selects between two modes based on the number of
documentation files:

| Condition | Mode | Sessions | Coordination |
|-----------|------|----------|--------------|
| 8 or fewer files | Single-agent | 1 | None needed |
| More than 8 files | Parallel | N workers + 1 arbiter | SSE broadcast relay |

The threshold of 8 (`XREF_PARALLEL_THRESHOLD`) matches the organization
agent's threshold. Below this count, a single LLM session can process all
files within its context window without losing coherence. Above it, splitting
work yields faster completion and avoids context window exhaustion.

See: `src/agents/crossref-agent.ts:29`

### Single-agent mode

For small documentation sets, a single session handles all cross-referencing:

1. Build a prompt listing all documentation files
2. Create one session
3. Send the prompt with `agent: "hem-xref"`
4. The LLM reads all files, adds links, and stops

See: `src/agents/crossref-agent.ts:108-132`

### Parallel mode

For larger sets, work is distributed across multiple workers coordinated by
an arbiter. This is the more complex path and is documented in detail in the
[parallel orchestration](parallel-orchestration.md) page.

## The `hem-xref` agent identifier

All prompt calls in the cross-reference phase specify `agent: "hem-xref"`.
This selects a permission profile registered with the LLM provider at startup.
The `hem-xref` agent has:

- **Edit access**: allowed (can modify documentation files via the edit tool)
- **Bash access**: read-only commands only (e.g., `cat`, `ls`, `find`)
- **Webfetch access**: allowed
- **File scope**: scoped to the documentation destination directory

This is identical to the `hem-doc` writing agent permission profile, meaning
cross-reference workers have full read-write access to documentation files but
cannot execute arbitrary shell commands or modify source code.

In the Copilot provider, the same logic applies: `hem-xref` is in the
allowlist of agents permitted to edit files.

See: `src/providers/opencode.ts:325-327` (OpenCode permission),
`src/providers/copilot.ts:148-155` (Copilot permission)

## Key types

### `CrossRefPromptParams`

Parameters for the single-agent prompt:

- `projectName` -- project name for context in the prompt
- `destinationPath` -- absolute path to the documentation output directory
- `allDocFiles` -- relative paths of all generated documentation files

### `CrossRefWorkerPromptParams`

Parameters for a parallel worker prompt (extends the base with worker-specific
fields):

- `assignedFiles` -- files this specific worker is responsible for editing
- `allDocFiles` -- all files across all workers (for cross-reference awareness)
- `workerLabel` -- identity string (e.g., `"xref-worker-1"`)
- `totalWorkers` -- total parallel worker count

### `XrefWorkerAssignment`

A mapping of `label` to `files[]` for a single worker. Structurally identical
to `WorkerAssignment` from the organization agent (both have `label: string`
and `files: string[]`). The cross-ref agent defines its own type because:

1. The two types serve different contexts with different semantic meaning
2. The cross-ref agent imports `WorkerAssignment` only in the arbiter (for
   the arbiter prompt params), keeping the main agent decoupled
3. Future divergence is possible -- the organization agent's `WorkerAssignment`
   could gain fields (e.g., operation types) that do not apply to cross-refs

See: `src/agents/crossref-agent.ts:67-70` (`XrefWorkerAssignment`),
`src/agents/organization-agent.ts:75-78` (`WorkerAssignment`)

## Cross-group dependencies

The cross-reference phase depends on several other Hem subsystems:

- **[Agent Base Class](../agent-base-and-lifecycle/base-agent.md)**: Both `CrossRefAgent` and `CrossRefArbiterAgent` extend `BaseAgent` for session lifecycle management
- **[Organization Agent](../inter-agent-communication/organization-agent.md)**: Imports `BROADCAST_TOOL_NAME` and `WorkerAssignment` type; reuses the same SSE broadcast relay pattern
- **[Provider Abstraction](../providers/overview.md)**: The `Provider` interface drives session creation, prompting, SSE subscription, and session teardown
- **[Authentication](../authentication/overview.md)**: `AuthExpiredError` handling ensures auth failures propagate correctly
- **[Resource Management](../cli-and-pipeline/resource-management.md)**: `computeMaxConcurrency()` from `src/resources.ts` determines worker count

## Related documentation

- [Parallel Orchestration](parallel-orchestration.md) -- detailed lifecycle of the parallel cross-reference pass
- [Message Protocol](message-protocol.md) -- broadcast message types, routing rules, and the RECALL mechanism
- [Troubleshooting](troubleshooting.md) -- operational debugging guide for cross-reference issues
- [Inter-Agent Communication Overview](../inter-agent-communication/overview.md) -- the organization agent's parallel architecture that this phase mirrors
- [Message Routing (Organization)](../inter-agent-communication/message-routing.md) -- the routing pattern that cross-references adapts
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- where the cross-reference phase (step 10g) executes in the pipeline sequence
- [Per-Agent Permission Matrix](../providers/permission-matrix.md) -- the `hem-xref` permission profile and its equivalence to `hem-doc`
- [Search Index](../search-index/overview.md) -- the documentation search index that agents can use to discover existing coverage before adding links
- [Agent Base Class](../agent-base-and-lifecycle/overview.md) -- `BaseAgent` inheritance and session lifecycle shared by `CrossRefAgent` and `CrossRefArbiterAgent`
