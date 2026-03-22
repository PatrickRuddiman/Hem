# Incremental Generation and Changelog

Hem's incremental generation system avoids redundant documentation work across
successive runs. Instead of re-documenting an entire codebase every time, Hem
tracks which source files changed since the last run and generates documentation
only for the modified subset. This is managed through two modules --
`src/changelog.ts` (changelog reading, writing, and git operations) and
`src/diff-scope.ts` (filtering discovered files to the changed set).

## Why it exists

A full documentation run against a large codebase is expensive: it consumes LLM
tokens, wall-clock time, and API quota for every file group. When a developer
changes a handful of files between runs, re-documenting unchanged files wastes
all three resources. The [progress dashboard](../terminal-ui-and-progress/progress-dashboard.md) shows which groups are being processed in real time, making the impact of incremental scoping visible. The incremental generation system solves this by:

1. **Recording state**: After each run, Hem writes a `changelog.md` entry
   containing the git commit SHA at the time of generation.
2. **Computing diffs**: On the next run, Hem reads the previous SHA and uses
   `git diff` to determine which source files changed.
3. **Filtering scope**: The discovered file set is narrowed to only changed
   files before grouping and documentation begin.

## Run mode decision logic

Hem supports four run modes that determine which source files are documented.
The decision is made early in the pipeline, at step 10a' of `src/index.ts:403-462`.

```mermaid
stateDiagram-v2
    [*] --> ReadChangelog: Start pipeline
    ReadChangelog --> CheckFullFlag: readLastSHA()

    CheckFullFlag --> FullRun: --full flag set
    CheckFullFlag --> CheckPrevSHA: --full not set

    CheckPrevSHA --> InitialRun: prevSHA is null<br/>(no changelog or no marker)
    CheckPrevSHA --> ComputeDiff: prevSHA found

    ComputeDiff --> IncrementalRun: git diff succeeds
    ComputeDiff --> FallbackFullRun: git diff fails<br/>(SHA unreachable, git error)

    InitialRun --> GroupAndDocument: All text files
    FullRun --> GroupAndDocument: All text files<br/>(with warning if docs exist)
    IncrementalRun --> GroupAndDocument: Changed files only
    FallbackFullRun --> GroupAndDocument: All text files<br/>(with warning message)
```

| Run mode | Trigger | Files documented | Changelog written |
|---|---|---|---|
| **Initial run** | No `changelog.md` or no SHA marker | All discovered text files | Yes, with `isInitial: true` |
| **Incremental run** | Previous SHA found and `git diff` succeeds | Only changed files | Yes, with changed doc paths |
| **Forced full run** | `--full` CLI flag | All discovered text files | Yes, with `isInitial: false` |
| **Fallback full run** | Previous SHA found but `git diff` fails | All discovered text files | Yes, with `isInitial: false` |

### How the mode is determined step by step

1. `readLastSHA(destinationPath)` reads `changelog.md` for the most recent SHA
   marker (`src/index.ts:408`). If the file does not exist or has no marker,
   `prevSHA` is `null`.
2. If `--full` is set (`CLIOptions.full` at `src/types.ts:247-251`), the
   pipeline proceeds with all files regardless of `prevSHA`. A warning is
   emitted if existing docs are found.
3. If `prevSHA` is non-null and `--full` is not set, `computeChangedFiles()`
   runs `git diff --name-only <prevSHA>..HEAD` to find changed source files
   (`src/index.ts:424`).
4. `scopeToChangedFiles()` filters the discovery-phase `FileInfo[]` to only
   those whose paths appear in the git diff output (`src/index.ts:438`).
5. If `computeChangedFiles()` throws (e.g., the SHA no longer exists after a
   rebase), the pipeline falls back to a full run with a warning
   (`src/index.ts:456-462`).
6. If no changed files match the discovery filter (all changes were binary or
   outside the glob pattern), the pipeline exits early with code 0.

## Incremental generation data flow

The following diagram shows the complete data flow from reading the previous
changelog entry through writing the new one, spanning `src/changelog.ts`,
`src/diff-scope.ts`, and `src/index.ts`.

