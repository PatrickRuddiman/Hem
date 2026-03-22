# Changelog Management

## What it does

The changelog module (`src/changelog.ts`) manages the `changelog.md` file in
Hem's documentation destination directory (see [Output Management](../terminal-ui-and-progress/output-management.md) for how this directory is managed). This file serves two purposes: it
records a human-readable history of documentation runs, and it embeds machine-
readable commit SHA markers that enable [incremental generation](./overview.md).

## Why it exists

Incremental generation relies on knowing which commit was last documented. The
changelog provides this by embedding a machine-readable SHA marker in each entry.
Without it, every Hem run would be a full run — re-documenting all files
regardless of whether the source changed. The changelog also gives human readers
a history of which documentation pages were updated and when.

## What `changelog.md` contains

The changelog file follows a strict format with newest entries first:

```markdown
# Changelog

## 2026-02-21T15:30:00.000Z
<!-- hem-sha: abc1234def5678 -->
- features/auth.md
- layers/database.md

## 2026-02-20T10:00:00.000Z
<!-- hem-sha: 9876543210abcdef -->
- Initial documentation generation
```

### Entry structure

Each entry contains:

| Component | Format | Purpose |
|---|---|---|
| Heading | `## <ISO 8601 timestamp>` | Human-readable run timestamp |
| SHA marker | `<!-- hem-sha: <hex SHA> -->` | Machine-readable commit SHA (HTML comment, invisible when rendered) |
| File list | `- <relative path>` lines | Docs created or updated during this run |

### Special entry types

| Entry type | Content | When produced |
|---|---|---|
| Initial run | `- Initial documentation generation` | First run (no prior SHA in changelog) |
| Normal run | Sorted list of changed doc paths | Incremental or full run with `prevSHA` |
| No-change run | `- No documentation changes` | Non-initial run where `detectChangedDocs()` returns empty |

### File location

The changelog is always written to `{destinationPath}/changelog.md`
(`src/changelog.ts:205`). The destination path is the `--destination` CLI flag
(default `./docs`).

## How to read and interpret `changelog.md`

The changelog is both human-readable (rendered as Markdown) and machine-readable
(parsed by `readLastSHA()`).

**For humans**: Open `changelog.md` in any Markdown viewer. Each entry shows
when Hem ran and which documentation pages were affected. Entries are ordered
newest-first, so the top entry is the most recent run.

**For machines**: The `readLastSHA()` function at `src/changelog.ts:39-53`
extracts the most recent SHA by searching for the first match of the regex
`/<!-- hem-sha: ([0-9a-f]+) -->/`. Since entries are prepended (newest first),
the first match is always the most recent.

### Inspecting the changelog for debugging

To check the current state of incremental generation:

```bash
# View the most recent entry
head -10 docs/changelog.md

# Extract the current SHA marker
grep -m1 'hem-sha:' docs/changelog.md

# Count total entries
grep -c '^## ' docs/changelog.md

# Verify the SHA exists in git history
SHA=$(grep -m1 -oP '(?<=hem-sha: )[0-9a-f]+' docs/changelog.md)
git cat-file -t "$SHA"  # Should print "commit"
```

## SHA marker survival across Markdown renderers

The SHA marker uses an HTML comment (`<!-- hem-sha: <hex> -->`), which raises
the question: could a Markdown renderer strip it?

