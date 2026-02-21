# fast-glob Integration

Hem uses [fast-glob](https://github.com/mrmlnc/fast-glob) (v3.x) as its
file discovery engine. The `discoverFiles()` function in `src/discovery.ts:174`
passes the user-supplied glob pattern directly to fast-glob with the source
directory as `cwd`.

## How Hem configures fast-glob

At `src/discovery.ts:174-180`, Hem calls fast-glob with these options:

| Option | Value | Purpose |
|--------|-------|---------|
| `cwd` | Resolved source directory | All patterns are relative to the source root |
| `onlyFiles` | `true` | Directories are excluded from results |
| `dot` | `true` | Dotfiles (`.gitignore`, `.env`, etc.) are included |
| `absolute` | `true` | Results are absolute paths for reliable processing |
| `ignore` | Dynamic (see below) | Excludes the documentation destination directory |

## Pattern syntax

fast-glob uses [micromatch](https://github.com/micromatch/micromatch) for
pattern matching, which supports the following syntax:

| Pattern | Meaning |
|---------|---------|
| `*` | Matches everything except slashes and hidden files |
| `**` | Matches zero or more directories (globstar) |
| `?` | Matches any single character except slashes |
| `[seq]` | Matches any character in the sequence |
| `{a,b}` | Brace expansion — matches `a` or `b` |
| `{1..3}` | Range expansion — matches `1`, `2`, `3` |
| `!(pattern)` | Negation extglob |
| `?(pattern)` | Optional extglob |

The default pattern `**/*` with `dot: true` matches all files at any nesting
depth, including dotfiles.

## How do ignore patterns interact with user-supplied globs?

fast-glob applies negative patterns and `ignore` patterns differently:

- **`ignore` array**: Patterns in `ignore` cause fast-glob to skip matching
  directories entirely during traversal. This is a performance optimization —
  the directory is never read.
- **Negative patterns** (e.g., `!**/test/**`): These are applied *after*
  directory reading. The directory is read, but matching entries are excluded
  from results.

Hem uses the `ignore` option (not negative patterns) for destination
directory exclusion to get the performance benefit of skipping the directory
traversal entirely.

**Combining user negation with ignore**: If a user passes a pattern like
`**/*.ts` and the `ignore` array contains `docs/**`, fast-glob will skip the
`docs/` directory and return all `.ts` files elsewhere. User-supplied
negative patterns in the glob (e.g., `!**/node_modules/**`) work alongside
`ignore` without conflict — both sets of exclusions are applied.

## Symlink handling

fast-glob follows symbolic links by default (`followSymbolicLinks: true` is
the default option). Hem does not override this setting.

**Risk**: Symlinks pointing outside the source root could cause files from
other directories to appear in results. Hem's defence-in-depth destination
exclusion (`src/discovery.ts:189`) guards against symlinks pointing into the
documentation directory, but it does not guard against symlinks pointing to
arbitrary other locations.

**Mitigation**: Symlinked files are included with correct absolute paths, and
downstream stages (grouping, documentation) process them normally. In practice,
this is rarely a problem because most project symlinks point within the
project tree.

**Broken symlinks**: fast-glob silently skips broken symbolic links by default
(`throwErrorOnBrokenSymbolicLink: false`). Hem adds an additional guard at
`src/discovery.ts:200-203` — files that fail `stat()` are silently skipped.

## Performance with large repositories

fast-glob is designed for performance and handles very large repositories
efficiently:

- **Directory traversal**: Uses `fs.readdir` with `withFileTypes` for
  single-syscall directory listing.
- **Pattern compilation**: Micromatch compiles glob patterns into regular
  expressions once, then tests each path against the compiled regex.
- **Ignore optimization**: Directories matching `ignore` patterns are skipped
  entirely, avoiding costly traversal of large excluded trees like
  `node_modules/`.

**Known considerations for 100k+ file repositories**:

- Memory usage scales linearly with the number of matched files (each result
  is a path string).
- The `absolute: true` option adds slight overhead for path resolution.
- For extremely large repos, consider using a more restrictive glob pattern
  (e.g., `src/**/*.ts` instead of `**/*`) to reduce the match set.

fast-glob does not impose a hard limit on the number of results. The
practical limit is available memory.

## What happens if the glob pattern is invalid?

fast-glob throws an error for syntactically invalid patterns. Common cases:

- **Unmatched brackets**: `[abc` → throws a syntax error.
- **Invalid brace expansion**: Malformed `{...}` → may throw or match
  literally depending on the specific syntax error.
- **Empty pattern**: `""` → returns no results (no throw).

Hem does not wrap the fast-glob call in a try-catch specific to pattern
validation. An invalid pattern will propagate as an unhandled error and
terminate the pipeline. See
[Troubleshooting: File Discovery Issues](../tsgs/file-discovery-issues.md)
for diagnostic steps.

## Related pages

- [File Discovery](../file-discovery.md) — how Hem uses fast-glob
- [Troubleshooting: File Discovery Issues](../tsgs/file-discovery-issues.md)