```mermaid
flowchart TD
    subgraph PreGeneration["Pre-generation (index.ts:403-462)"]
        CL["changelog.md<br/>in destination dir"] -->|readLastSHA| SHA["prevSHA<br/>(string | null)"]
        SHA -->|null| FULL["Full run<br/>(all text files)"]
        SHA -->|non-null| GD["git diff --name-only<br/>prevSHA..HEAD -- ."]
        GD -->|success| CP["changedPaths: string[]"]
        GD -->|failure| FALLBACK["Fallback full run<br/>(all text files)"]
        CP --> SCOPE["scopeToChangedFiles()<br/>filter FileInfo[] by changedPaths"]
        DISC["discoverFiles()<br/>FileInfo[]"] --> SCOPE
        SCOPE --> TF["textFiles: FileInfo[]<br/>(scoped to changes)"]
        TF -->|empty| SKIP["Exit early<br/>(no changes)"]
        TF -->|non-empty| PIPELINE["Continue to grouping"]
    end

    subgraph Generation["Documentation generation"]
        PIPELINE --> GROUP["Grouping phase"]
        GROUP --> EXPLORE["Exploration phase<br/>(see exploration-agent)"]
        EXPLORE --> DOC["Documentation phase<br/>(see documentation-agent)"]
        DOC --> POST["Post-processing<br/>(org, xref, arch, index)"]
    end

    subgraph PostGeneration["Post-generation (index.ts:734-758)"]
        POST --> GSHA["getCurrentSHA()<br/>git rev-parse HEAD"]
        POST --> DETECT["detectChangedDocs()<br/>git status --porcelain"]
        GSHA --> WRITE["writeChangelogEntry()"]
        DETECT --> WRITE
        WRITE --> CL2["Updated changelog.md<br/>(new entry prepended)"]
    end
```

## Interaction with retries

The [orchestrator](../cli-and-pipeline/orchestrator.md) retries failed documentation sessions once
(`GenerationSession.retryCount` max 1 at `src/types.ts:130`). Retry semantics
interact with incremental generation as follows:

- A failed-then-retried session that **succeeds on retry** produces files on
  disk. These files are detected by `detectChangedDocs()` via `git status` and
  appear in the changelog entry normally.
- A failed-then-retried session that **fails again** is permanently marked as
  failed in `GenerationResult`. Its group's files are not written to disk, so
  they do not appear in `detectChangedDocs()` output. The changelog entry still
  records whatever other docs were successfully generated.
- The changelog entry is written **after all generation and post-processing
  completes** (`src/index.ts:734`), so it captures the final state including
  any retry outcomes.

## Stale documentation for deleted files

When source files are deleted between runs, `scopeToChangedFiles()` in
`src/diff-scope.ts:28` filters `allFiles` (the current discovery result) against
`changedPaths` (the git diff output). Since deleted files no longer exist on
disk, they do not appear in `allFiles` from the discovery phase. This means:

- Deleted source files are **not re-documented** (correct behavior).
- However, documentation pages that were previously generated for deleted files
  are **not automatically cleaned up**. They remain in the destination directory
  as stale docs.
- The [organization agent](../inter-agent-communication/organization-agent.md)
  may notice and remove stale pages during post-processing, but this is not
  guaranteed -- the organization agent focuses on deduplication and structural
  consistency rather than source-file-existence validation.
- To force a clean slate, use `--full` or manually delete stale documentation
  pages from the destination directory.

## The `--full` flag

The `--full` CLI flag (`src/types.ts:247-251`) bypasses diff-scoping entirely:

- When set, `prevSHA` is ignored and all discovered text files are documented.
- A warning is emitted if existing docs are found in the destination, because
  full re-generation over existing docs may produce unpredictable results
  (duplicate content, conflicting structure).
- The `--full` flag still writes a changelog entry with `isInitial` set to
  `prevSHA === null` (`src/index.ts:744`). This means a `--full` run over an
  existing changelog records a normal (non-initial) entry.

## How groups are affected by incremental scoping

Incremental scoping filters the `textFiles` array **before** the grouping
phase runs. This means that groups are formed only from the changed files, not
from the full codebase. The grouping agent (or heuristic fallback) at
`src/index.ts:524` receives only the scoped subset of files.

### Consequences for documentation structure

| Scenario | Behavior |
|---|---|
| All files in a previous group changed | The grouping agent may recreate a group with the same or similar structure. Documentation is regenerated for that group. |
| Some files in a previous group changed | Only the changed files enter grouping. The grouping agent forms new groups from the reduced file set. Previous documentation pages for unchanged files in the same group are **not updated**. |
| No files in a previous group changed | None of those files enter the pipeline. The group is not recreated, and its documentation is untouched. |
| New files added | New files appear in the scoped set and are grouped alongside other changed files. |

