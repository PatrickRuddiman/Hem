# Troubleshooting

This page covers error handling, exit codes, authentication failures, worktree
crash recovery, and common failure modes in the CLI and pipeline orchestration
modules.

## Exit codes

Hem uses three exit codes, computed by `getExitCode()` in
`src/orchestrator.ts:1552-1558`:

| Code | Meaning | When it occurs |
|------|---------|----------------|
| 0 | Success | All groups generated successfully, or no changes detected (incremental skip) |
| 1 | Partial failure | Some groups succeeded, some failed |
| 2 | Total failure or config error | All groups failed, no results produced, invalid CLI arguments, missing source directory, auth failure, or pipeline error |

### Exit code 2 triggers

The pipeline sets exit code 2 in these specific cases:

- `--api-key` without `--model` (`src/index.ts:372-378`)
- No project config and no `--model`/`--api-key` (`src/index.ts:399-405`)
- Source directory does not exist (`src/index.ts:556-561`)
- No files match the glob pattern (`src/index.ts:599-606`)
- First-run auth flow fails or user exits (`src/index.ts:486-492`)
- Provider creation failure (`src/index.ts:700-707`)
- `AuthExpiredError` during pipeline (`src/index.ts:1083-1098`)
- Unhandled pipeline error (`src/index.ts:1114`)
- All generation results are failures (`src/orchestrator.ts:1553-1556`)

## Authentication expiration mid-pipeline

### Question: What happens when auth credentials expire during a pipeline run?

`AuthExpiredError` is the system-wide sentinel for credential failures. It is
the **only** error class that triggers immediate pipeline abort. The propagation
path:

```mermaid
flowchart TD
    agent["Agent session fails\n(auth error detected)"]
    base["BaseAgent.createSession()\nraises AuthExpiredError"]
    gate["Gate mechanism"]
    explore["runExploration()"]
    doc["generateDocumentation()"]
    pipeline["handleGenerate()"]
    exit["process.exitCode = 2\nError message on stderr"]

    agent --> base
    base --> explore
    base --> doc
    explore -->|"rejects remaining gates"| gate
    gate -->|"rejected gates propagate"| doc
    explore --> pipeline
    doc --> pipeline
    pipeline --> exit
```

Key behaviors:

1. **Never retried**: `AuthExpiredError` is checked before any retry logic.
   When caught, it is immediately re-thrown (`src/orchestrator.ts:626-628`,
   `src/orchestrator.ts:661-663`).
2. **Gates rejected**: When exploration throws `AuthExpiredError`, all remaining
   gate Promises are rejected, aborting waiting doc agents
   (`src/orchestrator.ts:1066-1070`).
3. **allSettled propagation**: Both exploration and documentation use
   `Promise.allSettled`, then check all results for `AuthExpiredError` and
   re-throw the first one found.
4. **Post-processing phases**: Organization, cross-reference, architecture, and
   index phases each catch `AuthExpiredError` and re-throw it, while treating
   all other errors as non-fatal warnings.
5. **Invalid API key detection**: When `AuthExpiredError` occurs and `--api-key`
   was provided, the error message specifically indicates the API key is invalid
   (`src/index.ts:1083-1092`).

## Error handling by phase

### Grouping

LLM grouping failure triggers heuristic fallback. No error is surfaced to the
user unless `--verbose` is active. This is the only phase with a full
algorithmic fallback.

### Exploration

- Single retry on non-auth errors.
- Failed explorations produce warnings but do not block documentation.
- In multi-agent mode, partial sub-agent success still marks the group as
  completed.

### Documentation

- Single retry on non-auth errors.
- Failed groups are marked as `"failed"` in results but do not abort the
  pipeline.
- In multi-agent mode, at least one sub-agent success marks the group as
  completed.

### Organization and cross-references

Non-fatal. Errors are caught, logged as warnings in the dashboard, and the
pipeline continues. Only `AuthExpiredError` is re-thrown.

### Architecture and indexing

Both run via `Promise.allSettled()`. Architecture failure produces a warning.
Index failure triggers the procedural TOC fallback.

### Changelog

Best-effort. Changelog write failures are logged in verbose mode but never
affect the exit code.

## Worktree crash recovery

### Question: What happens if the pipeline crashes mid-worktree?

When `--worktree` is active, the pipeline creates a git worktree on a new
branch before generation starts and cleans it up at the end. The cleanup is
structured to run in both success and error paths:

```mermaid
flowchart TD
    create["setupWorktree(repoRoot, branch)"]
    pipeline["Pipeline runs in worktree"]
    success{"Pipeline succeeded?"}
    commit["commitWorktree(path, message)"]
    push["pushWorktree(path, branch)"]
    cleanup["cleanupWorktree(repoRoot, path)"]
    errorClean["cleanupWorktree(repoRoot, path)"]

    create --> pipeline --> success
    success -->|yes| commit --> push --> cleanup
    success -->|no| errorClean

    commit -->|"failure"| cleanup
    push -->|"failure"| cleanup
```

Key recovery behaviors:

1. **Pipeline error path**: The outer `catch` block in `handleGenerate()`
   calls `cleanupWorktree()` before handling the error
   (`src/index.ts:1079-1081`).
