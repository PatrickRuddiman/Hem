# Randomize OpenCode Provider Port (#5)

> Harden OpenCode server port selection against TOCTOU races via a retry loop, expand signal-based cleanup to cover `SIGHUP` and unhandled errors, and ensure no orphaned child processes survive abnormal exits.

## Context

Hemline ("hem") is a TypeScript CLI tool (ESM, Node 20+, Vitest) that spawns OpenCode server instances as child processes via `@opencode-ai/sdk`. Two separate servers are started during a typical run: an **auth server** (in `index.ts` via `handleGenerate` and `handleAuth`) and a **generation server** (in `orchestrator.ts` via `createOrchestrator`). These are never alive simultaneously — the auth server is always closed in a `finally` block before the orchestrator is created.

**Key modules involved:**

- **`src/server-utils.ts`** — Contains `findFreePort()` (binds a temp TCP server to port 0, reads the OS-assigned ephemeral port, closes it, returns the port number), and `trackServer()`/`untrackServer()` (single-slot cleanup registration with `process.on("exit")`, `SIGINT`, `SIGTERM` handlers).
- **`src/orchestrator.ts`** — `createOrchestrator()` accepts a `findPort` parameter (defaults to `findFreePort`), calls it once, passes the port to the SDK's `createOpencode()`, and registers cleanup via `trackServer()`. Has error detection for `EADDRINUSE` but no retry logic.
- **`src/index.ts`** — `handleGenerate()` and `handleAuth()` both call `deps.findFreePort()` then `deps.createOpencode({ port })` for the auth server, with cleanup in `finally` blocks. The `Dependencies` interface provides injection points for testing.
- **`tests/unit/server-utils.test.ts`** — Tests for `findFreePort`, `trackServer`/`untrackServer` lifecycle and signal-based cleanup.
- **`tests/unit/orchestrator/`** — 10 test files covering `createOrchestrator`, including `create-orchestrator.test.ts` which tests shutdown and `EADDRINUSE` handling.

**How the SDK works:** `createOpencode({ port })` spawns an `opencode serve --port=N` child process and parses the actual listening URL from stdout. The `server.close()` method calls `proc.kill()` on the child, which is idempotent (safe to call multiple times). The SDK accepts `port: number` but it is unknown whether the `opencode` binary supports `--port=0` for auto-assignment, so the `findFreePort()` pre-discovery approach is the pragmatic choice.

## Why

The current implementation has two concrete problems:

1. **TOCTOU race on port selection.** `findFreePort()` binds to port 0, reads the assigned port, then *closes* the temp server before passing the port to `createOpencode()`. In the gap between closing and the OpenCode child process binding, another process could claim the same port. When this happens, the user sees a confusing `EADDRINUSE` error telling them to "Kill stale OpenCode processes" even though no stale process exists. There is no retry logic anywhere in the chain.

2. **Incomplete signal coverage for cleanup.** Only `exit`, `SIGINT`, and `SIGTERM` are handled. `SIGHUP` (terminal close, SSH disconnect), `uncaughtException`, and `unhandledRejection` are not caught. When the parent Node.js process dies from these events, the spawned `opencode` child process is orphaned, holds its port, and becomes the "stale process" that causes `EADDRINUSE` on the next run. This is the root cause of the issue — orphaned servers accumulate, making port conflicts more likely.

Fixing both issues together makes port selection robust (retry on conflict) and prevents the orphaned-server problem that creates conflicts in the first place (broader cleanup).

## Approach

### 1. Add retry loop to port acquisition

Wrap the `findFreePort()` + `createOpencode()` sequence in a retry loop (3 attempts). On `EADDRINUSE`, re-discover a fresh port and retry. This belongs in `server-utils.ts` as a new exported helper (e.g., `startServerWithRetry`) that encapsulates the pattern, or alternatively as a retry wrapper inside `createOrchestrator`. The existing `findFreePort` function remains unchanged — the retry is at the higher level where both discovery and binding happen together.

The same retry pattern should be applied to the auth server creation in `index.ts` (`handleGenerate` and `handleAuth`). Factor the retry logic so it can be reused in both callsites (orchestrator and auth). The cleanest approach is a utility function in `server-utils.ts` that takes a factory function and returns the result, retrying on port conflicts.

### 2. Expand signal and error handlers for cleanup

In `server-utils.ts`, extend `ensureHandlers()` to also register:
- `SIGHUP` — same pattern as `SIGINT`/`SIGTERM` (call `onExit()`, remove listener, re-raise signal).
- `uncaughtException` — call `onExit()`, then re-throw or exit with code 1 to preserve crash semantics.
- `unhandledRejection` — call `onExit()`, then exit with code 1.

This ensures the `opencode` child process is killed even when the parent exits abnormally. The handler for `uncaughtException`/`unhandledRejection` should be minimal — just call the cleanup function and let the process die. Do not swallow errors or change exit behavior beyond ensuring cleanup runs.

### 3. Keep existing architecture intact

The single-slot `activeCleanup` design is correct — the auth server is always closed before the generation server starts. Do not change this to a multi-slot design. The `trackServer`/`untrackServer` API stays the same. The `Dependencies` interface in `index.ts` and the `findPort` parameter in `createOrchestrator` provide the injection points needed for testing.

