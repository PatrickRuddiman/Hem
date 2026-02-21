# File Discovery

The discovery module (`src/discovery.ts`) is the entry point of Hem's
documentation pipeline. It scans a source directory for files matching a glob
pattern, classifies each as text or binary, and returns a `FileInfo[]` array
consumed by the grouping stage.

## What glob patterns does Hem accept?

The `discoverFiles()` function at `src/discovery.ts:151` accepts any glob
pattern supported by [fast-glob](./integrations/fast-glob.md). The pattern is
passed directly to `fg()` with the source directory as `cwd`.

**Default pattern**: `**/*` (defined in `src/types.ts:219` as the default for
`CLIOptions.files`). This matches all files at any depth, excluding dotfiles
unless `dot: true` is set — which Hem does enable (`src/discovery.ts:177`).

**Supported syntax** (via fast-glob's micromatch engine):

| Pattern | Meaning |
|---------|---------|
| `**/*` | All files at any depth |
| `**/*.ts` | All TypeScript files |
| `src/**/*.{ts,tsx}` | TypeScript files under `src/` |
| `*.js` | JavaScript files in root only |
| `!**/test/**` | Exclude test directories (negative pattern) |
| `file-[0-9].js` | Character ranges |
| `**/*.{css,scss}` | Brace expansion |

**Override via CLI**: Pass `--files <pattern>` to change the glob. For example:

    hem --files "src/**/*.ts"

See [fast-glob Integration](./integrations/fast-glob.md) for full pattern
syntax details and edge cases.

## How binary detection works

Hem uses a two-tier strategy to classify files as binary or text. This matters
because binary files are excluded from grouping (`src/grouping.ts:265`) and
never sent to the documentation agents.

### Tier 1: Extension lookup

The `BINARY_EXTENSIONS` set at `src/discovery.ts:48-76` contains 28 known
binary extensions:

| Category | Extensions |
|----------|-----------|
| Images | `.png`, `.jpg`, `.jpeg`, `.gif`, `.bmp`, `.ico`, `.svg` |
| Fonts | `.woff`, `.woff2`, `.ttf`, `.eot` |
| Audio/Video | `.mp3`, `.mp4`, `.avi`, `.mov` |
| Archives | `.zip`, `.tar`, `.gz` |
| Documents | `.pdf` |
| Executables | `.exe`, `.dll`, `.so`, `.dylib` |
| Compiled | `.o`, `.class`, `.pyc`, `.wasm` |

If a file's extension (case-insensitive) is in this set, it is immediately
classified as binary without reading its contents.

### Tier 2: Null-byte heuristic

For files with no extension or an unrecognized extension, the
`detectBinaryByContent()` function at `src/discovery.ts:86-105` reads the
first 512 bytes and scans for null bytes (`0x00`). If any null byte is found,
the file is classified as binary.

This heuristic catches compiled binaries, serialized data, and other non-text
formats that are not in the extension list.

**What happens to binary files**: Binary files are included in the returned
`FileInfo[]` array with `isBinary: true`. This allows callers to count them
for progress reporting. However, `groupFiles()` at `src/grouping.ts:265`
filters them out immediately — binary files never appear in any `FileGroup`.

### Edge cases

- **Files that cannot be read** (permission errors): `detectBinaryByContent()`
  catches exceptions and returns `false` (non-binary), so the file still
  appears in results. Read errors surface later when agents try to process the
  file.
- **Files that cannot be stat'd** (broken symlinks): Silently skipped at
  `src/discovery.ts:200-203`.
- **SVG files**: Classified as binary by extension even though SVG is XML text.
  This is intentional — SVG files are typically assets, not source code.

## Destination directory exclusion (FR-015)

When the documentation destination directory is inside the source directory
(the common case, e.g., `./src` as source and `./src/docs` as destination),
Hem must ensure generated documentation files are not re-discovered in
subsequent runs.

The implementation uses **defence-in-depth** at `src/discovery.ts:159-191`:

### Layer 1: fast-glob ignore pattern

At `src/discovery.ts:164-169`, when `isPathWithin(destination, source)` is
true, the relative path from source to destination is added as an ignore
pattern:

- If destination equals source: ignore `**/*` (all files — edge case guard).
- Otherwise: ignore `<relDest>/**` (e.g., `docs/**`).

This prevents fast-glob from traversing the destination directory at all,
improving performance for large trees.

### Layer 2: Post-hoc path filter

At `src/discovery.ts:189-191`, every matched file is checked again with
`isPathWithin(absolutePath, absoluteDestination)`. Files inside the
destination are silently skipped.

This catches edge cases the ignore pattern might miss:

- **Symlinks** pointing into the destination directory.
- **Race conditions** where files are created after glob starts.
- **Destination outside source** that somehow appears in results.

### The `isPathWithin()` helper

The utility at `src/discovery.ts:26-39` resolves both paths to absolute form
and uses a trailing-separator prefix check. The trailing separator prevents
false positives like `/foo/bar` matching `/foo/barbaz`.

## Output format

`discoverFiles()` returns `FileInfo[]` sorted by relative path for
deterministic ordering. See [Shared Types](./shared-types.md) for the
`FileInfo` interface definition.

## Related pages

- [File Discovery & Grouping Overview](./file-discovery-and-grouping.md)
- [fast-glob Integration](./integrations/fast-glob.md)
- [Shared Types: FileInfo & FileGroup](./shared-types.md)
- [Troubleshooting: File Discovery Issues](./tsgs/file-discovery-issues.md)
