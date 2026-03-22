# Output Management

The output module (`src/output.ts`) handles all filesystem operations for Hem's
documentation destination directory. It provides path resolution with traversal
attack prevention, directory scaffolding, Markdown file scanning, programmatic
table-of-contents generation, architecture overview writing, and empty directory
cleanup.

## Why it exists

Hem's LLM agents (see [Documentation Agent](../exploration-and-documentation/documentation-agent.md)) write documentation files directly to disk via the OpenCode
edit tool. The output module provides the safety and structural guarantees that
make this direct-write architecture viable:

1. **Path confinement**: Every output path is validated to ensure it stays within
   the destination directory, preventing agents from accidentally (or
   maliciously, via prompt injection) writing to arbitrary filesystem locations.
2. **Structural navigation**: The TOC and architecture overview are generated
   programmatically rather than by LLM, ensuring deterministic, correct
   navigation documents.
3. **Post-run cleanup**: After agents finish and post-processing completes, empty
   directories left behind by file reorganization are cleaned up.

## Path traversal prevention

### How `resolveOutputPath()` works

The `resolveOutputPath()` function at `src/helpers/paths.ts:48-63` prevents path
traversal attacks through a two-step validation:

```
resolveOutputPath(destinationPath, relativePath):
  1. absoluteDestination = resolve(destinationPath)
  2. resolved = resolve(absoluteDestination, normalize(relativePath))
  3. rel = relative(absoluteDestination, resolved)
  4. REJECT if rel starts with ".." OR resolve(absoluteDestination, rel) !== resolved
  5. RETURN resolved
```

Step by step:

1. **Normalize the destination** to an absolute path using `path.resolve()`.
2. **Resolve the relative path** against the destination, first normalizing it
   to collapse any `.` or `..` segments.
3. **Compute the relative path** from the destination to the resolved path.
4. **Reject if the relative path escapes**: If `rel` starts with `..`, the
   resolved path is outside the destination. The second check
   (`resolve(absoluteDestination, rel) !== resolved`) catches edge cases where
   `path.relative()` produces a non-normalized result due to symlinks or
   platform-specific path handling.
5. **Return the safe absolute path** for use by callers.

This function uses only Node.js `path` module operations (`resolve`,
`normalize`, `relative`) and is defined in `src/helpers/paths.ts`. The
`isPathWithin` function used for the destination-source relationship validation
is also in `src/helpers/paths.ts:22-35`.

### What filesystem permissions are required

The destination directory requires:
- **Read permission**: For `scanDocFiles()` and `removeEmptyDirs()`.
- **Write permission**: For `mkdir`, `writeFile` operations.
- **Execute permission on directories**: Required by Node.js for directory
  traversal.

Standard `755` (directory) / `644` (file) permissions are sufficient. If the
destination is on a read-only filesystem, `mkdir` with `{ recursive: true }`
will throw an `EROFS` error that propagates to the caller.

### File encoding

All files are written using `utf-8` encoding, explicitly specified in the
`writeFile()` calls (see `src/output.ts:237`).

## Directory scaffolding

### `ensureDestinationDir()`

Creates the destination directory if it does not already exist:

```
destination/
```

The function calls `mkdir` with `{ recursive: true }`, so it is idempotent --
calling `ensureDestinationDir()` multiple times has no adverse effect. If the
directory already exists, the call is a no-op.

All subdirectories (e.g., feature-specific folders, topic groupings) are created
dynamically by the documentation agents themselves as they write files. There
are no prescribed subdirectories.

See: `src/output.ts:37-43`

### `validateDestinationPath()`

Checks whether the destination directory is inside the source directory. If so,
it logs a note that destination files will be excluded from source scanning.
This relies on `isPathWithin()` from `src/helpers/paths.ts:22-35`.

## File scanning

### How `scanDocFiles()` works

The `scanDocFiles()` function at `src/output.ts:56-74` uses fast-glob to find
all `.md` files in the destination directory:

```typescript
fg("**/*.md", {
    cwd: absoluteDestination,
    absolute: false,
    onlyFiles: true,
    dot: false,
})
```

Key configuration choices:

| Option | Value | Why |
|---|---|---|
| `absolute` | `false` | Returns relative paths for use in link generation |
| `onlyFiles` | `true` | Excludes directories from results |
| `dot` | `false` | Excludes hidden files (e.g., `.DS_Store`) |

Results are sorted alphabetically for deterministic output.

### Why scan files instead of deriving from a plan?

Earlier versions of Hem used a `DocumentationPlan` to track what files should
exist. The current architecture (v2, documented in `src/output.ts:11-13`)
removes this indirection. Agents write files directly, and the TOC generator
scans what actually exists on disk. This approach:

- **Eliminates plan-reality drift**: The TOC always reflects what was actually
  generated, not what was planned.