### 4. Update tests

Add tests for:
- The retry mechanism (mock `createOpencode` to fail with `EADDRINUSE` on first attempt, succeed on second).
- New signal handlers (`SIGHUP`).
- `uncaughtException`/`unhandledRejection` cleanup behavior.
- Verify existing tests still pass without modification.

Follow the project's existing test patterns: Vitest, `vi.fn()` mocks, `vi.spyOn(process, ...)`, direct `process.emit()` for signal simulation.

## Integration Points

- **`src/server-utils.ts`** — Primary module for changes. New retry utility and expanded signal handlers go here. Exports must remain compatible with existing imports in `index.ts` and `orchestrator.ts`.
- **`src/orchestrator.ts`** — `createOrchestrator()` must use the retry utility instead of calling `findFreePort()` and `factory()` separately. The `findPort` parameter may be absorbed into the retry utility or kept for backward compatibility.
- **`src/index.ts`** — Both `handleGenerate()` and `handleAuth()` auth-server creation blocks must use the retry utility. The `Dependencies` interface may need a new entry if the retry function is injected.
- **`@opencode-ai/sdk`** — The `createOpencode()` function signature (`ServerOptions` with `port?: number`) is a hard constraint. The retry approach must work within this interface.
- **`tests/unit/server-utils.test.ts`** — Existing tests for `findFreePort`, `trackServer`/`untrackServer` must continue to pass. New tests added here for retry logic and expanded signal handling.
- **`tests/unit/orchestrator/create-orchestrator.test.ts`** — Existing `EADDRINUSE` error test may need updating if retry changes the error surface.
- **`tests/unit/cli/_helpers.ts`** — Test helper that mocks `findFreePort` and `createOpencode` — may need updates if the retry utility changes the interface.
- **Vitest** — Test runner (`npm test`). All new tests must follow existing Vitest conventions (`describe`/`it`/`expect`, `vi.fn`, `beforeEach` cleanup).
- **ESM + TypeScript** — All code is compiled ESM targeting Node 20+. Imports use `.js` extensions. Follow existing code style and patterns.

## Tasks

- [x] (P) Add `SIGHUP` handler to `ensureHandlers()` in `src/server-utils.ts`, following the existing `SIGINT`/`SIGTERM` pattern (call `onExit()`, remove listener, re-raise signal). This closes the cleanup gap for terminal disconnects.

- [x] (P) Add `uncaughtException` and `unhandledRejection` handlers to `ensureHandlers()` in `src/server-utils.ts`. These should call `onExit()` to clean up the child process, then exit the process with a non-zero code (or re-throw for `uncaughtException`) to preserve crash semantics. Keep handlers minimal — cleanup only, no error swallowing.

- [x] (P) Create a retry utility function in `src/server-utils.ts` (e.g., `startWithRetry`) that accepts a factory callback (the `findFreePort` + `createOpencode` sequence), attempts it up to 3 times, and retries on `EADDRINUSE`-like errors. Non-port-conflict errors should propagate immediately without retry. Export this function for use in `orchestrator.ts` and `index.ts`.

- [x] (S) Update `createOrchestrator()` in `src/orchestrator.ts` to use the retry utility from `server-utils.ts` instead of calling `findPort()` and `factory()` directly in a single attempt. Preserve the existing `EADDRINUSE` error message enhancement for the case where all retries are exhausted.

- [x] (S) Update `handleGenerate()` and `handleAuth()` in `src/index.ts` to use the retry utility for auth server creation, replacing the current single-attempt `findFreePort()` + `createOpencode()` sequence. Ensure the `Dependencies` interface is updated if needed to support injection of the retry utility for testing.

- [x] (P) Add tests for the `SIGHUP` signal handler in `tests/unit/server-utils.test.ts`, following the existing `SIGINT`/`SIGTERM` test patterns (mock `process.kill`, emit signal, verify cleanup called and signal re-raised).

- [ ] (P) Add tests for `uncaughtException` and `unhandledRejection` cleanup in `tests/unit/server-utils.test.ts`. Verify that tracked cleanup functions are called when these events fire.

- [ ] (P) Add tests for the retry utility in `tests/unit/server-utils.test.ts`. Cover: succeeds on first attempt, succeeds after EADDRINUSE retry, exhausts all retries and throws, non-EADDRINUSE errors propagate immediately.

- [ ] (S) Update orchestrator tests in `tests/unit/orchestrator/create-orchestrator.test.ts` to reflect the retry integration. Verify that `EADDRINUSE` on all retries still produces the enhanced error message.

- [ ] (S) Run `npm test` and `npm run lint` to verify all existing and new tests pass and code style is consistent.

## References

- GitHub issue: https://github.com/PatrickRuddiman/Hem/issues/5
- Node.js `process` signal events: https://nodejs.org/api/process.html#signal-events
- Node.js `net.Server.listen()` port 0 behavior: https://nodejs.org/api/net.html#serverlistenport-host-backlog-callback
- `@opencode-ai/sdk` `createOpencode` — SDK source at `node_modules/@opencode-ai/sdk/dist/server.js`