### Groups are re-formed, not preserved

A critical detail: Hem does **not** preserve group definitions across runs.
Each run forms groups from scratch based on whatever files enter the grouping
phase. During an incremental run, this means:

1. The scoped `textFiles` (changed files only) are passed to the grouping agent
   (`src/index.ts:524`).
2. The grouping agent (or [heuristic fallback](../discovery-and-grouping/heuristic-grouping.md) at `src/index.ts:529`) clusters
   these files into groups independently of any previous run's groups. The [LLM grouping agent](../discovery-and-grouping/llm-grouping-agent.md) is attempted first when available.
3. The new groups may differ from previous runs -- a file that was in a
   "database" group on a full run might land in a "utilities" group during an
   incremental run if its group peers did not change.

This means documentation pages produced by incremental runs may use different
group names and directory structures than those from full runs. The
[organization agent](../inter-agent-communication/organization-agent.md)
mitigates this during post-processing by reorganizing and deduplicating, but
some structural divergence is possible.

### When to use `--full` to reset group structure

If incremental runs have caused documentation structure to drift (e.g.,
inconsistent group names, duplicate topics across groups), running `hem --full`
re-documents the entire codebase and produces a consistent group structure from
the full file set.

## The `isInitial` parameter

The `isInitial` parameter passed to `writeChangelogEntry()` is determined by
whether `prevSHA` was `null` at the start of the run (`src/index.ts:744`):

- `prevSHA === null` means either `changelog.md` did not exist or it contained
  no SHA marker. This triggers `isInitial: true`, producing a changelog entry
  with the text "Initial documentation generation" instead of listing individual
  file paths.
- `prevSHA !== null` means a previous SHA was found (even if `--full` was used
  or the SHA was unreachable). This triggers `isInitial: false`, producing a
  changelog entry with the list of changed doc paths.

The determination is based on the **absence of a previous SHA**, not the absence
of the changelog file itself. A changelog file that exists but has no
`<!-- hem-sha: ... -->` marker (e.g., manually created or corrupted) is treated
as an initial run.

## Related documentation

- [Changelog Management](./changelog-management.md) -- Format, read/write
  operations, and git commands used by the changelog module
- [Diff Scoping](./diff-scoping.md) -- How `scopeToChangedFiles()` filters
  discovered files
- [Integration Reference](./integration-reference.md) -- Git CLI, Node.js fs,
  and child_process operational details
- [File Discovery](../discovery-and-grouping/file-discovery.md) -- How
  `discoverFiles()` produces the `FileInfo[]` array filtered by diff-scoping
- [Discovery Shared Types](../discovery-and-grouping/shared-types.md) --
  `FileInfo` interface consumed by `scopeToChangedFiles()`
- [Shared Type Definitions](../terminal-ui-and-progress/shared-types.md) --
  `CLIOptions.full`, `GenerationSession`, and other types
- [Organization Agent](../inter-agent-communication/organization-agent.md) --
  Post-processing agent that may clean up stale documentation
- [Session Management](../exploration-and-documentation/session-management.md) --
  Retry semantics for failed documentation sessions
- [Exploration & Documentation Pipeline](../exploration-and-documentation/overview.md) --
  The exploration and documentation phases that consume the scoped file set
- [Heuristic Grouping](../discovery-and-grouping/heuristic-grouping.md) --
  How scoped files are clustered into groups after diff filtering
- [LLM Grouping Agent](../discovery-and-grouping/llm-grouping-agent.md) --
  LLM-based grouping attempted before heuristic fallback on the scoped file set
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) --
  Debugging the post-processing organization pass that runs after generation
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) --
  Terminal UI that displays pipeline progress including incremental run status
- [Index Agent](../post-processing/index-agent.md) --
  Post-processing agent that generates the landing page after all generation completes
- [Output Management](../terminal-ui-and-progress/output-management.md) --
  Destination directory scanning and cleanup after documentation generation
- [Search Index Pipeline Integration](../search-index/pipeline-integration.md) --
  How the search index is updated pre- and post-generation, providing agents
  with context about existing documentation
- [CLI Troubleshooting](../cli-and-pipeline/troubleshooting.md) -- Exit codes
  for "no source changes" and "could not compute diff" scenarios