- **Supports agent autonomy**: Agents can create additional files (TSGs,
  sub-pages) without pre-registration. See [Documentation Agent](../exploration-and-documentation/documentation-agent.md) for how agents write files.
- **Handles post-processing**: The [organization agent](../inter-agent-communication/organization-agent.md) may merge, rename, or
  delete files. Scanning after post-processing captures the final state.

### How fast-glob handles symlinks

By default, fast-glob follows symbolic links (`followSymbolicLinks: true`). In
Hem's usage, the destination directory is typically a regular directory without
symlinks, but if symlinks exist:

- Symlinked `.md` files will be included in the results.
- Symlinked directories will be traversed.
- Broken symlinks are silently skipped (fast-glob suppresses `ENOENT` errors).

### Performance characteristics

fast-glob is designed for high-performance directory traversal. For typical
documentation output directories (tens to hundreds of files), scanning completes
in single-digit milliseconds. Even for very large outputs (thousands of files),
fast-glob's streaming architecture keeps memory usage constant.

### Excluding patterns from the TOC scan

The current `scanDocFiles()` implementation does not expose an `ignore` option.
To exclude specific patterns, you would modify the `fg()` call to include an
`ignore` array:

```typescript
fg("**/*.md", {
    cwd: absoluteDestination,
    ignore: ["**/draft-*.md"],
    // ... other options
})
```

## Table of contents generation

### How TOC generation works

The TOC is generated in two steps:

1. **Scan**: `scanDocFiles()` returns all `.md` files in the destination.
2. **Generate**: `generateTableOfContents()` or `generateTocLinkList()` produces
   the Markdown content.

The generated TOC is structured as:

```
# {projectName} Documentation

This documentation covers {N} pages.

## Quick navigation        ← only if architecture.md exists
- [Architecture Overview](./architecture.md)

## {Directory Name}        ← one section per subdirectory (alphabetical)
- [Page Title](./path/to/file.md)

## Troubleshooting Guides  ← special section for tsgs/
- [Guide Title](./tsgs/guide.md)

## Overview                ← top-level files (excluding index.md, architecture.md)
- [Page Title](./file.md)
```

### The `<!-- TOC -->` placeholder mechanism

The TOC supports two generation modes:

1. **AI-generated index with procedural TOC**: The [IndexAgent](../post-processing/index-agent.md) generates an
   `index.md` file containing narrative content and a `<!-- TOC -->` placeholder.
   The `replaceTocPlaceholder()` function at `src/output.ts:212-222` replaces
   this placeholder with the procedurally generated link list.

2. **Fallback**: If the AI-generated content does not contain `<!-- TOC -->`,
   the link list is appended at the end of the file.

3. **Fully procedural**: If no AI-generated index exists, the orchestrator
   calls `generateTableOfContents()` to produce the entire index from scratch.

This dual approach combines AI-authored narrative context (explaining what the
project is, why the documentation exists) with guaranteed-correct navigation
links (never broken, never missing pages).

See: `src/output.ts:90-113` (`generateTableOfContents`),
`src/output.ts:131-199` (`generateTocLinkList`), and
`src/output.ts:212-222` (`replaceTocPlaceholder`)

### Acronym map and title generation

The `fileToTitle()` function converts kebab-case filenames to display titles
with acronym awareness:

| Filename | Generated title |
|---|---|
| `user-authentication.md` | User Authentication |
| `llm-grouping-agent.md` | LLM Grouping Agent |
| `sse-relay-lifecycle.md` | SSE Relay Lifecycle |
| `api-key-management.md` | API Key Management |
| `cli-entry-point.md` | CLI Entry Point |
| `opencode-sdk-usage.md` | OpenCode SDK Usage |

The `ACRONYM_MAP` constant at `src/helpers/strings.ts:65-74` defines these mappings:

| Key | Replacement |
|---|---|
| `llm` | `LLM` |
| `cli` | `CLI` |
| `sdk` | `SDK` |
| `sse` | `SSE` |
| `mcp` | `MCP` |
| `api` | `API` |
| `ui` | `UI` |
| `opencode` | `OpenCode` |

**How to extend with new domain-specific terms**: Add new entries to the
`ACRONYM_MAP` object in `src/helpers/strings.ts:65-74`. The key must be the lowercase
version of the word as it appears in kebab-case filenames. The value is the
canonical casing to use in titles. For example, to add support for "GraphQL":

```typescript
const ACRONYM_MAP: Record<string, string> = {
    // ... existing entries
    graphql: "GraphQL",
};
```

The `dirToHeading()` function converts kebab-case directory names to section
headings using simple first-letter capitalization only. Unlike `fileToTitle()`,
it does **not** consult the `ACRONYM_MAP`. This means directory names like
`api-reference` become "Api Reference" (not "API Reference"). To get
acronym-aware directory headings, the acronym map lookup would need to be added
to `dirToHeading()`.

