# Integration Reference

This page documents the operational behavior of all external dependencies used
by the CLI entry point (`src/index.ts`), pipeline orchestrator
(`src/orchestrator.ts`), and resource management module (`src/resources.ts`).

## Commander.js

**Package**: `commander` (imported as `Command`)
**Used in**: `src/index.ts:25`, `src/index.ts:1338-1431`

### How Hem uses it

Commander.js provides CLI argument parsing and subcommand routing. Hem builds a
single `Command` instance in `buildProgram()` that defines:

- The default action (documentation generation) with all options
- The `auth` subcommand with positional `[action]` and `[target]` arguments
- The `config` subcommand with no arguments

### Operational details

- **Strict by default**: Commander errors on unknown options. Users cannot pass
  undocumented flags without triggering a parse error.
- **Async handlers**: Hem uses `.action(async () => {...})` and calls
  `.parseAsync(process.argv)` (`src/index.ts:1449`). This is required because
  all handlers perform async operations (server startup, auth detection,
  file I/O).
- **Custom option parsing**: The `--concurrency` option uses a custom parse
  function (`src/index.ts:1365-1378`) that validates the input, clamps to the
  resource ceiling, and emits a warning to stderr if the value was reduced.
- **Version flag**: `-V, --version` (note uppercase V) displays the version
  from `package.json`.
- **Exit handling**: After `parseAsync` resolves, Hem calls
  `process.exit(process.exitCode ?? 0)` to ensure the process terminates
  cleanly (`src/index.ts:1449-1451`).

## @opencode-ai/sdk

**Package**: `@opencode-ai/sdk` (imported as `createOpencode`)
**Used in**: `src/index.ts:63`, `src/orchestrator.ts:35`

### How Hem uses it

