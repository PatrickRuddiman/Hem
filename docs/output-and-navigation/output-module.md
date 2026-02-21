# Output Module

The output module (`src/output.ts`) provides procedural utilities for
destination directory management, path safety, documentation file scanning,
table of contents generation, and post-pipeline cleanup. It is the non-LLM
backbone of the Output & Navigation group — every structural file operation
flows through this module.

## Why it exists

While agents write documentation content via LLM sessions, the infrastructure
around those writes — creating directories, validating paths, scanning results,
generating navigation, and cleaning up — must be deterministic and reliable.
The output module provides this foundation, ensuring that all writes stay
confined to the destination directory and that the navigation structure
accurately reflects what actually exists on disk.

## Path safety

### `resolveOutputPath()` — preventing path traversal

The `resolveOutputPath()` function at `src/output.ts:71-86` prevents path
traversal attacks by validating that any resolved output path remains within the
destination directory.

**How it works:**

1. Resolves the destination path to an absolute path
2. Normalizes the relative path and resolves it against the destination
3. Computes `path.relative()` from destination to the resolved path
4. Rejects the path if the relative result starts with `..` OR if
   re-resolving the relative path does not produce the same absolute path

**The dual check** (both `startsWith('..')` and identity comparison) guards
against two classes of attack:

- **Direct traversal**: Paths like `../../etc/passwd` where `relative()` yields
  a `..`-prefixed result
- **Symbolic link or normalization tricks**: Cases where `relative()` produces a
  non-`..` string but the round-trip through `resolve()` lands in a different
  location (e.g., symlinks that resolve to paths outside the destination)

**Known edge cases:**

- **Symlinks inside the destination**: If the destination directory contains
  symlinks pointing outside it, `resolveOutputPath()` will accept paths through
  those symlinks because it operates on lexical path resolution, not filesystem
  resolution. The `normalize()` call resolves `.` and `..` segments but does not
  follow symlinks. To fully prevent this, the destination directory should not
  contain symlinks to external locations.
- **Case-insensitive filesystems**: On macOS (HFS+) or Windows (NTFS), paths
  with different casing could resolve to the same file. The current check is
  case-sensitive, matching Node.js `path.resolve()` behavior.
- **Unicode normalization**: Filenames with composed vs. decomposed Unicode
  characters (e.g., `é` as one codepoint vs. `e` + combining accent) are
  treated as different paths by this check, even if the filesystem treats them
  as identical.

### `validateDestinationPath()` — source/destination overlap detection

When the destination directory is inside the source directory (a common
configuration like `./docs` inside `./`), `validateDestinationPath()` at
`src/output.ts:97-110` logs a note alerting that destination files will be
excluded from scanning. This uses `isPathWithin()` from `src/discovery.ts`,
which performs a prefix-based check on resolved absolute paths.

The actual exclusion happens in the discovery module (`src/discovery.ts:189`),
not in the output module — `validateDestinationPath()` only logs the advisory
message. The discovery scanner skips any file whose absolute path falls within
the destination directory, preventing generated documentation from being
re-scanned as source code.

## Destination directory management

### `ensureDestinationDir()`

Creates the destination directory and the `tsgs/` subdirectory if they do not
exist. Uses `mkdir` with `{ recursive: true }` so it is idempotent.

### Why `tsgs/` is the only prescribed subdirectory

The `tsgs/` subdirectory is created upfront by `ensureDestinationDir()` at
`src/output.ts:57` because it is the only directory with a prescribed role in
the documentation quality standards (spec.md FR-007). Troubleshooting guides
(TSGs) must always go in `tsgs/` regardless of how agents choose to organize
other content. All other subdirectories are created dynamically by the
documentation agents as they write files — the output module does not
pre-create them.

This design gives agents full autonomy over directory structure while ensuring
the one mandatory convention is always satisfied.

### `removeEmptyDirs()` — post-pipeline cleanup

After all agents complete and the orchestrator shuts down, `removeEmptyDirs()`
at `src/output.ts:417-449` recursively removes empty subdirectories left behind
by agents (e.g., when the organization agent moves files out of a directory).

**How it works:**

1. Walks the directory tree bottom-up (depth-first recursion, processing children
   before parents)
2. After recursing into all subdirectories, attempts `rmdir()` on the current
   directory
3. `rmdir()` throws `ENOTEMPTY` if the directory still contains files — this
   error is silently caught
4. The root destination directory is never removed (explicit check at line 439)

**Race condition handling:**

The function is called at `src/index.ts:631`, which is after `orchestrator.shutdown()`
at line 634 (inside the `finally` block). Since all agent sessions have
terminated by this point, no agents are still writing files. The cleanup runs in
a single-threaded context with no concurrent writers.

The silent error suppression (`catch {}` blocks at lines 426 and 443) handles:

- **ENOTEMPTY**: Directory has files — not empty, skip it
- **EACCES**: Permission denied — skip gracefully
- **ENOENT**: Directory was removed by another concurrent call — skip
- **Any other error**: Suppressed to ensure cleanup never crashes the pipeline

### Required filesystem permissions

The destination directory requires:

- **Read + write + execute** on the directory itself (to list contents, create
  files, and create subdirectories)
- **Write** permission on files within it (for agents to edit via the OpenCode
  edit tool)

On Unix systems, this typically means `rwx` (0755) for directories and `rw-`
(0644) for files. The `mkdir` call with `{ recursive: true }` uses the
process's umask to determine permissions for newly created directories.

