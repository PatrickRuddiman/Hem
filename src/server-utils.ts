/**
 * Server lifecycle utilities for Hem.
 *
 * Provides:
 *   - `findFreePort()` — discovers an available TCP port to avoid conflicts
 *     with stale OpenCode server processes from previous runs.
 *   - `trackServer()` / `untrackServer()` — registers the active server's
 *     `close()` function for automatic cleanup on process exit or signal
 *     (SIGINT, SIGTERM, SIGHUP, uncaughtException, unhandledRejection),
 *     preventing zombie child processes.
 */

import { createServer } from "node:net";

// ── Free port discovery ─────────────────────────────────────────────

/**
 * Find a free TCP port on 127.0.0.1.
 *
 * Binds a temporary server to port 0 (letting the OS assign an ephemeral
 * port), reads the assigned port, then closes the server. This avoids
 * the SDK's default port 4096 which may be held by a stale process.
 */
export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr === null || typeof addr === "string") {
        srv.close(() =>
          reject(new Error("Failed to determine port from server address")),
        );
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

// ── Server process cleanup ──────────────────────────────────────────
//
// Only one OpenCode server is active at a time (the auth server is closed
// before the generation server starts), so a single `activeCleanup` slot
// is sufficient.

let activeCleanup: (() => void) | null = null;
let handlersRegistered = false;

function onExit(): void {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
}

function onSignal(signal: NodeJS.Signals): void {
  onExit();
  // Re-raise the signal so the process exits with the correct code.
  // We must remove our listener first to avoid infinite recursion.
  process.removeAllListeners(signal);
  process.kill(process.pid, signal);
}

function ensureHandlers(): void {
  if (handlersRegistered) return;
  handlersRegistered = true;
  process.on("exit", onExit);
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  process.on("SIGHUP", () => onSignal("SIGHUP"));
  process.on("uncaughtException", () => {
    onExit();
    process.exit(1);
  });
  process.on("unhandledRejection", () => {
    onExit();
    process.exit(1);
  });
}

/**
 * Register a server's `close()` function for automatic cleanup on
 * process exit, signal (SIGINT, SIGTERM, SIGHUP), uncaughtException, or
 * unhandledRejection.
 *
 * Call this immediately after `createOpencode()` resolves.
 * Replaces any previously tracked server.
 */
export function trackServer(closeFn: () => void): void {
  ensureHandlers();
  activeCleanup = closeFn;
}

/**
 * Clear the tracked server cleanup function.
 *
 * Call this after `server.close()` in a `finally` block to prevent
 * double-close on normal shutdown.
 */
export function untrackServer(): void {
  activeCleanup = null;
}

// ── Retry utility for port acquisition ──────────────────────────────

/** Default number of retry attempts for port acquisition. */
const DEFAULT_MAX_ATTEMPTS = 3;

/** Regex to detect port-conflict errors worth retrying. */
const PORT_CONFLICT_RE = /EADDRINUSE|port.*in use|already.*listening/i;

/**
 * Attempt a `findFreePort` + server-creation sequence with automatic retry
 * on port-conflict errors (`EADDRINUSE` and similar).
 *
 * Calls `factory()` up to `maxAttempts` times. If the factory throws an
 * error whose message matches a port-conflict pattern, the error is
 * swallowed and the next attempt proceeds. Non-port-conflict errors
 * propagate immediately without further retries.
 *
 * The factory callback is responsible for calling `findFreePort()` and
 * passing the result to `createOpencode()` (or equivalent). This keeps
 * the retry logic decoupled from any specific server-creation API.
 *
 * @param factory     - Async callback that discovers a port and creates
 *                      the server. Called once per attempt.
 * @param maxAttempts - Maximum number of attempts (default 3).
 * @returns The value returned by a successful `factory()` call.
 * @throws The last port-conflict error if all attempts are exhausted,
 *         or any non-port-conflict error immediately.
 */
export async function startWithRetry<T>(
  factory: () => Promise<T>,
  maxAttempts: number = DEFAULT_MAX_ATTEMPTS,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await factory();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (!PORT_CONFLICT_RE.test(message)) {
        throw error;
      }
      lastError = error;
      // Port conflict — retry with a fresh port on next iteration
    }
  }
  throw lastError;
}
