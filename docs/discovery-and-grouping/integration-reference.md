# Integration Reference

This page documents the external libraries and services used by the [file
discovery and grouping pipeline](./overview.md), with operational guidance for troubleshooting
and monitoring.

## fast-glob

**Used in**: `src/discovery.ts:16`, `src/discovery.ts:178-184`
**Official docs**: [github.com/mrmlnc/fast-glob](https://github.com/mrmlnc/fast-glob)
**Version**: See `package.json` for the pinned version.

### How Hem Uses fast-glob

Hem invokes fast-glob's async API to scan the source directory for files matching
a user-supplied glob pattern (see [File Discovery](./file-discovery.md) for the full discovery flow):

```typescript
const matches = await fg(globPattern, {
    cwd: absoluteSource,
    onlyFiles: true,
    dot: true,
    absolute: true,
    ignore: ignorePatterns,
});
```

| Option | Value | Purpose |
|--------|-------|---------|
| `cwd` | Resolved source path | Patterns are evaluated relative to the source directory |
| `onlyFiles` | `true` | Excludes directories from results |
| `dot` | `true` | Includes dotfiles (`.eslintrc`, `.gitignore`, etc.) |
| `absolute` | `true` | Returns absolute paths for reliable post-processing |
| `ignore` | Computed from destination path | Excludes the documentation output directory |

### Troubleshooting: Fewer Files Than Expected

If fast-glob returns fewer files than you expect, check these common causes:

1. **Missing dotfiles**: Ensure `dot: true` is set (Hem sets this by default).
   Without it, files like `.env`, `.eslintrc.json`, and directories like
   `.github/` are excluded.

2. **Ignore patterns**: Check if the destination directory overlaps with the
   source directory. Hem adds an ignore pattern for the destination
   (`src/discovery.ts:169-173`). Run with `--verbose` to see the effective
   ignore patterns.

3. **Pattern syntax**: Verify your glob pattern uses forward slashes (not
   backslashes) and follows
   [micromatch syntax](https://github.com/micromatch/micromatch). Common
   mistakes:
    - `*.ts` only matches files in the root directory. Use `**/*.ts` for
      recursive matching.
    - `{a,b}` requires brace expansion to be enabled (it is by default).
    - Parentheses in directory names need escaping: `\(special\)`.

4. **Symlink handling**: By default, `followSymbolicLinks` is `true`, so
   symlinked directories are traversed. If files behind symlinks are missing,
   check if the symlinks are broken (`throwErrorOnBrokenSymbolicLink` defaults
   to `false`, silently skipping broken symlinks).

5. **Case sensitivity**: fast-glob's `caseSensitiveMatch` defaults to `true`.
   On case-insensitive filesystems (macOS, Windows), a pattern like `*.TS` will
   not match `.ts` files.

### Debugging Effective Ignore Patterns

To see what fast-glob is actually doing, run Hem with `--verbose`:

```bash
hem generate --source ./src --verbose
```

The verbose output shows the total file count after discovery. To debug
further, you can use fast-glob's `generateTasks()` helper to inspect how
patterns are being decomposed:

```typescript
import fg from 'fast-glob';
console.log(fg.generateTasks('**/*', { ignore: ['docs/**'] }));
```

### Performance Characteristics for Large Directory Trees

fast-glob is built on top of `@nodelib/fs.walk` and is optimized for large
directory trees:

- **Memory usage**: fast-glob processes directories incrementally, not loading
  the entire tree into memory at once. For 100K+ files, memory usage is
  dominated by the result array (one string per matched path).
- **Performance**: Benchmark data from the fast-glob repository shows it
  handling 100K+ files in under 2 seconds on modern SSDs. Performance degrades
  linearly with directory depth and file count.
- **Ignore optimization**: When using `ignore` patterns, fast-glob skips
  entire directory subtrees that match the ignore pattern (when the pattern
  excludes a directory, not just its contents). This is why Hem uses
  `docs/**` rather than `docs/**/*` -- the former prevents the directory
  from being read at all.

For very large codebases, the main bottleneck is typically the subsequent
file stat calls and binary detection (see [File Discovery](./file-discovery.md#binary-detection) for how binary classification works), not the glob matching itself.

## OpenCode SDK (Session API)

**Used in**: `src/agents/grouping-agent.ts:17`, `src/agents/grouping-agent.ts:99-101`, `src/agents/grouping-agent.ts:130-135`
**Official docs**: [opencode.ai/docs](https://opencode.ai/docs)

### How Hem Uses the OpenCode SDK

The `GroupingAgent` creates an OpenCode session to send the grouping prompt to
an LLM. See [LLM Grouping Agent](./llm-grouping-agent.md) for the full pipeline details.

1. **Session creation**: `client.session.create()` -- creates a new named session.
2. **Prompt delivery**: `promptAndWait()` from `src/session.ts` (see [Session Management](../exploration-and-documentation/session-management.md#promptandwait)) -- sends the
   prompt as a text message and waits for the complete response.
3. **Response extraction**: Text parts are extracted from the response and
   parsed as JSON. The JSON extraction uses [`extractJSON()`](../helpers/llm-response-parsing.md) from the parsing helpers module.

### Monitoring Session Lifecycle

To monitor and diagnose OpenCode session issues:

1. **Enable verbose mode**: Run `hem generate --verbose` to see detailed
   session lifecycle logs:
    - `[grouping-agent] Session created: {sessionId}` -- confirms creation.
    - `[grouping-agent] Prompt: {chars} chars` -- shows prompt size.
    - `[grouping-agent] Response: {chars} chars` -- confirms response received.
    - `[grouping-agent] Error: {message}` -- shows failure details.

2. **Session title**: Each grouping session is titled
   `"Hem: grouping — {projectName}"`, making it identifiable in the OpenCode
   dashboard or session history.

3. **Failure indicators**:
    - Session creation returns `error` in the response -- logged and returns `null`.
    - Prompt delivery times out -- caught by the outer try-catch.
    - Response contains no parseable JSON -- logged as parse failure.

### Rate Limits and Token Limits

Rate limits and token limits depend on the configured LLM provider:

- **Token limits**: Determined by the model's context window (e.g., 128K tokens
  for many current models). The grouping prompt scales with codebase size
  (see [LLM grouping agent - Prompt Size](./llm-grouping-agent.md#step-3-build-prompt)).
  If the prompt exceeds the model's limit, the session returns an error and
   the agent falls back to [heuristic grouping](./heuristic-grouping.md).
- **Rate limits**: Provider-specific. The grouping agent makes exactly one
  session creation + one prompt call, so rate limits are unlikely to be hit
  for grouping alone. However, if the entire Hem pipeline is running multiple
  sessions concurrently (for [exploration](../exploration-and-documentation/exploration-agent.md) and [documentation](../exploration-and-documentation/documentation-agent.md)), aggregate rate
  limits may apply.
- **Cost scaling**: One LLM call per `hem generate` invocation for grouping.
  The prompt size (and therefore cost) scales roughly linearly with the number
  of source files.

### Credential Rotation and Authentication Errors

When the OpenCode session API returns authentication errors:

1. **Detection**: The `isAuthExpired()` function from `src/auth.ts` checks
   whether an error indicates expired or invalid credentials.
2. **Propagation**: `AuthExpiredError` is thrown (not swallowed), propagating
   up to the CLI handler.
3. **Resolution**: The user is prompted to re-authenticate using `hem auth login`
   or by updating their API key via `hem auth`. See the [auth types](../terminal-ui-and-progress/shared-types.md#auth-types) for the `AuthState` model.
4. **Mid-pipeline expiry**: If credentials expire between the start of the
   pipeline and the grouping step, the `AuthExpiredError` stops the pipeline
   immediately. The user must re-authenticate and re-run `hem generate`.

For environments using API keys (rather than OAuth), ensure the API key is set
in the environment or preferences before running Hem. If the key expires
mid-run, the same `AuthExpiredError` mechanism applies.

## Node.js fs/promises

**Used in**: `src/discovery.ts:15`, `src/agents/grouping-agent.ts:16`
**Official docs**: [nodejs.org/api/fs.html](https://nodejs.org/api/fs.html)

### How Hem Uses fs/promises

The discovery and grouping pipeline uses these `fs/promises` functions:

| Function | Used By | Purpose |
|----------|---------|---------|
| `stat()` | `discoverFiles()` | Get file size for each discovered file |
| `open()` / `fh.read()` | `detectBinaryByContent()` | Read first 512 bytes for null-byte detection |
| `readFile()` | `GroupingAgent.readFiles()`, `detectProjectName()` | Read file contents |
| `access()` | `hasGitDir()` | Check for `.git` directory existence |

### Handling File Permission Errors

When reading source files in restricted directories:

- **Discovery phase**: `stat()` errors cause the file to be silently skipped
  (`src/discovery.ts:201-207`). Broken symlinks and permission-denied errors
  are handled identically -- the file does not appear in `FileInfo[]`.
- **Binary detection**: `open()` / `read()` errors in `detectBinaryByContent()`
  cause the file to be classified as **non-binary** (`src/discovery.ts:102-105`).
  This is a safe default -- the file will still appear in results and can
  trigger a read error later during grouping.
- **GroupingAgent file reading**: `readFile()` errors produce an error placeholder
  string rather than throwing (`src/agents/grouping-agent.ts:222-228`). The
  placeholder `"[Error: unable to read file]"` appears in the LLM prompt,
  allowing the LLM to see that the file exists but is unreadable.
- **Project name detection**: `readFile()` errors in manifest reading functions
  return `undefined`, causing the detector to try the next manifest type or
  directory level (`src/discovery.ts:257-262`).

### Maximum File Size for readFile

`readFile()` loads the entire file into a Buffer (or string with `utf-8`
encoding). Practical limits:

- **V8 string limit**: ~512 MB on 64-bit systems.
- **Heap memory**: Default Node.js heap is ~1.5 GB. Large files could cause
  out-of-memory errors if many are loaded simultaneously.
- **Hem's context**: The GroupingAgent reads files sequentially, so only one
  file is in memory at a time (plus the accumulated results array). For most
  codebases, this is not a concern. If a source tree contains very large
  generated files (>50 MB), consider using a more restrictive glob pattern to
  exclude them (e.g., `**/*.ts` instead of `**/*`).

## p-limit

**Used in**: `src/agents/grouping-agent.ts:26`, `src/agents/grouping-agent.ts:251`
**Official docs**: [github.com/sindresorhus/p-limit](https://github.com/sindresorhus/p-limit)
**Version**: See `package.json` for the pinned version.

### How Hem Uses p-limit

The `GroupingAgent` uses p-limit to control the number of concurrent LLM
sessions during [chunked grouping](./llm-grouping-agent.md#chunked-grouping-pipeline).
When a project has more than 200 files, the agent splits the file list into
chunks of ~100 files each and runs parallel grouping sessions. Without
concurrency control, this could spawn dozens of simultaneous LLM sessions,
overwhelming both local resources and remote rate limits.

The concurrency value comes from [`computeMaxConcurrency()`](../cli-and-pipeline/resource-management.md#computemaxconcurrency) in `src/resources.ts`,
which inspects free system memory and CPU core count at runtime:

    effective = max(floor=4, min(freeMem / 500MB, cpuCores))

The p-limit instance is created once per `runChunkedRaw()` call
(`src/agents/grouping-agent.ts:251`) and wraps each chunk's async function.

### Key p-limit properties

| Property | Type | Description |
|----------|------|-------------|
| `activeCount` | `number` | Number of promises currently executing |
| `pendingCount` | `number` | Number of promises waiting in the queue |
| `clearQueue()` | `() => void` | Discard all pending promises (not currently used by Hem) |

### Troubleshooting: Slow chunked grouping

If chunked grouping appears to stall or run slower than expected:

1. **Check effective concurrency**: Run with `--verbose` to see the log line
   `[grouping-agent] Running N chunk sessions (concurrency: M)`. If `M` is
   low (e.g., 1-2), the system may have limited free memory or few CPU cores.

2. **Increase available memory**: Each session slot requires ~500 MB of free
   memory. Close other applications or increase system RAM.

3. **Override with `--concurrency`**: The user can pass `--concurrency N` to
   request a specific limit. This value is still clamped to the resource
   ceiling computed by `computeMaxConcurrency()`.

4. **Cloud LLM bottleneck**: If using a cloud-hosted LLM, the bottleneck may
   be API rate limits rather than local resources. The concurrency floor of 4
   exists for this reason -- it prevents over-serialization. If you hit rate
   limits, consider reducing concurrency manually.

### Why p-limit instead of other approaches

Hem uses p-limit rather than alternatives like `Promise.all` with manual
batching or `async-pool` because:

- **Simple API**: `const limit = pLimit(n); limit(() => work())` is minimal
  boilerplate.
- **Queue semantics**: Excess work is queued rather than dropped. When a slot
  opens, the next queued function starts immediately.
- **Already a project dependency**: p-limit is used in other parts of the
  pipeline (orchestrator, exploration), so it adds no extra dependency weight.

## Node.js crypto

**Used in**: `src/agents/grouping-agent.ts:18`, `src/agents/grouping-agent.ts:689`
**Official docs**: [nodejs.org/api/crypto.html](https://nodejs.org/api/crypto.html)
**Module**: `node:crypto` (built-in, no external dependency)

### How Hem Uses Node.js crypto

The `GroupingAgent` uses `createHash()` from `node:crypto` to compute a SHA-256
hash for the [grouping result cache](./llm-grouping-agent.md#grouping-result-cache).
The hash key is derived from sorted `path:size` pairs of all input files:

    key = files.map(f => `${f.path}:${f.size}`).sort().join("\n")
    hash = createHash("sha256").update(key).digest("hex")

This produces a stable 64-character hex string that changes when files are
added, removed, renamed, or change in size.

### Why SHA-256

SHA-256 was chosen over simpler alternatives for these reasons:

- **Collision resistance**: With potentially thousands of files per project,
  a weaker hash (e.g., CRC32) could produce false cache hits. SHA-256's
  256-bit output space makes accidental collisions effectively impossible.
- **Performance**: SHA-256 is hardware-accelerated on modern CPUs via AES-NI
  instructions. Hashing a sorted file list of 1,000 entries takes under 1 ms.
- **No external dependency**: `node:crypto` is a built-in Node.js module.
- **Deterministic**: Same input always produces the same output, regardless
  of platform or Node.js version.

### Cache invalidation edge cases

The size-based hash has one known limitation: if file content changes but the
byte count stays exactly the same (e.g., renaming a variable to one of equal
length), the cache will not invalidate. This is an intentional trade-off --
reading every file to compute a content hash would negate the performance
benefit of the cache fast path. In practice, most meaningful code changes
alter the file size.

## Related documentation

- [Pipeline overview](./overview.md) -- How discovery and grouping fit into Hem's pipeline
- [File discovery](./file-discovery.md) -- How fast-glob and fs/promises are used in discovery
- [LLM grouping agent](./llm-grouping-agent.md) -- How the OpenCode SDK, p-limit, and Node.js crypto are used for grouping
- [Heuristic grouping](./heuristic-grouping.md) -- Fallback grouping when LLM is unavailable
- [Shared Types (Discovery)](./shared-types.md) -- `FileInfo` and `FileGroup` interfaces produced by this pipeline
- [Resource Management](../cli-and-pipeline/resource-management.md) -- `computeMaxConcurrency()` details and platform considerations for `os.freemem()`
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAndWait()` and session lifecycle used by the grouping agent
- [Terminal UI Integration Reference](../terminal-ui-and-progress/integration-reference.md) -- fast-glob usage in output scanning
- [Incremental Generation Integration Reference](../incremental-generation/integration-reference.md) -- Git CLI and Node.js fs operational guidance for the changelog system
- [Shared Type Definitions](../terminal-ui-and-progress/shared-types.md) -- `AuthState`, `CLIOptions`, and other types referenced by discovery and grouping
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- Debugging post-processing issues