## File scanning with fast-glob

### `scanDocFiles()`

The `scanDocFiles()` function at `src/output.ts:123-141` discovers all
documentation files in the destination directory using the fast-glob library.

**Configuration:**

| Option | Value | Effect |
|---|---|---|
| Pattern | `**/*.md` | Matches all Markdown files at any depth |
| `cwd` | Absolute destination path | Scopes the scan to the destination directory |
| `absolute` | `false` | Returns relative paths like `features/auth.md` |
| `onlyFiles` | `true` | Excludes directories from results |
| `dot` | `false` | Excludes dot-files (e.g., `.hidden.md`) |

Results are sorted alphabetically for deterministic output across runs.

### Symlink behavior

With `dot: false` and no explicit `followSymbolicLinks` setting, fast-glob
defaults to `followSymbolicLinks: true`. This means:

- Symlinks to `.md` files will be included in results
- Symlinks to directories will be followed, and `.md` files within them will
  be discovered
- Broken symlinks are silently ignored (fast-glob's default behavior)

If the destination directory contains symlinks to locations outside the
destination, those linked files will appear in the scan results and be included
in the TOC. This is generally harmless (the TOC will contain valid relative
links) but could be surprising if external files appear in the navigation.

### Performance characteristics

fast-glob uses `@nodelib/fs.walk` for directory traversal, which batches
`readdir` calls efficiently. For typical documentation destinations with
10-200 files, scanning completes in single-digit milliseconds. Even for large
destinations with thousands of files, fast-glob performs well because:

- The `onlyFiles: true` option prevents stat calls on matched entries
- The `**/*.md` pattern allows early pruning of non-matching files
- No ignore patterns are needed (the destination directory contains only
  generated files)

The scan is called multiple times per pipeline run (4-5 times typically), but
this has negligible performance impact.

## Table of contents generation

### Section ordering

The `generateTocLinkList()` function at `src/output.ts:200-281` produces a
navigable, sectioned link list. The ordering is:

1. **Quick Navigation** — Link to `architecture.md` (if present)
2. **Subdirectory sections** — Alphabetical by directory name (excluding `tsgs/`
   and top-level files)
3. **Troubleshooting Guides** — All files in `tsgs/` (always rendered with the
   heading "Troubleshooting Guides")
4. **Overview** — Top-level files (excluding `index.md` and `architecture.md`)

Within each section, files are sorted alphabetically.

This ordering puts navigational aids first (architecture overview), then groups
content by directory, then places operational content (TSGs) near the end, and
finally lists ungrouped overview files.

### Acronym-aware title formatting

The `fileToTitle()` function at `src/output.ts:354-369` converts kebab-case
filenames to display titles with acronym awareness. It uses the `ACRONYM_MAP`
constant at `src/output.ts:330-341`.

**Current acronym mappings:**

| Kebab-case word | Display form |
|---|---|
| `llm` | LLM |
| `cli` | CLI |
| `sdk` | SDK |
| `sse` | SSE |
| `mcp` | MCP |
| `tsg` | TSG |
| `tsgs` | TSGs |
| `api` | API |
| `ui` | UI |
| `opencode` | OpenCode |

**Adding new acronyms:**

To add a new acronym, add an entry to the `ACRONYM_MAP` object in
`src/output.ts:330-341`. The key must be the lowercase kebab-case word, and the
value is the desired display form. For example, to add "AWS":

```
aws: "AWS",
```

After adding the entry, any filename containing that word segment will use the
new casing. For instance, `aws-integration.md` would render as "AWS Integration"
in the TOC.

### `replaceTocPlaceholder()`

Merges AI-generated narrative content with the procedural TOC:

- If `<!-- TOC -->` is found in the agent's content, it is replaced with the
  link list
- If the placeholder is missing, the link list is appended after the content
  with two blank lines of separation

This dual-path approach ensures the TOC always appears, regardless of whether
the LLM followed instructions about the placeholder.

### `generateTableOfContents()` — procedural fallback

The full procedural fallback at `src/output.ts:158-181` generates a complete
`index.md` with:

- An H1 title: `# {projectName} Documentation`
- A page count line
- The full TOC link list from `generateTocLinkList()`

This produces a functional but minimal landing page without the narrative
context that the IndexAgent would provide.

## File write utilities

### `writeTableOfContents()`

Writes content to `{destinationPath}/index.md`. Creates the destination
directory if it does not exist (belt-and-suspenders safety since
`ensureDestinationDir()` runs earlier).

### `writeArchitectureOverview()`

Writes content to `{destinationPath}/architecture.md`. Note: in the current
pipeline, the ArchitectureAgent writes `architecture.md` directly via the edit
tool, so this function serves as a utility for programmatic writes if needed.

## Troubleshooting filesystem errors

For guidance on diagnosing `EACCES`, `ENOENT`, and other filesystem errors, see
[Filesystem and Path Safety Issues](../tsgs/filesystem-and-path-safety.md).

## Related documentation

- [Output & Navigation Overview](./overview.md)
- [Architecture Agent](./architecture-agent.md)
- [Index Agent](./index-agent.md)
- [Filesystem and Path Safety Issues](../tsgs/filesystem-and-path-safety.md)
- [File Discovery & Grouping](../file-discovery-and-grouping.md) — The
  `isPathWithin()` utility used by `validateDestinationPath()`
