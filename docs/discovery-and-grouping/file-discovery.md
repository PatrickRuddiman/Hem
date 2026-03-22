# File Discovery

## What it does

The file discovery module (`src/discovery.ts`) scans a source directory to
produce a complete inventory of source files as [`FileInfo[]`](./shared-types.md#fileinfo) objects. It handles:

- Glob-based file matching via [fast-glob](./integration-reference.md#fast-glob)
- Binary file detection via extension lookup and content heuristics
- Destination directory exclusion to prevent recursive documentation (FR-015)
- Project name detection from manifest files

## Why it exists

Before Hem can group and document source files, it needs to know what files
exist. The discovery module provides a single entry point (`discoverFiles()`)
that produces a deterministic, sorted `FileInfo[]` array that downstream modules
can rely on. See the [pipeline overview](./overview.md) for how discovery fits into the full pipeline.

## How it works

### File scanning

The `discoverFiles()` function at `src/discovery.ts:130` accepts three arguments:

| Parameter | Description |
|-----------|-------------|
| `sourcePath` | Root directory to scan |
| `globPattern` | Glob pattern relative to the source directory |
| `destinationPath` | Documentation output directory (excluded from results) |

The function:

1. Resolves both paths to absolute form.
2. Computes ignore patterns for destination exclusion.
3. Invokes fast-glob with `{ cwd, onlyFiles: true, dot: true, absolute: true }`.
4. Iterates over matches, stats each file, classifies it as binary or text.
5. Returns a [`FileInfo[]`](./shared-types.md#fileinfo) sorted by relative path.

### Glob pattern support

Hem uses [fast-glob](https://github.com/mrmlnc/fast-glob), which implements
glob matching via [micromatch](https://github.com/micromatch/micromatch). The
following pattern syntax is supported:

| Pattern | Meaning |
|---------|---------|
| `*` | Matches everything except slashes and hidden files |
| `**` | Matches zero or more directories (globstar) |
| `?` | Matches any single character except slashes |
| `[seq]` | Matches any character in the sequence |
| `{a,b}` | Brace expansion |
| `!(pattern)` | Extended glob negation |

**Default pattern**: The CLI default is `**/*`, which matches all files at any
nesting depth. With `dot: true` enabled, this also includes dotfiles (e.g.,
`.eslintrc.json`, `.gitignore`).

**Reasonable defaults for different project types**:

| Project Type | Recommended Pattern | Notes |
|-------------|--------------------|----|
| TypeScript/JavaScript | `**/*` (default) | Covers `.ts`, `.tsx`, `.js`, config files |
| Rust | `**/*.rs` | Focus on Rust source files |
| Python | `**/*.py` | Focus on Python source files |
| Mixed/Monorepo | `**/*` (default) | Let binary detection filter out non-text files |

### Binary file detection

Binary detection uses a two-tier strategy defined at `src/discovery.ts:95-110`:

1. **Extension-based classification** (`src/discovery.ts:27-55`): A hardcoded
   set of 28 known binary extensions (images, fonts, audio/video, archives,
   executables, compiled artifacts). Files matching these extensions are
   immediately classified as binary without reading their contents.

2. **Content-based heuristic** (`src/discovery.ts:65-84`): For files with no
   extension or an unrecognized extension, the first 512 bytes are read and
   scanned for null bytes (`0x00`). The presence of any null byte triggers
   binary classification.

#### How the null-byte heuristic works

The `detectBinaryByContent()` function at `src/discovery.ts:65` opens the file,
reads the first 512 bytes into a buffer, and scans for any `0x00` byte. This is
a simple but effective heuristic that mirrors the approach used by Git's own
binary detection. Key behaviors:

- **Files that cannot be opened**: If the file cannot be read (permission
  denied, locked, etc.), it is treated as **non-binary** (`src/discovery.ts:77-79`).
  This is a safe default -- the file will appear in results and can trigger
  a read error later during grouping.
- **Empty files**: Files with 0 bytes read contain no null bytes, so they are
  classified as non-binary (text).
- **Files shorter than 512 bytes**: Only the bytes actually read are scanned.

#### UTF-16 false positives

The null-byte heuristic **will misclassify UTF-16 encoded files as binary**.
UTF-16 text uses two bytes per character, and ASCII characters in UTF-16 produce
alternating content bytes and `0x00` bytes. For example, the ASCII string
"hello" in UTF-16LE is `68 00 65 00 6C 00 6C 00 6F 00`.

This is a known limitation shared with Git's binary detection heuristic. In
practice, this rarely causes problems because:

- Most modern source code is UTF-8 encoded.
- UTF-16 files in source trees are uncommon and typically limited to Windows
  resource files or generated data, which are not useful documentation targets.
- Binary files are still included in the [`FileInfo[]`](./shared-types.md#fileinfo) results with `isBinary: true`,
   so they are visible in file counts and warnings -- they are simply excluded
   from documentation [grouping](./heuristic-grouping.md).

#### Comparison with Git's binary detection

Git uses a similar but more nuanced approach to binary detection:

| Aspect | Hem | Git |
|--------|-----|-----|
| Sample size | First 512 bytes | First 8000 bytes |
| Null-byte check | Any `0x00` = binary | Any `0x00` = binary |
| BOM detection | Not checked | Checks for UTF-8 BOM |
| Extension list | 28 hardcoded extensions | No extension-based check |
| Performance | Extension check avoids I/O for known types | Always reads file content |

The main practical difference is the smaller sample size (512 vs 8000 bytes).
For typical source files, this makes no difference. For unusual binary formats
that lack null bytes in the first 512 bytes, the content heuristic may produce
false negatives (classifying a binary file as text). However, such files would
then be read by the grouping agent and produce garbled content in the LLM
prompt -- a noisy but non-breaking failure.

#### Why the binary extension list is hardcoded

The `BINARY_EXTENSIONS` set at `src/discovery.ts:27-55` is hardcoded rather than
configurable for the following reasons:

- **Stability**: The list covers well-established binary formats that are
  universally agreed upon (PNG, JPG, PDF, etc.). These do not vary between
  projects.
- **Performance**: A `Set.has()` lookup is O(1), avoiding the overhead of loading
  and parsing a configuration file.
- **Safety**: User-configurable lists could accidentally mark source files as
  binary, silently dropping them from documentation.

**Handling custom binary formats**: If your project contains binary files with
extensions not in the hardcoded list, the content-based heuristic (null-byte scan)
will still catch them. Files that contain null bytes within their first 512 bytes
will be correctly classified as binary. For text files with unusual extensions
that happen to lack null bytes, no action is needed -- they will be classified as
text and included in grouping.

If you encounter a systematic issue with a file type being misclassified, the
recommended approach is to open a pull request adding the extension to the
`BINARY_EXTENSIONS` set.

### Destination directory exclusion (FR-015)

When the documentation destination directory overlaps with or is inside the
source directory, Hem must avoid documenting its own output. This is handled
at two levels (`src/discovery.ts:143-170`):

1. **fast-glob ignore pattern**: If the destination is within the source tree,
   a relative ignore pattern (e.g., `docs/**`) is added to fast-glob's `ignore`
   option. This prevents fast-glob from even reading those directories, which
   is more performant than post-hoc filtering for large trees.

2. **Defence-in-depth post-hoc check**: Each matched file is also checked with
   `isPathWithin()` against the destination directory. This catches edge cases
   where fast-glob's ignore might miss files (e.g., due to symlinks or race
   conditions).

#### Symlink behavior for destination exclusion

The `isPathWithin()` helper from `src/helpers/paths.ts` uses `path.resolve()`,
which does **not** resolve symlinks (it only resolves `.` and `..` segments).
See [Path Validation](../helpers/path-validation.md) for details on the
containment check implementation and its limitations.
This means:

- If the destination is a symlink pointing into the source tree, the
  fast-glob ignore pattern is computed based on the **symlink's own path**, not
  the symlink target. This could fail to exclude files reached via the symlink
  target's real path.
- The defence-in-depth check (`isPathWithin`) applies the same logic, so it
  has the same limitation.
- **Mitigation**: fast-glob's `followSymbolicLinks` option defaults to `true`,
  so fast-glob itself follows symlinks when traversing. The `absolute: true`
  option returns the resolved absolute path of each match. This means that if
  fast-glob follows a symlink into the destination directory, the post-hoc
  `isPathWithin` check should catch it as long as the symlink target resolves
  to a path under the destination.
- **Recommendation**: Avoid placing the destination directory as a symlink
  pointing into the source tree. Use a direct path instead.

### Symlink handling and cycle prevention

The `discoverFiles()` function at `src/discovery.ts:153` calls fast-glob
**without** an explicit `followSymbolicLinks` configuration. fast-glob defaults
to `followSymbolicLinks: true`, which means symlinked directories are traversed
when expanding `**` patterns.

#### How fast-glob prevents infinite symlink loops

When symlinks form cycles (e.g., `a/` -> `b/` -> `a/`), fast-glob prevents
infinite traversal by tracking visited directories by their real path (via
`fs.stat`). A directory whose real path has already been visited is not
re-entered. This is an internal safety mechanism in fast-glob's underlying
`@nodelib/fs.walk` library.

Key behaviors:

- **Broken symlinks**: When `throwErrorOnBrokenSymbolicLink` is `false` (the
  default), broken symlinks are silently skipped. Hem does not set this option,
  so the default applies.
- **Stat failures**: Hem's own code at `src/discovery.ts:176-182` handles
  `stat()` failures gracefully: if `stat()` fails on a matched file (e.g., a
  broken symlink that slipped past fast-glob's filter), the file is simply
  skipped.
- **Symlinks outside source**: Symlinks pointing outside the source directory
  are followed. The resulting paths appear in results as absolute paths
  (because `absolute: true` is set). These files pass through the pipeline
  normally as long as they are readable.

#### What is NOT protected against

The `isPathWithin()` defence-in-depth check at `src/discovery.ts:168` protects
against destination-overlap but does **not** protect against general symlink
misuse. Specifically:

- A symlink from inside the source tree pointing to a large external directory
  (e.g., `/usr/lib`) would cause fast-glob to traverse that entire directory.
  This could cause very large result sets and slow performance.
- There is no explicit protection against this. The assumption is that users
  control their source directory and would not create such symlinks
  intentionally.

### How fast-glob handles permission-denied directories

fast-glob's `suppressErrors` option defaults to `false`, but fast-glob
internally suppresses `ENOENT` errors by default. For `EACCES`
(permission-denied) errors on directories:

- fast-glob **throws** by default for errors other than `ENOENT`. However, in
  practice, most Node.js `readdir` implementations on Linux skip entries that
  cannot be accessed rather than throwing.
- Hem's `discoverFiles()` does **not** wrap the `fg()` call in a try-catch
  at `src/discovery.ts:153-159`, so a permission-denied error on a top-level
  directory would propagate to the caller.
- For individual file stat failures, Hem handles them gracefully at
  `src/discovery.ts:176-182` by skipping the file.
- **Recommendation**: If your source directory contains subdirectories with
  restricted permissions, set the `suppressErrors` option in fast-glob's
  configuration, or use a more restrictive glob pattern that avoids those
  directories.

## Project name detection

The `detectProjectName()` function at `src/discovery.ts:340` infers the project
name by walking up from the source directory and inspecting manifest files.

### Detection priority

The function checks manifest files in this order (first match wins):

1. **`package.json`** -- `name` field (scoped names like `@scope/foo` are
   stripped to `foo`). Parser: `JSON.parse()` at `src/discovery.ts:246-260`.
2. **`Cargo.toml`** -- `[package] name` field. Parser: regex
   `\[package\][^[]*?name\s*=\s*"([^"]+)"` at `src/discovery.ts:267-273`.
   Uses a simple regex to avoid a TOML parser dependency.
3. **`pyproject.toml`** -- `[project] name` or `[tool.poetry] name`. Parser:
   regex at `src/discovery.ts:280-289`. Checks `[project]` first, then falls
   back to `[tool.poetry]`.
4. **`go.mod`** -- last segment of the module path. Parser: regex
   `^module\s+(\S+)` at `src/discovery.ts:296-304`. Splits on `/` and takes
   the last segment.

### Walk strategy

```mermaid
flowchart TD
    A["Start at parent of sourcePath"] --> B{"depth < 5?"}
    B -->|No| F["Fallback chain"]
    B -->|Yes| C["Try: package.json → Cargo.toml → pyproject.toml → go.mod"]
    C -->|Name found| D["Return name"]
    C -->|No manifest| E{".git directory?"}
    E -->|Yes| G{"Repo dir name<br/>is generic?"}
    G -->|No| H["Return repo dir name"]
    G -->|Yes| F
    E -->|No| I["Move up one directory"]
    I --> B
    F --> J{"Parent dir name<br/>is generic?"}
    J -->|No| K["Return parent dir name"]
    J -->|Yes| L["Return source dir basename"]
```

1. Start at the **parent** of the source path (since the source path itself is
   typically `src/` or similar).
2. Walk up to `MAX_WALK_DEPTH` (5) ancestor directories.
3. At each level, try all four manifest detectors in order.
4. Stop early if a `.git` directory is found (indicates the repository root).
5. If a `.git` directory is found but no manifest, use the repo root directory
   name (unless it is generic).

### Monorepo handling

In monorepos with multiple `package.json` files at different levels, the
detection strategy finds the **nearest ancestor's** manifest first:

- If the source path is `packages/frontend/src`, the walk starts at
  `packages/frontend/`. If that directory has a `package.json` with a `name`
  field, that name is used.
- The root-level `package.json` (which often has the monorepo name) is only
  reached if no manifest is found at inner levels.

To override auto-detection in monorepos or other complex setups, use the
`--name` CLI flag:

```bash
hem generate --source packages/frontend/src --name my-frontend-app
```

### Fallback chain

If no manifest is found within the walk depth:

1. Use the repository root directory name (if a `.git` directory was found
   and the name is not generic like `src` or `lib`).
2. Use the parent directory name of the source path (if not generic).
3. Use the source directory basename itself.

The `GENERIC_DIR_NAMES` set at `src/discovery.ts:213-225` contains names like
`src`, `lib`, `app`, `source`, `packages`, etc. that are skipped as project
name candidates because they are too generic.

### Files modified during scan

The discovery process captures a point-in-time snapshot using `stat()` at
`src/discovery.ts:177`. If a file is modified between the `stat()` call and a
later `readFile()` in the grouping agent, the size recorded in `FileInfo.size`
may no longer match the actual content. This is generally harmless:

- The `size` field is used for display and cache hashing, not for correctness.
- The grouping cache hash uses `path:size` pairs, so a stale size could cause
  either an unexpected cache hit or miss -- neither is a critical failure.
- The `readFile()` call reads whatever content exists at that moment, which
  is the most current version available.

## Related documentation

- [Pipeline overview](./overview.md) -- How discovery feeds into the grouping and documentation pipeline
- [Heuristic grouping](./heuristic-grouping.md) -- Deterministic grouping of discovered files by feature/layer
- [LLM grouping agent](./llm-grouping-agent.md) -- Semantic grouping using LLM analysis of discovered files
- [Integration reference](./integration-reference.md) -- Detailed fast-glob and Node.js fs operational guidance
- [Shared types](./shared-types.md) -- `FileInfo` interface produced by this module
- [Exploration & Documentation](../exploration-and-documentation/overview.md) -- Downstream pipeline that consumes `FileInfo[]` and `FileGroup[]`
- [Terminal UI & Progress](../terminal-ui-and-progress/overview.md) -- Dashboard that displays discovery statistics
- [Output Management](../terminal-ui-and-progress/output-management.md) -- Uses `isPathWithin()` from this module for path validation
- [Path Validation](../helpers/path-validation.md) -- `isPathWithin()` and `resolveOutputPath()` implementations used for path containment checks
- [Incremental Generation](../incremental-generation/overview.md) -- How `scopeToChangedFiles()` narrows the `FileInfo[]` array after discovery
- [Changelog Management](../incremental-generation/changelog-management.md) -- Uses `FileInfo.path` format for tracking changed source files
- [CLI Entry Point](../cli-and-pipeline/overview.md) -- CLI flags (`--source`, `--files`, `--destination`) that configure discovery parameters
