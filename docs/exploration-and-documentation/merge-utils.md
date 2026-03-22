# Merge Utilities

The merge utilities module (`src/merge-utils.ts`) provides a function for combining `ExplorationFindings` from multiple parallel exploration agents that explored the same file group.

## What it does

`mergeExplorationFindings()` takes an array of `ExplorationFindings` objects and a `groupId`, and produces a single merged result. The merge strategy is straightforward:

1. If the array is empty, it throws an error.
2. If there is exactly one finding, it returns a shallow copy with the provided `groupId`.
3. If there are multiple findings, it concatenates their `text` fields (trimmed) with `\n\n` separators, producing a single `{ groupId, text }` result.

Since `ExplorationFindings` contains only `groupId` (string) and `text` (string), the merge is a simple text concatenation. There are no structured fields to deduplicate.

## Why it exists

When a file group is explored by multiple sub-agents in parallel (e.g., because the group is large and was split across agents), their individual natural-language reports must be combined before being passed to the documentation agent. The merge utility provides a tested, reusable function for this.

## Duplication with orchestrator

Two implementations of `mergeExplorationFindings` exist in the codebase:

| Location | Signature | Called at runtime? |
|---|---|---|
| `src/merge-utils.ts:26` | `mergeExplorationFindings(findings, groupId)` | No -- only imported by `tests/unit/merge-utils.test.ts` |
| `src/orchestrator.ts:142` | `mergeExplorationFindings(groupId, findingsArray)` | Yes -- called by the orchestrator pipeline |

The two implementations differ only in parameter order:

- **`merge-utils.ts`**: `(findings: ExplorationFindings[], groupId: string)` -- findings first
- **`orchestrator.ts`**: `(groupId: string, findingsArray: ExplorationFindings[])` -- groupId first

Their logic is functionally identical: both handle empty arrays, single-element arrays, and multi-element arrays the same way, concatenating `text` fields with `\n\n` separators. The one behavioral difference is the empty-array case: `merge-utils.ts` throws an error, while `orchestrator.ts` returns `{ groupId, text: "" }`.

### Why the duplication exists

The `merge-utils.ts` module was created as a standalone, testable utility. The orchestrator subsequently developed its own inline version (with swapped parameter order) as part of a broader refactoring that simplified `ExplorationFindings` from a structured JSON type to a plain `{ groupId, text }` pair.

At present, no runtime code imports from `merge-utils.ts`. Only the test file `tests/unit/merge-utils.test.ts` imports it. The orchestrator's copy is the one that runs in production.

### Should this be consolidated?

The duplication is low-risk because:

- Both implementations produce identical results for non-empty inputs.
- The `ExplorationFindings` type is stable (just `{ groupId, text }`).
- The merge logic is trivial (text concatenation).

If consolidation is desired, the orchestrator could import from `merge-utils.ts` (adjusting parameter order) and delete its inline copy. Alternatively, `merge-utils.ts` could be removed and its tests moved to test the orchestrator's version directly.

## Merge strategy details

```mermaid
flowchart TD
    Input[findings: ExplorationFindings array] --> Check{findings.length}
    Check -->|0| Throw[Throw Error<br/>'requires at least one findings object']
    Check -->|1| Single[Return shallow copy<br/>with provided groupId]
    Check -->|2+| Multi[Trim each findings.text<br/>Filter empty strings<br/>Join with double newline]
    Multi --> Result[Return merged<br/>ExplorationFindings]
    Single --> Result
```

The merge preserves all perspectives from parallel agents by concatenating their full reports. The documentation agent receives the combined text and processes it as a single exploration report. Since the text is natural language (not structured JSON), there is no field-level deduplication -- any overlap in discovered questions or integrations is left for the documentation agent to reconcile.

## Source file

- `src/merge-utils.ts` (44 lines) -- The standalone merge utility
- `src/orchestrator.ts:142-160` -- The orchestrator's inline copy (used at runtime)
- `tests/unit/merge-utils.test.ts` -- Unit tests for the standalone version

## Related documentation

- [Pipeline Overview](./overview.md) -- End-to-end pipeline and merge strategy context
- [Exploration Agent](./exploration-agent.md) -- Produces the `ExplorationFindings` that this module merges
- [Documentation Agent](./documentation-agent.md) -- Consumes the merged findings
- [Shared Types (UI)](../terminal-ui-and-progress/shared-types.md) -- `ExplorationFindings` type definition
- [Orchestrator](../cli-and-pipeline/orchestrator.md) -- Contains the runtime copy of `mergeExplorationFindings()` that is used in production
- [Session Management](./session-management.md) -- Session lifecycle for parallel exploration agents whose findings are merged
