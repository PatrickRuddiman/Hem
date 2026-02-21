# TSG: Filesystem and Path Safety Issues

This guide covers diagnosing and resolving filesystem errors and path safety
issues in the output module and related components.

## Path traversal protection

### How `resolveOutputPath()` works

The `resolveOutputPath()` function at `src/output.ts:71-86` validates that
output file paths remain within the destination directory. It uses a two-part
check:

1. Computes `path.relative(destination, resolved)` and rejects if the result
   starts with `..`
2. Verifies that `resolve(destination, relative)` equals the original resolved
   path (round-trip identity check)

### Edge cases that could bypass the check

**Symlinks in the destination directory**: If a symlink inside the destination
points to a location outside it, writing through that symlink would write outside
the destination. The `resolveOutputPath()` check is lexical — it validates the
path string, not the filesystem target. `path.normalize()` resolves `.` and `..`
segments but does not follow symlinks.

**Mitigation**: Ensure the destination directory does not contain symlinks to
external locations. The `ensureDestinationDir()` function creates the directory
fresh, so symlinks would only appear if agents or external tools create them.

**Case-insensitive filesystems**: On macOS (HFS+) or Windows (NTFS), two paths
with different casing may refer to the same file. The path check is
case-sensitive, so `../DOCS/file.md` and `../docs/file.md` are treated
differently even if the filesystem considers them identical.

**Unicode normalization**: Filenames with composed vs. decomposed Unicode (e.g.,
`café` with precomposed `é` vs. `cafe` + combining accent) may resolve to the
same filesystem entry but different path strings.

### When you see "Output path escapes the destination directory"

This error means a relative path passed to `resolveOutputPath()` would resolve
outside the destination. Typical causes:

1. An agent attempted to write to a path containing `..` segments
2. A filename contains characters that resolve unexpectedly after normalization

**Diagnosis**: Check the error message for the offending path and verify it
does not contain `..` or absolute path components.

## Destination directory errors

### `EACCES` — Permission denied

**When creating the destination directory:**

```
Error: EACCES: permission denied, mkdir '/path/to/docs'
```

The current user lacks write permission on the parent directory.

**Resolution:**

1. Check permissions on the parent directory: `ls -la /path/to/`
2. Ensure the user has write permission: `chmod u+w /path/to/`
3. Or choose a destination directory where you have write access

**When writing files:**

```
Error: EACCES: permission denied, open '/path/to/docs/index.md'
```

The destination directory exists but the user lacks write permission on it.

**Resolution:**

1. Check directory permissions: `ls -la /path/to/docs/`
2. Fix permissions: `chmod u+w /path/to/docs/`
3. Check if files are read-only: `ls -la /path/to/docs/index.md`

### `ENOENT` — No such file or directory

**When writing to a subdirectory:**

```
Error: ENOENT: no such file or directory, open '/path/to/docs/features/auth.md'
```

The intermediate directory `features/` does not exist. Agents are expected to
create directories as needed via the edit tool, which typically handles this.
If using `writeFile` directly, the parent directory must exist.

**Resolution:**

1. Ensure `ensureDestinationDir()` ran successfully
2. For subdirectories, agents create them via the edit tool (which creates
   parent directories automatically)
3. If writing programmatically, call `mkdir(dirname(path), { recursive: true })`
   first

### `ENOTEMPTY` during cleanup

During `removeEmptyDirs()`, you may see (in debug logs):

```
ENOTEMPTY: directory not empty
```

This is **expected and handled** — the function uses `rmdir()` which throws
`ENOTEMPTY` for non-empty directories. The error is silently caught. No action
is needed.

## Source/destination overlap

### Detection

When the destination directory is inside the source directory (e.g., `./docs`
inside `./`), `validateDestinationPath()` at `src/output.ts:97-110` logs:

```
Note: Destination "/path/to/project/docs" is inside source "/path/to/project".
Destination files will be excluded from scanning.
```

### How exclusion works

The actual exclusion happens in the discovery module (`src/discovery.ts:189`),
not in the output module. During file discovery, any file whose absolute path
falls within the destination directory is skipped. This prevents generated
documentation from being treated as source code.

### What this means in practice

- Source file scanning ignores everything under the destination directory
- The TOC scanner (`scanDocFiles`) only scans the destination directory
- These are separate scanning operations that never overlap
- You can safely place the destination inside the source without interference

## Scanning issues

### Empty scan results

If `scanDocFiles()` returns an empty array:

1. **Destination directory does not exist**: `scanDocFiles` catches errors and
   returns `[]` — check that `ensureDestinationDir()` ran successfully
2. **No `.md` files generated**: Agents may have failed silently — check verbose
   logs for agent warnings
3. **Wrong destination path**: Verify the `--output` flag points to the correct
   directory
4. **All files are dot-files**: The `dot: false` option excludes files starting
   with `.` (e.g., `.hidden-doc.md`)

### Unexpected files in scan results

If the TOC includes unexpected files:

1. **Leftover files from previous runs**: The pipeline does not clean the
   destination directory before starting — old files persist
2. **Symlinks to external files**: fast-glob follows symlinks by default
3. **Manually created files**: Any `.md` file in the destination will be
   included

### Conflicting writes to the same file

When multiple agents could write to the same file path, the pipeline's
sequential ordering prevents true conflicts:

1. **Organization agent** (step 10f) may rename files
2. **Cross-reference agent** (step 10g) modifies existing files
3. **Architecture agent** (step 10h) writes `architecture.md`
4. **Index agent** (step 10i) writes `index.md`

Each agent runs after the previous completes. The pipeline re-scans disk between
stages, so each agent sees the latest state. The only file written by multiple
stages is `index.md` — the IndexAgent writes it, then the pipeline reads it
back and overwrites it with the TOC-merged version.

If a previous pipeline run left files in the destination, the current run's
agents may overwrite them. This is expected behavior.

## Related documentation

- [Output Module](../output-and-navigation/output-module.md)
- [Agent Failures and Fallback Handling](./agent-failures-and-fallbacks.md)
- [Output & Navigation Overview](../output-and-navigation/overview.md)
