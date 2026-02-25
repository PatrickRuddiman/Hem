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
 *   - `promptAndWait` is NOT included — some agents use `promptAsync`
 *     (fire-and-forget) instead. Each subclass calls it directly.
 */

import { type SessionClient, type SessionTracker } from "../session.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Base Agent ──────────────────────────────────────────────────────────

/**
 * Abstract base class providing shared session lifecycle management
 * for all Hem agents.
 *
 * Subclasses receive `client` and `tracker` via the constructor and
 * use `createSession()` to create new OpenCode sessions with built-in
 * auth-error detection and handling.
 */
export abstract class BaseAgent {
  constructor(
    protected client: SessionClient,
    protected tracker: SessionTracker,
  ) {}

  /**
   * Create a new OpenCode session with auth-error handling.
   *
   * Encapsulates the session-creation boilerplate:
   *   1. Calls `this.client.session.create()` with the given title.
   *   2. Catches thrown errors and checks for auth expiry.
   *   3. Checks the result for error responses and null data.
   *   4. Returns the session ID on success.
   *
   * @param title - The session title (e.g., `"Hem: explore — group-1"`).
   * @returns The created session's ID.
   * @throws {AuthExpiredError} If the creation fails due to expired auth.
   * @throws {Error} If creation fails for any other reason.
   */
  protected async createSession(title: string): Promise<string> {
    let createResult: Awaited<ReturnType<typeof this.client.session.create>>;
    try {
      createResult = await this.client.session.create({
        body: { title },
      });
    } catch (err: unknown) {
      if (isAuthExpired(err)) {
        throw new AuthExpiredError("the configured provider", err);
      }
      throw err;
    }

    if (createResult.error || !createResult.data) {
      if (isAuthExpired(createResult.error)) {
        throw new AuthExpiredError(
          "the configured provider",
          createResult.error,
        );
      }
      throw new Error(
        `Failed to create session: ${String(createResult.error ?? "unknown error")}`,
      );
    }

    return createResult.data.id;
  }
}