2. **Commit/push failure**: The `finally` block after commit/push ensures
   cleanup runs even when these operations fail
   (`src/index.ts:1073`).
3. **Process crash (SIGKILL, power loss)**: The worktree directory and branch
   persist on disk. The user must manually run `git worktree remove` and
   `git branch -D` to clean up. Hem does not register signal handlers for
   worktree cleanup (signal handlers are registered in `server-utils.ts` for
   server shutdown only).
4. **Stale worktree detection**: Git will refuse to create a new worktree on
   the same branch if a stale one exists. The user sees a git error and must
   clean up manually.

## Two server startups

### Question: Why does Hem start two OpenCode servers?

Hem starts two separate OpenCode server instances during a run:

1. **Auth server** (step 4): A lightweight server started solely for credential
   detection and the first-run interactive flow. It provides the SDK client
   needed by `detectAuthState()`, `injectApiKey()`, and `handleFirstRun()`.
   This server is closed in a `finally` block before generation begins.

2. **Generation server** (step 10b): A full provider instance with agent
   permissions, MCP tool registration, and model configuration. This is the
   server that hosts all LLM sessions for the pipeline.

The two-server design exists because:

- The auth server needs minimal configuration (no permissions, no MCP tools).
- The generation server's configuration depends on auth results (resolved model,
  provider selection).
- Running both simultaneously would waste resources (the auth server is idle
  during generation).

The auth server is guaranteed to be closed before the generation server starts:
the `finally` block at `src/index.ts:505-508` closes it, and provider creation
happens at `src/index.ts:694`.

## Configuration hierarchy

### Question: How do project config and auth config interact?

Hem has two configuration layers with distinct scopes:

| Config | Path | Scope | Contents |
|--------|------|-------|----------|
| Project config | `.hem/config.json` | Per-project (cwd) | Model selection |
| User preferences | `~/.config/hem/preferences.json` | Per-user (global) | Model selection, free model consent |

The project config takes precedence over user preferences for model selection.
Both are subordinate to the `--model` CLI flag. Auth credentials are managed
by the OpenCode SDK and are not stored in either config file.

The `hem config` command writes to project config. The first-run flow and
`hem auth login` write to user preferences. There is no conflict between them:
project config wins when both exist.

## Common issues

### "This project has not been configured for Hem"

No `.hem/config.json` found and no `--model` or `--api-key` flags provided.
Run `hem config` to set up the project.

### "Warning: requested concurrency N exceeds resource limit"

The `--concurrency` value exceeds the system's computed ceiling. The value is
automatically clamped. Use `--verbose` to see the resource snapshot showing
free memory, CPU count, and effective limit.

### "No source changes since last run"

Incremental generation detected no changed files since the last recorded SHA.
Use `--full` to force re-generation, or check that the source directory
contains the expected files. See [Incremental Generation](../incremental-generation/overview.md)
for details on how diff-scoping determines which files are re-documented.

### "Warning: --full forces complete re-generation"

The `--full` flag was used when docs already exist in the destination. Behavior
may be unpredictable because agents may attempt to merge with existing docs
rather than replacing them. Consider removing the destination directory first
for a clean re-generation.

### "Could not compute diff -- falling back to full generation"

The git SHA recorded in the changelog is no longer reachable (e.g., after a
force push or rebase). The pipeline falls back to full generation
automatically.

## Diagnostic output

Enable `--verbose` to see timestamped diagnostic output on stderr covering:

- Auth detection results and provider list
- Resource limits and concurrency decisions
- Scaling mode (single-agent vs multi-agent)
- Agents per group and concurrency settings
- Exploration and documentation progress per group
- Sub-agent progress in multi-agent mode
- Search index update statistics

All verbose output is written to stderr, keeping stdout clean for piping.

## Source files

| File | Error handling functions |
|------|------------------------|
| `src/index.ts` | `handleGenerate()` catch blocks, exit code logic |
| `src/orchestrator.ts` | `getExitCode()`, retry logic in `runExploration()` and `generateDocumentation()` |
| `src/resources.ts` | `describeResourceLimits()` for diagnostic output |

## Related documentation

- [Overview](./overview.md) -- CLI commands and option reference
- [Pipeline Phases](./pipeline-phases.md) -- where errors occur in the sequence
- [Orchestrator](./orchestrator.md) -- retry strategy and gate mechanism
- [Resource Management](./resource-management.md) -- concurrency clamping
- [Authentication System](../authentication/overview.md) -- auth error classes
  and `AuthExpiredError` propagation
- [Session Management](../exploration-and-documentation/session-management.md) --
  `AuthExpiredError` detection at the session level
- [Cross-Reference Troubleshooting](../cross-references/troubleshooting.md) --
  SSE relay issues, worker failures, and arbiter diagnostics during the
  cross-reference phase
- [Provider Troubleshooting](../providers/troubleshooting.md) -- authentication
  and startup issues at the provider level
- [Incremental Generation](../incremental-generation/overview.md) -- run mode
  decision logic, `--full` flag behavior, and stale documentation handling
