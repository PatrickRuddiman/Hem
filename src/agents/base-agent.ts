/**
 * Abstract base class for all Hem agents.
 *
 * Encapsulates the shared session-creation and auth-error-handling
 * boilerplate that was previously duplicated across every agent.
 * Subclasses store their own `run()` signatures and prompt logic —
 * the base class only provides infrastructure.
 *
 * Design decisions:
 *   - Abstract class (not interface) — the value is shared *implementation*
 *     (session creation with auth-error handling), not just a type contract.
 *   - No abstract `run()` — agents have intentionally different parameter
 *     lists and return types. The base class does not constrain them.
 *   - Low-level session ops (`promptAsync`, `session.abort`, `event.subscribe`)
 *     are accessed via `this.provider.session.*` and `this.provider.event.*`.
 */

import type { Provider } from "../providers/types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Base Agent ──────────────────────────────────────────────────────────

/**
 * Abstract base class providing shared session lifecycle management
 * for all Hem agents.
 *
 * Subclasses receive `provider` via the constructor and use
 * `createSession()` to create new sessions with built-in auth-error
 * detection and handling.
 */
export abstract class BaseAgent {
  constructor(protected provider: Provider) {}

  /**
   * Create a new session with auth-error handling.
   *
   * Encapsulates the session-creation boilerplate:
   *   1. Calls `this.provider.createSession()`.
   *   2. Catches thrown errors and checks for auth expiry.
   *   3. Returns the session ID on success.
   *
   * @param _title - Ignored (kept for call-site compatibility; Dispatch
   *                 pattern has no session titles).
   * @returns The created session's ID.
   * @throws {AuthExpiredError} If the creation fails due to expired auth.
   * @throws {Error} If creation fails for any other reason.
   */
  protected async createSession(_title?: string): Promise<string> {
    try {
      return await this.provider.createSession();
    } catch (err: unknown) {
      if (isAuthExpired(err)) {
        throw new AuthExpiredError("the configured provider", err);
      }
      throw err;
    }
  }
}
