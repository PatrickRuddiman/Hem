# Diff Scoping

The diff-scope module (`src/diff-scope.ts`) provides the filtering logic that
bridges Hem's [file discovery](../discovery-and-grouping/file-discovery.md)
phase with the git-derived set of changed source files. It takes the full
`FileInfo[]` array from discovery and narrows it to only files that changed
since the last Hem run.

## What it does

The module exports a single function, `scopeToChangedFiles()`, which performs a
set intersection between all discovered files and the paths returned by
`git diff`. This ensures that only source files which (a) exist on disk and
(b) changed since the previous commit SHA proceed into the grouping and
documentation phases.

## Why it exists

The `computeChangedFiles()` function in
[`src/changelog.ts`](./changelog-management.md) returns raw path strings from
`git diff`. These paths need to be matched against the typed `FileInfo[]` array
produced by the discovery phase. The diff-scope module encapsulates this
matching logic, including cross-platform path normalization, in a focused,
testable function.

## How `scopeToChangedFiles()` works

The function at `src/diff-scope.ts:28-39`:

```
scopeToChangedFiles(allFiles: FileInfo[], changedPaths: string[]): FileInfo[]
  1. Build a Set from changedPaths, normalizing each path (backslash → forward slash)
  2. Filter allFiles to those whose .path (also normalized) exists in the Set
  3. Return the filtered FileInfo[] subset
```

### Path normalization for cross-platform correctness

The function normalizes paths by replacing all backslashes with forward slashes
at two points:

1. **Building the Set** (`src/diff-scope.ts:34`): Each `changedPaths` entry is
   normalized before insertion.
2. **Filtering** (`src/diff-scope.ts:38`): Each `FileInfo.path` is normalized
   before the Set lookup.

This is necessary because:

- On **Unix/macOS**, both git and Node.js use forward slashes consistently.
  The normalization is a no-op.
- On **Windows**, `git diff --name-only` returns forward-slash paths (git always
  uses forward slashes internally), but `FileInfo.path` is produced by
  `path.relative()` which returns backslash-separated paths on Windows. Without
  normalization, `Set.has()` would never match.

The normalization uses a simple `replace(/\\/g, "/")` regex rather than
`path.posix.normalize()` because:

- It handles the only cross-platform difference (path separator).
- It avoids importing the `path` module for a single character replacement.
- It does not alter the path structure (no `.` or `..` resolution needed, since
  both inputs are already relative to the source root).

### Windows-specific edge cases

The backslash-to-forward-slash normalization handles the primary cross-platform
concern, but some Windows-specific path scenarios deserve attention:

| Edge case | Handled? | Details |
|---|---|---|
| Standard Windows paths (`src\foo\bar.ts`) | Yes | The `replace(/\\/g, "/")` normalization converts these correctly. |
| UNC paths (`\\server\share\repo\src\file.ts`) | Not applicable | UNC paths would appear in absolute paths, but both `FileInfo.path` and `changedPaths` are relative to the source root. Relative paths do not use UNC prefixes. |
| Long paths (> 260 characters) | Partially | Node.js 14+ and git for Windows handle long paths when `core.longpaths` is enabled. The normalization itself is unaffected by path length, but `git diff` may fail if `core.longpaths` is not set. |
| Junction points / symlinks | Depends on git config | If the source directory is accessed through a junction point, `path.relative()` and `git rev-parse --show-toplevel` may resolve to different physical paths, causing prefix stripping to fail in `computeChangedFiles()`. Use canonical (non-junction) paths for `--source`. |
| Mixed separators in a single path (`src/foo\bar.ts`) | Yes | The global regex replaces all backslashes regardless of position. |
| Drive letter case (`C:\` vs `c:\`) | Not applicable | Relative paths do not include drive letters. |

**Recommendation for Windows users**: Use forward slashes in the `--source`
CLI argument and ensure `git config core.longpaths true` is set for
repositories with deeply nested files.

### How `FileInfo.path` is set

`FileInfo.path` is a relative path from the source root, produced by
`path.relative(sourcePath, absolutePath)` during discovery (see
[File Discovery](../discovery-and-grouping/file-discovery.md)). The
`changedPaths` from `computeChangedFiles()` are also relative to the source
root (after stripping the repo-to-source prefix in `src/changelog.ts:98-104`).
This ensures both sides of the comparison use the same reference point.

## What happens to deleted files

`scopeToChangedFiles()` only retains files that exist in **both** `allFiles`
and `changedPaths`. This has important implications for deleted files:

| Scenario | In `allFiles`? | In `changedPaths`? | Result |
|---|---|---|---|
| Modified file | Yes | Yes | Included (re-documented) |
| New file | Yes | Yes | Included (documented) |
| Deleted file | No (not on disk) | Yes (in git diff) | **Excluded** |
| Unchanged file | Yes | No | Excluded (not re-documented) |

Deleted source files appear in `git diff --name-only` output but are absent
from `allFiles` because they no longer exist on disk. The set intersection
naturally excludes them.

However, **documentation pages previously generated for deleted files are not
cleaned up** by this module. The diff-scope module only controls which source
files enter the pipeline -- it does not manage the output directory. Stale
documentation pages persist until manually removed or addressed by the
[organization agent](../inter-agent-communication/organization-agent.md) during
post-processing. See the
[overview](./overview.md#stale-documentation-for-deleted-files) for details.

## Integration with the pipeline

The function is called at `src/index.ts:438`:

```
textFiles = deps.scopeToChangedFiles(textFiles, changedPaths);
```

At this point:

- `textFiles` is the `FileInfo[]` array from discovery, already filtered to
  exclude binary files.
- `changedPaths` is the `string[]` from `computeChangedFiles()`.
- The result replaces `textFiles`, which flows into the grouping phase.

After scoping, the pipeline checks whether any files remain
(`src/index.ts:448`). If the scoped set is empty (all changes were binary or
outside the glob pattern), the pipeline exits early with code 0. Otherwise, the
scoped files proceed to the [grouping phase](../discovery-and-grouping/overview.md),
where they may be clustered by the
[LLM grouping agent](../discovery-and-grouping/llm-grouping-agent.md) or
the [heuristic fallback](../discovery-and-grouping/heuristic-grouping.md).

## Edge cases

### No changed files at all

If `changedPaths` is empty (no source files changed between the previous SHA
and HEAD), the check at `src/index.ts:429-436` catches this **before**
`scopeToChangedFiles()` is called. The pipeline exits with
"No source changes since last run -- skipping generation."

### All changed files are outside the discovery glob

If source files changed but none match the discovery glob (e.g., changes to
`README.md` when the glob is `**/*.ts`), `allFiles` does not contain them.
The intersection is empty, and the pipeline exits with
"Changed files do not match the discovery filter -- skipping generation."

### Changed files in a subdirectory not scanned

If the source directory (`--source`) is `./src` but changes occurred in
`./tests`, those paths will not appear in `allFiles` (discovery only scans the
source directory) and will not match. The pipeline exits early or proceeds with
only the changes within `./src`.

## Related documentation

- [Overview](./overview.md) -- Run mode decision logic and the full incremental
  generation pipeline
- [Changelog Management](./changelog-management.md) -- How `computeChangedFiles()`
  produces the `changedPaths` array
- [Integration Reference](./integration-reference.md) -- Git CLI and Node.js
  operational details
- [File Discovery](../discovery-and-grouping/file-discovery.md) -- How
  `discoverFiles()` produces the `FileInfo[]` array
- [Discovery Shared Types](../discovery-and-grouping/shared-types.md) --
  `FileInfo` interface definition
- [Heuristic Grouping](../discovery-and-grouping/heuristic-grouping.md) --
  How filtered files are clustered into groups after diff-scoping narrows the set
- [LLM Grouping Agent](../discovery-and-grouping/llm-grouping-agent.md) --
  Semantic grouping that may process the scoped file set
- [Exploration & Documentation Pipeline](../exploration-and-documentation/overview.md) --
  The downstream pipeline that consumes the scoped `FileInfo[]` array
- [Organization Agent](../inter-agent-communication/organization-agent.md) --
  Post-processing agent that may clean up stale documentation from deleted files
- [Output Management](../terminal-ui-and-progress/output-management.md) --
  File scanning and empty directory cleanup after generation and organization
- [Shared Type Definitions (UI)](../terminal-ui-and-progress/shared-types.md) --
  `CLIOptions` and `GenerationResult` types referenced in the pipeline
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- Where diff scoping
  executes as step 10a' in the pipeline sequence
- [Cross-Reference Linking](../cross-references/overview.md) -- Post-processing
  phase that operates on documentation produced from the scoped file set