The SDK provides the `createOpencode()` factory that starts a local HTTP
server and returns a `{ client, server }` pair. This client satisfies the [`SessionClient` interface](../exploration-and-documentation/session-management.md#sessionclient-interface) and is passed to the [Provider abstraction](../providers/overview.md). Hem calls this twice during a
run:

1. **Auth server** (`src/index.ts:431-434`): Started for credential detection,
   API key injection, and the first-run flow. The `client` is passed to
   `detectAuthState()`, `injectApiKey()`, and `handleFirstRun()`.
2. **Generation server**: Started indirectly via `OpenCodeProvider.create()`
   or `CopilotProvider.create()` in the `createProvider` dependency
   (`src/index.ts:186-192`).

### Operational details

- **Port discovery**: Each server uses `findFreePort()` from `server-utils.ts`
  to find an available port. Port acquisition retries up to 3 times on
  `EADDRINUSE` via `startWithRetry()`.
- **Server lifecycle**: Auth server lifecycle is managed explicitly
  (`server.close()` in `finally` block). Generation server lifecycle is
  managed by the provider's `cleanup()` method.
- **Signal handlers**: `trackServer()` registers the server's close function
  for cleanup on `SIGINT`, `SIGTERM`, `SIGHUP`, `uncaughtException`, and
  `unhandledRejection` (`src/server-utils.ts:48-81`).

## p-limit

**Package**: `p-limit`
**Used in**: `src/orchestrator.ts:22`

### How Hem uses it

`p-limit` creates a concurrency limiter that wraps async functions. The
orchestrator creates one `pLimit(N)` instance per phase (exploration and
documentation), where N is the effective concurrency from
`computeMaxConcurrency()`.

### Operational details

- **Shared limiter**: In multi-agent mode, all sub-agents across all groups
  share the same `p-limit` instance. This ensures the total concurrent
  sessions never exceed the system ceiling, even when multiple groups are
  being explored simultaneously.
- **Queue behavior**: When the concurrency limit is reached, additional calls
  are queued and executed in FIFO order as running tasks complete.
- **Error propagation**: `p-limit` does not catch or transform errors. Errors
  from wrapped functions propagate normally through
  `Promise.allSettled()`.

## fast-glob

**Package**: `fast-glob` (imported as `fg`)
**Used in**: `src/index.ts:31`, `src/orchestrator.ts:23`

### How Hem uses it

fast-glob is used in two contexts within these modules:

1. **Search index update** (`src/index.ts:228-233`): Scans `**/*.md` files in
   the destination directory for FTS index updates.
2. **Existing docs scan** (`src/orchestrator.ts:240-246`): Scans `**/*.md`
   files in the destination for merge context.

### Operational details

- **Options**: Both uses set `absolute: false`, `onlyFiles: true`, `dot: false`.
  Paths are relative to `cwd` (the destination directory).
- **Error handling**: Both uses wrap the glob call in try/catch. If the
  destination directory does not exist, the scan returns an empty array
  silently.
- **Performance**: fast-glob uses micromatch for pattern matching and is
  significantly faster than Node.js `glob` for large directories.

## better-sqlite3 (via SearchIndex)

**Package**: `better-sqlite3` (used indirectly via `src/search-index.ts`)
**Used in**: `src/index.ts:78`, `src/index.ts:734-735`

### How Hem uses it

The `SearchIndex` class wraps a SQLite database with FTS5 full-text search. It
is opened at `.hem/search-index.db` and used to:

1. Index existing documentation files for per-group relevance queries.
2. Store SHA-256 hashes of doc content for incremental re-indexing.
3. Store source-file to doc-file mappings for the [`hem-search` MCP tool](../search-index/mcp-server.md).

### Operational details

- **Storage location**: `.hem/search-index.db` in the project directory (not
  the destination directory). This file persists across runs.
- **Index update strategy**: The `updateSearchIndex()` function
  (`src/index.ts:221-288`) uses a two-pass strategy:
    - **Git-diff fast path**: If the destination is git-tracked, only re-index
      files that changed since HEAD.
    - **Hash scan fallback**: Glob all `.md` files, upsert each into the index
      (no-op when the SHA-256 hash is unchanged).
    - **Deletion sweep**: Remove index entries for paths no longer on disk.
- **Lifecycle**: Opened before the documentation phase, closed in a `finally`
  block after the pipeline completes (`src/index.ts:999`).
- **Error resilience**: Individual file read failures during indexing are
  silently skipped.

## Git CLI

**Package**: None (Node.js `child_process.execFileSync`)
**Used in**: `src/index.ts:30`, `src/index.ts:243-255`

### How Hem uses it

Git is used in two contexts within `src/index.ts`:

1. **Search index fast path** (`src/index.ts:243-255`): Runs
   `git -C <dest> diff --name-only HEAD -- *.md` to find changed docs for
   incremental re-indexing.
2. **Worktree operations** (`src/index.ts:518-542`, `src/index.ts:1061-1075`):
   Calls to `getRepoRoot()`, `getCurrentBranch()`, `setupWorktree()`,
   `commitWorktree()`, `pushWorktree()`, and `cleanupWorktree()` from
   `src/worktree.ts`.

### Operational details

- **execFileSync**: Uses `execFileSync("git", [...args], { encoding: "utf-8" })`
  with stdio configured to capture stdout and suppress stderr.
- **Failure handling**: Git failures in the search index fast path fall through
  to the full hash scan. Git failures in worktree operations produce warnings
  but worktree cleanup always runs.
- **No git requirement for core pipeline**: Git is optional. When unavailable,
  incremental generation degrades to full runs, and `--worktree` produces an
  error message.

## Ink + React

**Package**: `ink`, `react`
**Used in**: `src/index.ts:83-84`, `src/index.ts:113`

### How Hem uses it

The CLI imports `renderDashboard` and `ConfigPrompt` from `src/progress.ts`
(the Ink-based terminal UI module). React is imported directly for
`React.createElement()` calls in the `hem config` command's provider/model
selection prompts (`src/index.ts:1199, 1238`).

### Operational details

- **Dashboard lifecycle**: `renderDashboard()` returns `{ updateState, waitUntilExit }`.
  The pipeline calls `updateState(partial)` throughout execution and
  `waitUntilExit()` before terminating.
- **ConfigPrompt**: An Ink component that renders an interactive selection list.
  Used by `selectProviderAndModel()` for the `hem config` flow.
- **renderAndWait**: A utility that renders an Ink component and returns a
  Promise that resolves when the component calls its resolve callback. Used
  for interactive prompts.

See [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) for
the full Ink component architecture.

## Node.js os module

**Package**: `node:os` (built-in)
**Used in**: `src/resources.ts:23`

### How Hem uses it

Two functions are imported:

- `freemem()`: Returns free system memory in bytes. Used to compute the
  memory-based concurrency limit.
- `cpus()`: Returns an array of CPU core info objects. `cpus().length` gives
  the logical core count used for the CPU-based concurrency limit.

### Operational details

- **Called at computation time**: Both functions are called inside
  `computeMaxConcurrency()` and `describeResourceLimits()`, not cached at
  import time. This means the concurrency limit reflects the system state at
  the moment of computation.
- **Platform caveats**: See
  [Resource Management -- Platform Considerations](./resource-management.md#platform-considerations)
  for details on `os.freemem()` accuracy in containers and Linux caching
  behavior.

## @github/copilot-sdk

**Package**: `@github/copilot-sdk`
**Used in**: `src/index.ts:76` (via `CopilotProvider`)

### How Hem uses it

The Copilot SDK is used when the resolved model's `providerID` is
`github-copilot` or `copilot`. The `CopilotProvider` class wraps the SDK's
client, providing the same `Provider` interface as `OpenCodeProvider`.

### Operational details

- **Selection logic**: `src/index.ts:186-192` checks the provider ID and
  instantiates `CopilotProvider.create(config)` for Copilot-compatible
  providers.
- **Environment variables**: The auth system checks `COPILOT_GITHUB_TOKEN`,
  `GH_TOKEN`, and `GITHUB_TOKEN` (in that order) for Copilot credentials.
- **No server process**: Unlike `OpenCodeProvider`, `CopilotProvider` does not
  start a local HTTP server. It uses the SDK client directly.

See [LLM Provider Abstraction Layer](../providers/overview.md) for the full
provider architecture.

## @modelcontextprotocol/sdk

**Package**: `@modelcontextprotocol/sdk`
**Used in**: Indirectly via provider setup (not directly in these three files)

### How Hem uses it

The MCP SDK provides the `StdioServerTransport` and `Server` classes used by
`src/broadcast-mcp.ts` and `src/search-mcp.ts`. The orchestrator does not
import MCP directly, but the provider registers MCP tools during server
configuration:

- **hem-broadcast**: Inter-agent communication tool for organization and
  cross-reference phases.
- **hem-search**: Documentation search tool backed by the FTS5 search index.

### Operational details

- **Registration**: MCP servers are registered by the provider during
  initialization, not by the orchestrator or CLI.
- **No-op stub**: The broadcast MCP server is a no-op -- real message relay
  happens at the provider level via SSE event interception.
- **Lifecycle**: MCP servers are spawned as child processes by the OpenCode
  server and terminated when the provider calls `cleanup()`.

See [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md)
for the broadcast architecture.

## Dependency injection

All external dependencies in `src/index.ts` are injectable via the
`Dependencies` interface (`src/index.ts:126-162`). The `defaultDeps` object
(`src/index.ts:165-207`) provides production implementations. Tests can
substitute mocks for any dependency, enabling isolated unit testing of the
pipeline without starting real servers or making LLM calls.

Key injectable dependencies:

| Dependency | Production implementation | Purpose |
|------------|--------------------------|---------|
| `createOpencode` | `@opencode-ai/sdk` | Server factory |
| `findFreePort` | `server-utils.ts` | Port discovery |
| `startWithRetry` | `server-utils.ts` | Retry-wrapped server start |
| `createProvider` | Conditional CopilotProvider/OpenCodeProvider | Provider factory |
| `renderDashboard` | `progress.ts` | Terminal UI |
| `discoverFiles` | `discovery.ts` | File scanning |
| `groupFiles` | `grouping.ts` | Heuristic grouping fallback |

## Source files

| File | External dependencies used |
|------|---------------------------|
| `src/index.ts` | Commander.js, @opencode-ai/sdk, fast-glob, Ink, React, better-sqlite3 (via SearchIndex) |
| `src/orchestrator.ts` | @opencode-ai/sdk, p-limit, fast-glob |
| `src/resources.ts` | Node.js `os` module |

## Related documentation

- [Overview](./overview.md) -- CLI commands and options
- [Pipeline Phases](./pipeline-phases.md) -- where each dependency is used in
  the pipeline sequence
- [Orchestrator](./orchestrator.md) -- p-limit concurrency and streaming
  pipeline
- [Resource Management](./resource-management.md) -- os module usage and
  platform caveats
- [LLM Provider Abstraction Layer](../providers/overview.md) -- provider
  interface and SDK integration
- [Search Index and MCP Server](../search-index/overview.md) -- search
  infrastructure and FTS5 integration details
- [Model Resolution](../authentication/model-resolution.md) -- how the resolved
  model determines provider selection
- [Incremental Generation Integration Reference](../incremental-generation/integration-reference.md) --
  Git CLI usage for changelog and diff scoping
