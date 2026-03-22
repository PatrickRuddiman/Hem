# Integration Reference

This page documents the external tools and Node.js APIs used by Hem's
incremental generation and changelog system, with operational guidance for
troubleshooting and monitoring.

## Git CLI

- **Source locations**: `src/changelog.ts:77-78`, `src/changelog.ts:87-91`,
  `src/changelog.ts:117-121`, `src/changelog.ts:141-148`
- **Official docs**: [git-scm.com/docs](https://git-scm.com/docs)

### Git commands used by Hem

Hem invokes four git commands via `execSync`. See [CLI Integration Reference](../cli-and-pipeline/integration-reference.md#git-cli) for Git usage in the CLI layer (search index fast path and worktree operations):

| Command | Location | Purpose | Timeout |
|---|---|---|---|
| `git diff --name-only <SHA>..HEAD -- .` | `src/changelog.ts:77-82` | List changed source files since previous run | 15 seconds |
| `git rev-parse --show-toplevel` | `src/changelog.ts:87-91` | Determine repository root for path normalization | 5 seconds |
| `git rev-parse HEAD` | `src/changelog.ts:117-121` | Get current commit SHA for changelog entry | 5 seconds |
| `git status --porcelain .` | `src/changelog.ts:141-145` | Detect which doc files were created/modified | 10 seconds |

### Minimum Git version

The commands used by Hem are basic git operations that have been available since
early git versions:

| Command | Available since |
|---|---|
| `git diff --name-only` | Git 1.5.0 (2007) |
| `git rev-parse --show-toplevel` | Git 1.7.0 (2010) |
| `git rev-parse HEAD` | Git 1.0.0 (2005) |
| `git status --porcelain` | Git 1.7.0 (2010) |

Any git version 1.7.0 or later is sufficient. In practice, modern systems ship
git 2.x, which is fully compatible.

### What happens if Git is not installed

If git is not on the `PATH`:

- `execSync` throws a `ENOENT` error ("spawn git ENOENT").
- For `computeChangedFiles()` and `getCurrentSHA()`, the error propagates to
  the caller in `src/index.ts`.
- The `computeChangedFiles()` error is caught at `src/index.ts:456-462`, and
  the pipeline falls back to a full documentation run with a warning.
- The `getCurrentSHA()` error is caught at `src/index.ts:752-758`, and the
  changelog write is skipped with a warning (in verbose mode).
- For `detectChangedDocs()`, the error is caught internally
  (`src/changelog.ts:146-148`) and an empty array is returned.

**Resolution**: Install git and ensure it is on the system `PATH`. On most
systems: `apt install git` (Debian/Ubuntu), `brew install git` (macOS),
or download from [git-scm.com](https://git-scm.com/).

### Troubleshooting unreachable SHAs

When the previous SHA recorded in `changelog.md` no longer exists in the git
history (e.g., after a force push, rebase, or shallow clone), `git diff
--name-only <SHA>..HEAD` fails with:

```
fatal: bad object <SHA>
```

Hem handles this at `src/index.ts:456-462`:

1. The `execSync` call throws.
2. The catch block logs: `Warning: Could not compute diff (<message>). Falling
   back to full generation.`
3. The pipeline proceeds with all discovered files (full run behavior).
4. A new changelog entry is written with the current HEAD SHA.

**How to verify the repository state**:

```bash
# Check if the SHA from changelog exists
SHA=$(grep -m1 -oP '(?<=hem-sha: )[0-9a-f]+' docs/changelog.md)
git cat-file -t "$SHA"
# Expected: "commit" (if exists) or "fatal: bad object" (if missing)

# Check if the repository is shallow
git rev-parse --is-shallow-repository
# "true" means some commits may be missing

# Deepen a shallow clone to recover history
git fetch --unshallow
```

**Common causes of unreachable SHAs**:

| Cause | Fix |
|---|---|
| Force push (`git push --force`) | Delete `changelog.md` or run with `--full` |
| Interactive rebase | Delete `changelog.md` or run with `--full` |
| Shallow clone (`--depth N`) | `git fetch --unshallow` to recover full history |
| Repository recreated | Delete `changelog.md` |

### How `git status --porcelain` works

The porcelain format produces machine-parseable output where each line has the
format `XY <path>` (or `XY <old> -> <new>` for renames):

| X/Y code | Meaning |
|---|---|
| `?` | Untracked (new file) |
| `M` | Modified |
| `A` | Added (staged) |
| `R` | Renamed |
| `D` | Deleted |
| ` ` (space) | Unmodified |

Hem parses the path starting at character index 3 (`src/changelog.ts:160`) and
handles the rename arrow syntax (`src/changelog.ts:162-163`).

**Destination outside the git repository**: If the destination directory is not
inside any git repository, `git status` fails with `fatal: not a git
repository`. The catch block at `src/changelog.ts:146-148` handles this by
returning an empty array. The changelog entry is still written but without a
file list.

## Node.js child_process (execSync)

- **Source locations**: `src/changelog.ts:16`, `src/changelog.ts:78`,
  `src/changelog.ts:87`, `src/changelog.ts:117`, `src/changelog.ts:141`
- **Official docs**: [nodejs.org/api/child_process.html](https://nodejs.org/api/child_process.html)

### Timeout behavior

Each `execSync` call has a timeout that throws if the git command takes too
long:

| Command | Timeout | Typical duration |
|---|---|---|
| `git diff --name-only` | 15 seconds | < 1 second for most repos |
| `git rev-parse --show-toplevel` | 5 seconds | < 100ms |
| `git rev-parse HEAD` | 5 seconds | < 100ms |
| `git status --porcelain` | 10 seconds | < 1 second for most repos |

When a timeout is exceeded, `execSync` throws an error with `error.killed =
true` and `error.signal = "SIGTERM"`. The child process (git) is killed via
SIGTERM.

**When timeouts might be hit**:

- **Very large repositories** (100K+ files): `git diff --name-only` computes a
  tree diff, which scales with repository size. Repositories with hundreds of
  thousands of commits between the previous SHA and HEAD may exceed the
  15-second timeout.
- **Network filesystems**: If the `.git` directory is on NFS or a similar
  network mount, I/O latency can cause timeouts.
- **Locked repository**: If another git process holds a lock on the repository
  (`index.lock` exists), git commands may hang waiting for the lock.
- **Filesystem issues**: Corrupt pack files or damaged objects can cause git to
  hang during object resolution.

**Diagnosing slow git operations**:

```bash
# Time the git diff manually
time git diff --name-only <SHA>..HEAD -- src/

# Check for lock files
ls -la .git/index.lock

# Check pack file count (too many packs can slow operations)
ls .git/objects/pack/ | wc -l

# Run git garbage collection to optimize
git gc --auto
```

### Event loop blocking

`execSync` blocks the Node.js event loop for the duration of the git command.
This is acceptable in Hem's use case because:

- All `execSync` calls happen during the pre-generation or post-generation
  phases, before or after OpenCode sessions are active.
- No concurrent I/O or timers need to fire during these calls.
- The typical execution time is under 1 second.

If Hem were to use these commands during active session management (which it
does not), the blocking would prevent SSE event processing and status polling.

### Error propagation

`execSync` can throw in three scenarios:

| Scenario | Error type | Hem's handling |
|---|---|---|
| Command fails (non-zero exit) | Error with `status`, `stderr` | Caught by caller; falls back to full run |
| Timeout exceeded | Error with `killed: true` | Same as command failure |
| Command not found | Error with `code: "ENOENT"` | Same as command failure |

All three produce standard `Error` objects that Hem catches with try-catch
blocks. The error message is extracted via `error.message` and logged as a
warning.

### `maxBuffer` limits

`execSync` has a default `maxBuffer` of 1,048,576 bytes (1 MB). If the
git command's stdout output exceeds this limit, the child process is killed
and `execSync` throws an error with `error.killed = true`.

Hem does **not** override the default `maxBuffer` for any of its `execSync`
calls. In practice, this is sufficient because:

| Command | Output characteristics | Risk of exceeding 1 MB |
|---|---|---|
| `git diff --name-only` | One line per changed file (~80 bytes/line) | Low -- would require ~13,000 changed files between runs |
| `git rev-parse --show-toplevel` | Single line (repo root path) | Effectively zero |
| `git rev-parse HEAD` | Single line (40-char SHA) | Effectively zero |
| `git status --porcelain` | One line per changed/untracked file | Low -- limited to files in the destination directory |

**When it could be exceeded**: A monorepo with tens of thousands of changed
files between Hem runs could exceed the 1 MB buffer for `git diff --name-only`.
If this occurs, the catch block at `src/index.ts:479-485` handles it identically
to other git failures -- Hem falls back to a full documentation run.

**Diagnosing a maxBuffer failure**: The error message will include "maxBuffer
length exceeded" or similar text. If verbose mode is enabled, this appears as:
`Warning: Could not compute diff (maxBuffer length exceeded). Falling back to
full generation.`

**Workaround for very large diffs**: If the `maxBuffer` limit is consistently
hit, consider running Hem more frequently (smaller diffs between runs) or
resetting the changelog to force a full run with `--full`.

### Monitoring stderr from git subprocesses

By default, `execSync` inherits the parent process's stderr. This means any
git error messages or warnings (e.g., "warning: LF will be replaced by CRLF")
are written directly to the terminal. Hem does not capture or suppress stderr
from git commands.

To observe git stderr output:

```bash
# Run Hem with verbose mode to see Hem's own logging alongside git stderr
hem --verbose 2>stderr.log

# Or redirect only stderr to inspect git messages
hem 2>&1 | grep -i 'fatal\|error\|warning'
```

If a git command fails, the `Error` object thrown by `execSync` includes a
`stderr` property containing the captured error output. Hem extracts the
error via `error.message` (which includes the stderr text) and logs it as
a warning.

## Node.js filesystem (fs/promises)

- **Source locations**: `src/changelog.ts:15`, `src/changelog.ts:46`,
  `src/changelog.ts:230`, `src/changelog.ts:252-253`
- **Official docs**: [nodejs.org/api/fs.html](https://nodejs.org/api/fs.html)

### Functions used

| Function | Location | Purpose |
|---|---|---|
| `readFile(path, "utf-8")` | `src/changelog.ts:46`, `src/changelog.ts:230` | Read `changelog.md` content |
| `writeFile(path, content, "utf-8")` | `src/changelog.ts:253` | Write updated `changelog.md` |
| `mkdir(path, { recursive: true })` | `src/changelog.ts:252` | Ensure destination directory exists before write |

### File encoding

All reads and writes use explicit `"utf-8"` encoding. The changelog contains
only ASCII characters (SHA hashes, ISO timestamps, file paths), so encoding
issues are unlikely. The explicit encoding prevents Node.js from returning a
Buffer instead of a string.

### Where `changelog.md` is stored

The changelog is always at `{destinationPath}/changelog.md`. The default
destination is `./docs` relative to the working directory, so the default
location is `./docs/changelog.md`.

To inspect the changelog:

```bash
cat docs/changelog.md
```

### Filesystem permission requirements

| Operation | Required permission | Error on failure |
|---|---|---|
| `readFile` (read changelog) | Read on file | `EACCES` (caught, returns null) |
| `mkdir` (ensure directory) | Write + execute on parent | `EACCES` or `EROFS` |
| `writeFile` (write changelog) | Write on directory | `EACCES` or `EROFS` |

Permission errors during changelog write are caught by the try-catch at
`src/index.ts:800-806` and logged as warnings without failing the pipeline.

### Troubleshooting filesystem permission errors

**Symptom**: Hem completes documentation generation but warns
`Could not write changelog` (visible in verbose mode), or the pipeline fails
with `EACCES` during the documentation phase when agents try to write to the
destination directory.

**Diagnosing the issue**:

```bash
# Check ownership and permissions on the destination directory
ls -la docs/

# Check if the directory is writable by the current user
test -w docs/ && echo "Writable" || echo "Not writable"

# Check if the filesystem is mounted read-only
mount | grep "$(df docs/ --output=source | tail -1)"
```

**Common causes and fixes**:

| Cause | Error | Fix |
|---|---|---|
| Destination dir owned by another user | `EACCES` | `chown -R $(whoami) docs/` or run Hem as the owning user |
| Directory permissions too restrictive | `EACCES` | `chmod u+rwx docs/` |
| Read-only filesystem (e.g., Docker volume) | `EROFS` | Remount as read-write or use a writable destination |
| SELinux/AppArmor policy blocking writes | `EACCES` | Adjust security policy or use an allowed directory |
| `changelog.md` marked read-only | `EACCES` on write | `chmod u+w docs/changelog.md` |

**Note**: Changelog read failures (`readFile` returning `EACCES`) are handled
gracefully -- `readLastSHA()` returns `null`, and Hem treats the run as an
initial run. The documentation itself is unaffected.

### Recovering from write failures

If the changelog write fails (permissions, disk full, read-only filesystem):

- The current run's documentation is unaffected (the changelog is written
  as the final step).
- The next run treats it as an initial run (no SHA marker found).
- All source files are re-documented on the next run.

To prevent this, ensure the destination directory is writable before running
Hem.

## Related documentation

- [Overview](./overview.md) -- Run mode decision logic and the full incremental
  generation pipeline
- [Changelog Management](./changelog-management.md) -- Changelog format and
  read/write operations
- [Diff Scoping](./diff-scoping.md) -- How changed paths filter discovered
  files
- [Discovery Integration Reference](../discovery-and-grouping/integration-reference.md) --
  Integration reference for the file discovery layer
- [CLI Integration Reference](../cli-and-pipeline/integration-reference.md) --
  Git CLI, better-sqlite3, and other external dependency details for the CLI layer
- [Terminal UI Integration Reference](../terminal-ui-and-progress/integration-reference.md) --
  Integration reference for the terminal UI layer
- [Search Index Overview](../search-index/overview.md) -- SHA-256 hash
  comparison used for incremental index updates (similar pattern to changelog)
