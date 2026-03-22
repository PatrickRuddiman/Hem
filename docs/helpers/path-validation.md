# Path Validation and Resolution

The `src/helpers/paths.ts` module provides three functions for safely working
with filesystem paths in Hem's documentation output pipeline. Its primary
purpose is to prevent path traversal attacks -- ensuring that documentation
files can only be written inside the designated destination directory.

The module depends solely on Node.js `node:path` (`resolve`, `normalize`,
`relative`) and has no external dependencies.

## Functions

### `isPathWithin(child, parent)`

Checks whether `child` is within (or equal to) `parent` after resolving both
to absolute paths.

**Source**: `src/helpers/paths.ts:22`

**How it works**:

1. Resolve both `child` and `parent` to absolute paths using `path.resolve()`
2. If they are equal, return `true`
3. Append a trailing `/` to the parent (if not already present)
4. Check whether the resolved child starts with the parent prefix

The trailing-separator prefix check is critical for correctness: without it,
`/foo/barbaz` would incorrectly match `/foo/bar` because the string
`"/foo/barbaz"` starts with `"/foo/bar"`. By checking against `"/foo/bar/"`,
this false positive is prevented.

**Consumer**: `src/discovery.ts:18` -- used during [file discovery](../discovery-and-grouping/file-discovery.md) to ensure
scanned files are within the source directory and to detect when the
destination directory overlaps with the source.

**Examples**:

| `child` | `parent` | Result |
|---|---|---|
| `/foo/bar/baz` | `/foo/bar` | `true` |
| `/foo/bar` | `/foo/bar` | `true` (equal) |
| `/foo/barbaz` | `/foo/bar` | `false` (sibling prefix) |
| `/other/path` | `/foo/bar` | `false` |
| `src/foo` | `src` | `true` (resolved relative to cwd) |

### `resolveOutputPath(destinationPath, relativePath)`

Resolves a relative file path within the destination directory. Rejects any
path that would escape the destination, providing a security boundary against
path traversal.

**Source**: `src/helpers/paths.ts:48`

**How it works**:

1. Resolve `destinationPath` to an absolute path
2. Normalize `relativePath` (resolves `.` and `..` segments) and join it with
    the destination
3. Compute the relative path from the destination to the resolved path
4. If the relative path starts with `..` or re-resolving it produces a
    different absolute path, throw an `Error`
5. Otherwise, return the resolved absolute path

**Error behavior**: Throws an `Error` with the message:

```
Output path "<relativePath>" escapes the destination directory "<absoluteDestination>".
```

**How callers handle the error**: `resolveOutputPath` is imported by
`src/output.ts:26` but is not directly called in the current codebase --
the import is available for programmatic path resolution in the output
pipeline. The function's error is designed to be a hard stop: if a
documentation agent somehow produces a path that escapes the destination, the
error propagates up to the pipeline orchestrator and halts the current
operation. There is no retry or recovery path for this error because it
indicates either a bug in the agent prompt or a malicious path.

**Examples**:

| `destinationPath` | `relativePath` | Result |
|---|---|---|
| `/project/docs` | `index.md` | `/project/docs/index.md` |
| `/project/docs` | `features/user.md` | `/project/docs/features/user.md` |
| `/project/docs` | `features/../layers/file.md` | `/project/docs/layers/file.md` |
| `/project/docs` | `../secret.txt` | Throws |
| `/project/docs` | `/etc/passwd` | Throws |

### `validateDestinationPath(destinationPath, sourcePath)`

Validates the relationship between destination and source paths. When the
destination is inside (or equal to) the source directory, logs an informational
note that destination files will be excluded from scanning.

**Source**: `src/helpers/paths.ts:74`

**How it works**: Calls `isPathWithin` to check if the destination is inside
the source. If so, logs a console message. This is informational only -- it
does not throw or block execution.

**Consumer**: `src/output.ts:26` -- called during pipeline initialization to
warn the user about destination/source overlap.

## Integration: Node.js `node:path` module

The module imports `resolve`, `normalize`, and `relative` from `node:path`.

### How `path.resolve` behaves with relative paths

`path.resolve` resolves a sequence of path segments into an absolute path,
processing from right to left. If no absolute path is constructed from the
segments, the current working directory (`process.cwd()`) is prepended. This
means:

- `path.resolve("src/foo")` returns `${cwd}/src/foo`
- `path.resolve("/foo", "bar")` returns `/foo/bar`

**Implication for testing**: If the working directory changes during execution
(e.g., via `process.chdir()` in tests), relative paths will resolve
differently. The test suite at `tests/unit/helpers/paths.test.ts` accounts for
this by using absolute paths in most test cases and accepting cwd-relative
resolution in the relative-path tests.

### Symlink handling

`path.resolve` and `path.normalize` operate on path strings -- they do **not**
follow symlinks or inspect the filesystem. The containment check in
`isPathWithin` and `resolveOutputPath` is purely lexical. This means:

- A symlink at `/project/docs/link` pointing to `/etc/` would resolve
    lexically to `/project/docs/link/file.txt`, which **passes** the
    containment check even though the real path is `/etc/file.txt`.
- Hem mitigates this at the pipeline level: the OpenCode server's permission
    system restricts file writes to the destination directory, and the LLM
    agents do not create symlinks.

If symlink-aware containment is needed, `fs.realpath` would need to be used
before the prefix check. This is not currently implemented because Hem targets
Node.js 20+ on Linux where the documentation output directory is typically a
fresh, agent-created tree with no symlinks.

## Platform considerations

### Windows compatibility

The `isPathWithin` function uses a hardcoded forward slash (`"/"`) in its
trailing-separator prefix check at `src/helpers/paths.ts:30-32`:

```ts
const parentPrefix = absoluteParent.endsWith("/")
  ? absoluteParent
  : absoluteParent + "/";
```

On Windows, `path.resolve` normalizes paths to use backslash (`\`) separators.
This means the forward-slash check would fail on Windows, potentially causing
`isPathWithin` to return incorrect results.

**Current mitigation**: Hem targets Node.js 20+ on Linux (per `AGENTS.md` and
`tsconfig.json`). There is no Windows support claim in the project. If Windows
support were needed, the fix would be to use `path.sep` instead of a hardcoded
`"/"`:

```ts
const parentPrefix = absoluteParent.endsWith(path.sep)
  ? absoluteParent
  : absoluteParent + path.sep;
```

The `resolveOutputPath` function does not have this issue because it uses
`path.relative`, which handles separators correctly on all platforms.

## Related documentation

- [Shared Helpers Overview](shared-helpers-overview.md)
- [String Transformations](string-transformations.md)
- [LLM Response Parsing](llm-response-parsing.md)
- [Time Formatting](time-formatting.md)
- [File Discovery](../discovery-and-grouping/file-discovery.md) -- uses `isPathWithin()` for destination directory exclusion
- [Output Management](../terminal-ui-and-progress/output-management.md) -- uses `resolveOutputPath()` and `validateDestinationPath()` for safe output writes
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- relies on path containment checks when restructuring files within the destination directory
- [CLI Entry Point](../cli-and-pipeline/overview.md) -- `--source` and `--destination` flags whose paths are validated by these functions