See: `src/helpers/strings.ts:51-56`

## Architecture overview writing

The `writeArchitectureOverview()` function writes content to
`{destination}/architecture.md`. The content itself is generated by the
[`ArchitectureAgent`](../post-processing/architecture-agent.md) (see [Inter-Agent Communication -- Organization Agent](../inter-agent-communication/organization-agent.md) and
[Arbiter Agent](../inter-agent-communication/arbiter-agent.md));
this function only handles the file write.

## Empty directory cleanup

### How `removeEmptyDirs()` works

After post-processing ([organization](../inter-agent-communication/organization-agent.md), [cross-references](../inter-agent-communication/overview.md)), some directories may be
left empty because files were merged or deleted. The `removeEmptyDirs()` function
at `src/output.ts:270-302` cleans these up:

1. **Bottom-up walk**: Recursively enters all subdirectories before processing
   the current directory. This ensures nested empty directories are removed
   first, potentially making their parent empty.
2. **Attempt removal**: Calls `fs.rmdir()` on each directory (except the root
   destination). This call throws `ENOTEMPTY` if the directory still has
   entries, which is silently caught.
3. **Root protection**: The destination directory itself is never removed.

### Race condition handling

The cleanup function silently ignores all errors, which handles several
concurrent-write scenarios:

- **`ENOTEMPTY`**: Directory has files — expected, not an error.
- **`ENOENT`**: Directory was already removed by another process — safe to
  ignore.
- **`EACCES`/`EPERM`**: Permission error — logged nowhere, but the directory
  remains. This is acceptable because cleanup is a best-effort operation.

In practice, `removeEmptyDirs()` is called after all agents have finished and
post-processing is complete, so concurrent writes are unlikely. The error
silencing provides defense-in-depth against unexpected filesystem activity.

```mermaid
flowchart TD
    START["removeEmptyDirs(destination)"] --> WALK["walk(destination)"]
    WALK --> READ["readdir(dir)"]
    READ -->|error| RETURN1["return (skip)"]
    READ -->|entries| RECURSE["For each subdirectory:<br/>walk(subdir)"]
    RECURSE --> CHECK{"dir !== root?"}
    CHECK -->|yes| RMDIR["rmdir(dir)"]
    CHECK -->|no| DONE["done"]
    RMDIR -->|ENOTEMPTY| IGNORE["catch: ignore"]
    RMDIR -->|success| DONE
    IGNORE --> DONE
```

## Related documentation

- [Overview](./overview.md) -- Layer architecture and module summary
- [Progress Dashboard](./progress-dashboard.md) -- Terminal UI components
- [Shared Type Definitions](./shared-types.md) -- Types used across modules
- [Integration Reference](./integration-reference.md) -- fast-glob and Node.js
  fs details
- [File Discovery](../discovery-and-grouping/file-discovery.md) -- uses fast-glob for source scanning
- [Discovery Shared Types](../discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` types that flow through the pipeline
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- post-processing agent that triggers `removeEmptyDirs()` cleanup
- [Index Agent](../post-processing/index-agent.md) -- post-processing agent that generates `index.md` with the `<!-- TOC -->` placeholder
- [Decision Queue](../inter-agent-communication/decision-queue.md) -- uses `fs.watch` on the same destination directory for MERGE/DELETE sequencing
- [Documentation Agent](../exploration-and-documentation/documentation-agent.md) -- agent that writes files to the destination directory
- [Changelog Management](../incremental-generation/changelog-management.md) -- how `detectChangedDocs()` uses `git status` on the destination directory to record which files changed
- [Incremental Generation](../incremental-generation/overview.md) -- pipeline-level overview of how destination directory state drives incremental runs
- [Diff Scoping](../incremental-generation/diff-scoping.md) -- how `scopeToChangedFiles()` filters discovered files before they enter the generation pipeline
- [Exploration Agent](../exploration-and-documentation/exploration-agent.md) -- upstream read-only agent whose findings feed the documentation agents that write to this directory
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAndWait()` and session tracking used by agents that write to the destination directory
- [Arbiter Agent](../inter-agent-communication/arbiter-agent.md) -- coordinates MERGE/DELETE operations during post-processing that affect destination directory contents
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- debugging filesystem watcher issues and the organization pass
- [String Transformations](../helpers/string-transformations.md) -- `ACRONYM_MAP`
  and `fileToTitle()` used by the TOC generator for title generation
- [Search Index Pipeline Integration](../search-index/pipeline-integration.md) --
  how the search index is updated from files in the destination directory
- [Architecture Agent](../post-processing/architecture-agent.md) -- generates
  the `architecture.md` content written by `writeArchitectureOverview()`
