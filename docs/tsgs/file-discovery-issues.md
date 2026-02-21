# TSG: File Discovery Issues

This troubleshooting guide covers problems with the file discovery stage
(`src/discovery.ts`), including invalid glob patterns, symlink-related
issues, destination directory overlap, and missing or unexpected files.

## Symptoms

- No files discovered (empty `FileInfo[]`).
- Unexpected files appearing in results (e.g., files from outside the
  source directory).
- Documentation destination files being re-discovered in subsequent runs.
- Pipeline crash during the discovery phase.

## Common issues

### 1. Invalid glob pattern

**Symptom**: Pipeline crashes with a pattern syntax error during the
discovery phase.

**Cause**: The `--files` pattern contains invalid glob syntax. fast-glob
throws on syntactically invalid patterns such as unmatched brackets (`[abc`)
or malformed brace expansions.

**Diagnosis**:

1. Check the exact pattern being used. The default is `**/*` (defined in
   `src/types.ts:219`).
2. Verify the pattern with fast-glob's syntax rules:
    - Always use forward slashes, even on Windows.
    - Escape special characters (`*`, `?`, `[`, `]`, `{`, `}`) with
      backslash if they should match literally.
    - Ensure brackets and braces are properly closed.

**Resolution**: Fix the pattern syntax. Common corrections:

    # Incorrect — unmatched bracket
    hem --files "[src/*.ts"

    # Correct
    hem --files "src/*.ts"

    # Incorrect — literal brackets need escaping
    hem --files "files/\[special\].ts"

### 2. No files discovered

**Symptom**: `discoverFiles()` returns an empty array. The pipeline has
nothing to group or document.

**Cause**: The glob pattern does not match any files relative to the source
directory.

**Diagnosis**:

1. Verify the source directory exists and contains files:

        ls -la <source-directory>

2. Test the glob pattern independently:

        npx fast-glob "<pattern>" --cwd <source-directory> --dot

3. Check if the pattern is too restrictive. The default `**/*` with
   `dot: true` matches all files including dotfiles.

4. Check if all files are in the ignored destination directory. If
   `--destination` points to the same directory as `--source`, the ignore
   pattern becomes `**/*`, excluding all files.

**Resolution**: Use a broader pattern or verify that source and destination
directories are not the same.

### 3. Destination directory files re-appearing

**Symptom**: Previously generated documentation files appear in the
discovered file set on subsequent runs.

**Cause**: The destination exclusion logic at `src/discovery.ts:159-169`
should prevent this. If it fails, possible causes:

- **Symlinks**: A symlink inside the source tree points into the destination
  directory in a way that `isPathWithin()` cannot detect (the path resolves
  differently).
- **Race condition**: Files were created in the destination directory between
  the fast-glob call and the post-hoc filter.
- **Path normalization**: On case-insensitive filesystems (macOS),
  `isPathWithin()` may fail if the paths have different casing.

**Diagnosis**:

1. Run with `--verbose` and check if the ignore pattern is being set:
   `[discovery] ignore patterns: [...]`.
2. Verify that `isPathWithin(destination, source)` returns `true`:

        node -e "console.log(require('path').resolve('<dest>').startsWith(require('path').resolve('<source>')))"

**Resolution**: The defence-in-depth post-hoc filter at
`src/discovery.ts:189` should catch most edge cases. If files still slip
through, ensure the destination path uses the same casing as the filesystem.

### 4. Symlinked files from outside the source tree

**Symptom**: Files from other directories appear in the discovery results.

**Cause**: fast-glob follows symbolic links by default
(`followSymbolicLinks: true`). A symlink inside the source directory pointing
to a file outside the source tree will include that file in results.

**Diagnosis**:

1. Check for symlinks in the source directory:

        find <source-directory> -type l

2. Resolve the symlink targets:

        find <source-directory> -type l -exec readlink -f {} \;

**Resolution**: This is generally harmless — the symlinked files will be
grouped and documented like any other file. If you want to exclude them, use
a negative glob pattern:

    hem --files "**/* !symlinked-dir/**"

### 5. Binary files not detected correctly

**Symptom**: A binary file is classified as text, or a text file is
classified as binary.

**Cause**:

- **False negative** (binary classified as text): The file's extension is
  not in the `BINARY_EXTENSIONS` set (`src/discovery.ts:48-76`) and the first
  512 bytes do not contain null bytes. This can happen with binary formats
  that start with ASCII headers (e.g., some database files).

- **False positive** (text classified as binary): The file contains null
  bytes within the first 512 bytes. This can happen with UTF-16 encoded text
  files (which contain null bytes between ASCII characters) or text files
  with embedded null bytes.

**Impact**: Binary files classified as text will be sent to the grouping
stage but will likely cause errors in downstream documentation agents.
Text files classified as binary are excluded from grouping and never
documented.

**Resolution**: This is a known limitation of heuristic binary detection.
The `BINARY_EXTENSIONS` set covers the most common cases. SVG files are
intentionally classified as binary despite being XML text, because they are
typically asset files rather than source code.

### 6. Files that fail `stat()` are silently skipped

**Symptom**: Some files that should appear in results are missing.

**Cause**: At `src/discovery.ts:197-203`, files that fail the `stat()` call
are silently skipped. Common causes:

- **Broken symlinks**: The symlink target does not exist.
- **Permission errors**: The file exists but is not readable by the
  current user.
- **Race condition**: The file was deleted between the glob scan and the
  stat call.

**Diagnosis**: Check file permissions and symlink targets:

    ls -la <missing-file>
    stat <missing-file>

**Resolution**: Fix file permissions or remove broken symlinks. Hem
intentionally skips unreadable files rather than crashing.

## Related pages

- [File Discovery](../file-discovery.md)
- [fast-glob Integration](../integrations/fast-glob.md)
- [File Discovery & Grouping Overview](../file-discovery-and-grouping.md)