**CommonMark specification**: The [CommonMark spec (section 6.6, "Raw
HTML")](https://spec.commonmark.org/0.31.2/#raw-html) defines HTML comments as
valid inline raw HTML. A conforming CommonMark renderer passes HTML comments
through to the output unchanged. The comment syntax `<!-- ... -->` is explicitly
recognized and preserved.

**In practice**: All major Markdown renderers preserve HTML comments:

| Renderer | Preserves HTML comments | Notes |
|---|---|---|
| GitHub Flavored Markdown | Yes | Comments are invisible in rendered view but present in source |
| CommonMark-compliant renderers | Yes | Required by the specification |
| Pandoc | Yes | Passes through raw HTML by default |
| Hugo (Goldmark) | Yes | Default CommonMark-based renderer |
| MkDocs (Python-Markdown) | Yes | Preserves comments in output |
| Docusaurus (MDX) | Depends on config | MDX mode may strip HTML comments; classic Markdown mode preserves them |

**Risk assessment**: The SHA marker is safe in all CommonMark-compliant
renderers. The only scenario where it could be stripped is if a renderer
explicitly filters HTML comments (e.g., a security-sanitizing renderer that
strips all HTML). Hem reads the raw Markdown file directly via
`fs.readFile()`, not the rendered HTML output, so even if a renderer strips
comments during display, the marker remains in the source file.

**Edge case**: If a user manually edits `changelog.md` using a WYSIWYG Markdown
editor that strips HTML comments on save (some editors do this), the SHA marker
would be lost. The next Hem run would treat it as an initial run. To prevent
this, avoid editing `changelog.md` with editors that modify HTML comments.

## Reading the previous SHA

`readLastSHA()` at `src/changelog.ts:39-53`:

1. Resolves the destination path to absolute form.
2. Attempts to read `{destination}/changelog.md` with `utf-8` encoding.
3. If the file does not exist or is unreadable, returns `null`.
4. Searches the content for the first `<!-- hem-sha: <hex> -->` match.
5. Returns the captured SHA string, or `null` if no marker is found.

The function is `async` because it uses `fs/promises.readFile()`.

### Recovering from a corrupted changelog

If `changelog.md` exists but is corrupted (truncated, invalid Markdown, or the
SHA marker was removed):

- `readLastSHA()` returns `null`, causing Hem to treat the run as initial.
- The pipeline documents all files (same as a first run).
- A new changelog entry is prepended with `isInitial: true`.
- The corrupted content is preserved below the new entry (the prepend logic
  inserts after the `# Changelog` heading).

To manually fix a corrupted changelog:

1. Delete `changelog.md` entirely -- Hem creates it fresh on the next run.
2. Or edit it to restore a valid `<!-- hem-sha: <SHA> -->` marker with a
   known-good commit SHA from `git log`.

## Computing changed source files

`computeChangedFiles()` at `src/changelog.ts:70-105` determines which source
files changed between the previous SHA and the current HEAD. See the
[Integration Reference](./integration-reference.md#git-cli) for Git CLI operational
guidance and troubleshooting.

1. Resolves `sourceRoot` to an absolute path.
2. Runs `git diff --name-only <prevSHA>..HEAD -- .` with `cwd` set to the
   source directory. The `-- .` suffix scopes the diff to files under the
   source directory.
3. Runs `git rev-parse --show-toplevel` to determine the repository root.
4. Computes the relative path from the repo root to the source directory.
5. Strips the source directory prefix from each diff output line so the
   returned paths are relative to `sourceRoot` (matching [`FileInfo.path`](../discovery-and-grouping/shared-types.md#fileinfo)).

### Path normalization

Both the `git diff` output and the `sourceRel` prefix are normalized by
replacing backslashes with forward slashes (`src/changelog.ts:92,99`). This
ensures correct path matching on Windows where git may return forward-slash
paths but Node.js `path.relative()` returns backslash paths.

### Why `execSync` instead of async

`computeChangedFiles()` uses synchronous `execSync` rather than `execPromise`
or `spawn`. This is a deliberate design choice:

- The function runs **once per pipeline invocation** during the pre-generation
  phase. There is no concurrent work to overlap with.
- `execSync` simplifies the control flow -- the caller in `src/index.ts:424`
  can use the result immediately without `await`.
- The git commands complete in milliseconds for typical repositories. The
  15-second and 5-second timeouts are safety nets, not expected durations.
- The synchronous call blocks the Node.js event loop, but since this happens
  before any OpenCode sessions are created, no other work is delayed.

## Getting the current HEAD SHA

`getCurrentSHA()` at `src/changelog.ts:116-122` runs
`git rev-parse HEAD` to get the full 40-character commit SHA. This is called
at the end of the pipeline (`src/index.ts:738`) to record which commit the
documentation was generated from.

## Detecting changed documentation files

`detectChangedDocs()` at `src/changelog.ts:136-166` uses
`git status --porcelain .` on the destination directory to find files that were
created or modified during the current Hem run. See the
[Integration Reference](./integration-reference.md#how-git-status---porcelain-works) for
details on the porcelain output format:

1. Runs `git status --porcelain .` with `cwd` set to the destination directory.
2. If git is not available or the destination is not in a git repository, the
   `catch` block returns an empty array. This makes changelog entries omit
   file lists gracefully.
3. Parses the porcelain output format (`XY <path>` or `XY <old> -> <new>` for
   renames) to extract file paths.
4. Filters to `.md` files only.
5. Excludes structural files: `index.md`, `architecture.md`, and `changelog.md`.

### Why structural files are excluded

The structural file exclusion set at `src/changelog.ts:151` removes three files
from the changed docs list:

| File | Why excluded |
|---|---|
| `index.md` | Regenerated procedurally every run (would always appear as changed) -- see [Output Management](../terminal-ui-and-progress/output-management.md#table-of-contents-generation) |
| `architecture.md` | Regenerated every run by the architecture agent |
| `changelog.md` | The changelog itself is always modified (circular reference) |

These files are not useful signals for incremental generation -- they change
every run regardless of source file modifications. Including them would make
every changelog entry identical and obscure the actual documentation changes.

### Destination outside the git repository

If the destination directory is outside any git repository,
`git status --porcelain .` throws an error (fatal: not a git repository). The
`catch` block at `src/changelog.ts:146-148` handles this by returning an empty
array. The changelog entry is still written, but with no file list (or
"No documentation changes" if it is a non-initial run).

This is acceptable because the changelog's primary purpose is SHA tracking for
incremental generation. The file list is a convenience for human readers and
is not consumed programmatically.

## Writing changelog entries

`writeChangelogEntry()` at `src/changelog.ts:198-253` creates or updates the
changelog file:

1. Builds the entry lines: timestamp heading, SHA marker, and file list (or
   "Initial documentation generation" for initial runs).
2. Reads existing `changelog.md` content (if it exists).
3. Prepends the new entry after the `# Changelog` heading:
    - If the file is empty or does not exist, creates a new file with the
      heading and entry.
    - If the file exists, splits at the first newline (after `# Changelog`),
      inserts the new entry, and appends the rest.
4. Ensures the destination directory exists with `mkdir({ recursive: true })`.
5. Writes the file with `utf-8` encoding.

### Concurrency risk

The `writeChangelogEntry()` function reads the existing file, modifies the
content in memory, and writes it back (`src/changelog.ts:229-253`) without
file locking. If two Hem processes run concurrently against the same destination
directory:

- Both processes read the same `changelog.md` content.
- Both prepend their entry after the heading.
- The second write overwrites the first, losing the first entry.

**Mitigation**: Concurrent Hem runs against the same destination are not
supported. The pipeline design assumes a single Hem process owns the destination
directory for the duration of a run. If concurrent runs are needed (e.g., in
CI), use separate destination directories.

### Best-effort semantics

The changelog write at `src/index.ts:785-806` is wrapped in a try-catch that
logs a warning on failure (in verbose mode) but does not fail the pipeline.
This is intentional -- a changelog write failure should not invalidate an
otherwise successful documentation run. The next run will simply treat it as
an initial run (since no SHA marker exists).

### Interrupted run recovery

The changelog entry is written as the **final step** of the pipeline
(`src/index.ts:785`), after all documentation generation and post-processing
have completed. If Hem is interrupted before this point (Ctrl+C, process kill,
crash, power loss), the following state is left behind:

| Interrupted during | State on disk | Recovery behavior |
|---|---|---|
| Pre-generation (diff-scoping) | No new docs written | Next run behaves identically (same `prevSHA` in changelog) |
| Documentation generation (sessions in progress) | Partial doc pages written by completed sessions; in-progress sessions may have partial output | Next run re-reads the **unchanged** `changelog.md`, computes the same diff, and re-documents the same changed files. Successfully written pages are overwritten. |
| Post-processing (org, xref, arch, index) | Most doc pages written; structural files may be missing or incomplete | Same as above -- the old `prevSHA` is reused, triggering a full re-generation of the same scope. |
| Changelog write itself | All docs written; `changelog.md` not updated | Same as above -- Hem sees the old `prevSHA` and re-documents the same changed files. The already-written pages are overwritten with identical content. |

**Key property**: Because `writeChangelogEntry()` is the last step, an
interrupted run is always safe to re-run. The old `prevSHA` remains in
`changelog.md`, so Hem recomputes the same diff and re-documents the same
files. No manual intervention is required.

**Partial output from interrupted sessions**: If Hem is killed during an
active OpenCode session, the session's [documentation agent](../exploration-and-documentation/documentation-agent.md) may have written
partial Markdown files to the destination directory. These partial files
persist on disk. On the next run, the same files are in scope (because the
changelog was not updated), and the documentation agent overwrites them with
complete content.

**When manual cleanup is needed**: The only scenario that requires manual
intervention is if an interrupted run left behind doc pages for a group that
no longer has changed source files on re-run (e.g., if a commit was amended
between the interrupted run and the re-run). In this case, the stale partial
pages remain. Use `--full` or manually delete them.

## Related documentation

- [Overview](./overview.md) -- Run mode decision logic and incremental
  generation pipeline
- [Diff Scoping](./diff-scoping.md) -- How changed paths are used to filter
  discovered files
- [Integration Reference](./integration-reference.md) -- Git CLI, Node.js fs,
  and child_process operational guidance
- [Output Management](../terminal-ui-and-progress/output-management.md) --
  Destination directory operations and path safety
- [Shared Type Definitions](../terminal-ui-and-progress/shared-types.md) --
  `FileInfo`, `FileGroup`, `CLIOptions.full`, and other types used by the
  incremental generation pipeline
- [Documentation Agent](../exploration-and-documentation/documentation-agent.md) --
  The writing agent whose output is recorded in the changelog
- [Exploration & Documentation Pipeline](../exploration-and-documentation/overview.md) --
  The documentation generation phases that produce the files recorded in the changelog
- [File Discovery](../discovery-and-grouping/file-discovery.md) --
  How `discoverFiles()` produces the `FileInfo[]` array that feeds into diff-scoping
- [Discovery Shared Types](../discovery-and-grouping/shared-types.md) --
  `FileInfo` interface consumed by `scopeToChangedFiles()`
- [Organization Agent](../inter-agent-communication/organization-agent.md) --
  Post-processing agent that may restructure documentation files before the changelog entry is written
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) --
  Debugging post-processing issues that may affect changelog accuracy
- [CLI Entry Point](../cli-and-pipeline/overview.md) -- The `--full` flag that
  forces full re-generation, and the pipeline step at `src/index.ts:785` that
  writes the changelog entry
- [CLI Pipeline Troubleshooting](../cli-and-pipeline/troubleshooting.md) --
  Exit codes and error handling for interrupted runs
- [Authentication Troubleshooting](../authentication/troubleshooting.md) --
  `AuthExpiredError` that may interrupt the pipeline before changelog is written
