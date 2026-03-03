/**
 * GitHub Copilot provider implementation for Hem.
 *
 * Wraps the @github/copilot-sdk CopilotClient behind the {@link Provider}
 * interface. Inlines all session-management logic (previously in
 * CopilotSessionAdapter) directly into the provider class.
 *
 * Aligns with Dispatch's ProviderInstance pattern:
 *   - `createSession()` — creates a Copilot session, returns its ID
 *   - `prompt(sessionId, text)` — sends a prompt and waits for session.idle
 *   - `cleanup()` — destroys all sessions and stops the client
 *
 * Also exposes low-level `session` and `event` properties for agents
 * that need fire-and-forget prompting or SSE event monitoring.
 *
 * Authentication options (checked in order by the SDK):
 *   1. COPILOT_GITHUB_TOKEN / GH_TOKEN / GITHUB_TOKEN env vars
 *   2. Logged-in Copilot CLI user (default — no token needed)
 */

import type { Provider, ProviderConfig, SseEvent } from "./types.js";

// ── Copilot SDK Interfaces ──────────────────────────────────────────────

/**
 * Minimal interface for a Copilot session, matching the subset of
 * `CopilotSession` from `@github/copilot-sdk` used by the provider.
 */
export interface CopilotSessionLike {
  sessionId: string;
  send(options: { prompt: string }): Promise<string>;
  abort(): Promise<void>;
  destroy(): Promise<void>;
  getMessages(): Promise<Array<{ type: string; data?: { content?: string } }>>;
  on(eventType: string, handler: (...args: unknown[]) => void): () => void;
}

/**
 * Minimal interface for a Copilot client, matching the subset of
 * `CopilotClient` from `@github/copilot-sdk` used by the provider.
 */
export interface CopilotClientLike {
  createSession(config?: {
    model?: string;
    onPermissionRequest?: (request: { allow(): void; deny(): void }) => void;
  }): Promise<CopilotSessionLike>;
  deleteSession(sessionId: string): Promise<void>;
  on(eventType: string, handler: (...args: unknown[]) => void): () => void;
}

// ── Types ───────────────────────────────────────────────────────────────

/**
 * Factory function type for creating a CopilotClient instance.
 * Accepts an optional GitHub token (used when an env-var token is found).
 * Returns an object with a client and stop method.
 * Overridable in tests.
 */
export type CreateCopilotClientFn = (token?: string) => Promise<{
  client: CopilotClientLike;
  stop: () => Promise<void>;
}>;

/** Environment variable names checked for GitHub token, in priority order. */
const TOKEN_ENV_VARS = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

// ── CopilotProvider ─────────────────────────────────────────────────────

/**
 * Provider implementation backed by the GitHub Copilot SDK.
 *
 * Manages the Copilot client lifecycle: optional token discovery from
 * environment variables, client creation via the SDK, session management,
 * and clean shutdown.
 *
 * When no token is found in environment variables the SDK uses the
 * Copilot CLI's own auth state (set up via `gh auth login`).
 *
 * @example
 * ```ts
 * const provider = await CopilotProvider.create(config);
 * const sessionId = await provider.createSession();
 * const result = await provider.prompt(sessionId, "Explain this code");
 * await provider.cleanup();
 * ```
 */
export class CopilotProvider implements Provider {
  private _config: ProviderConfig;
  private _client: CopilotClientLike | null = null;
  private _stopFn: (() => Promise<void>) | null = null;
  private _factory: CreateCopilotClientFn;
  private _sessions: Map<string, CopilotSessionLike> = new Map();
  private _modelValue: string | undefined;
  private _modelDetected = false;

  /** Low-level session operations (implementing Provider interface). */
  readonly session: Provider["session"];
  /** SSE event subscription (implementing Provider interface). */
  readonly event: Provider["event"];

  /**
   * Creates a new Copilot provider.
   *
   * @param config  - Provider configuration (model, destination, permissions).
   * @param factory - Optional client factory override for testing.
   */
  constructor(
    config: ProviderConfig,
    factory?: CreateCopilotClientFn,
  ) {
    this._config = config;
    this._factory = factory ?? (async (token?: string) => {
      const { CopilotClient } = await import("@github/copilot-sdk");
      const copilot = new CopilotClient(token ? { githubToken: token } : {});
      await copilot.start();
      return {
        client: copilot as unknown as CopilotClientLike,
        stop: async () => { await copilot.stop(); },
      };
    });

    // Initialize session and event using closures over `this`.
    // These fields are initialized here (not lazily) so agents can store
    // references to them without worrying about initialization order.
    const self = this;

    this.session = {
      async promptAsync(options) {
        const copilotSession = self._sessions.get(options.path.id);
        if (!copilotSession) return { error: "Session not found" };
        const text = options.body.parts.map((p) => p.text).join("\n");
        try {
          // Fire-and-forget: send() returns when the request is accepted,
          // before the response is generated. Completion is tracked separately
          // via session.idle events (in prompt()) or not at all (relay).
          await copilotSession.send({ prompt: text });
          return { data: undefined };
        } catch (error: unknown) {
          return { error };
        }
      },

      async abort(options) {
        const copilotSession = self._sessions.get(options.path.id);
        if (!copilotSession) return { data: false };
        try {
          await copilotSession.abort();
          return { data: true };
        } catch (error: unknown) {
          return { error };
        }
      },

      async delete(options) {
        const copilotSession = self._sessions.get(options.path.id);
        if (!copilotSession) return { data: false };
        try {
          await copilotSession.destroy();
          if (self._client) {
            await self._client.deleteSession(options.path.id);
          }
          self._sessions.delete(options.path.id);
          return { data: true };
        } catch (error: unknown) {
          return { error };
        }
      },
    };

    this.event = {
      async subscribe() {
        if (!self._client) {
          throw new Error("CopilotProvider not initialized. Call initialize() first.");
        }
        const eventQueue: SseEvent[] = [];
        let waiting: ((value: void) => void) | null = null;

        // Subscribe to session lifecycle events from the Copilot client.
        // Yields `session.created` events to agents that monitor child sessions.
        const unsubscribe = self._client.on("session.created", (...args: unknown[]) => {
          const event = args[0] as { sessionId?: string } | undefined;
          if (event?.sessionId) {
            eventQueue.push({
              type: "session.created",
              properties: {
                session: { id: event.sessionId, parentID: undefined },
              },
            });
            waiting?.();
            waiting = null;
          }
        });

        const stream: AsyncGenerator<SseEvent, void, unknown> = (async function* () {
          try {
            while (true) {
              while (eventQueue.length > 0) {
                yield eventQueue.shift()!;
              }
              await new Promise<void>((resolve) => {
                waiting = resolve;
              });
            }
          } finally {
            unsubscribe();
          }
        })();

        return { stream };
      },
    };
  }

  // ── Identity ───────────────────────────────────────────────────────

  get name(): string { return "copilot"; }
  get model(): string | undefined { return this._modelValue; }
  get config(): ProviderConfig { return this._config; }

  // ── Static factory ─────────────────────────────────────────────────

  /**
   * Creates and initializes a CopilotProvider.
   * Mirrors Dispatch's `boot()` pattern — callers receive a ready-to-use
   * provider without calling `initialize()` separately.
   */
  static async create(
    config: ProviderConfig,
    factory?: CreateCopilotClientFn,
  ): Promise<CopilotProvider> {
    const provider = new CopilotProvider(config, factory);
    await provider.initialize();
    return provider;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────

  /**
   * Starts the Copilot client.
   *
   * Checks `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, and `GITHUB_TOKEN` environment
   * variables and passes the token to the SDK when found. When no token is
   * present the SDK uses the Copilot CLI's own auth state.
   *
   * Idempotent — subsequent calls are no-ops if already initialized.
   *
   * @throws {Error} If the Copilot client fails to start.
   */
  async initialize(): Promise<void> {
    if (this._client) return;

    const token = CopilotProvider._findToken();

    try {
      const { client, stop } = await this._factory(token);
      this._client = client;
      this._stopFn = stop;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to start Copilot client: ${message}\n` +
          `  Ensure the Copilot CLI is installed and authenticated.\n` +
          `  Run \`gh auth login\` or set the COPILOT_GITHUB_TOKEN environment variable.\n` +
          `  Run with --verbose for detailed logs.`,
      );
    }
  }

  // ── Provider interface methods ─────────────────────────────────────

  /**
   * Create a new Copilot session.
   *
   * Uses `approveAll` from the Copilot SDK for automatic permission approval.
   * Detects the active model on the first session (best-effort, once only).
   *
   * @returns The session ID.
   * @throws {Error} If the provider is not initialized.
   */
  async createSession(): Promise<string> {
    if (!this._client) {
      throw new Error("CopilotProvider not initialized. Call initialize() first.");
    }

    const modelId =
      this._config.model.modelID !== "default"
        ? this._config.model.modelID
        : undefined;

    // Automatically approve all permission requests (mirrors Dispatch's approveAll).
    const onPermissionRequest = (req: { allow(): void; deny(): void }) => req.allow();

    const copilotSession = await this._client.createSession({
      ...(modelId ? { model: modelId } : {}),
      onPermissionRequest,
    });

    this._sessions.set(copilotSession.sessionId, copilotSession);

    // Detect the actual default model from the first session (best-effort).
    if (!this._modelDetected) {
      this._modelDetected = true;
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await (copilotSession as any).rpc?.model.getCurrent();
        if (result?.modelId) {
          this._modelValue = result.modelId;
        }
      } catch {
        // Best-effort — not fatal if model detection fails
      }
    }

    return copilotSession.sessionId;
  }

  /**
   * Send a prompt to a Copilot session and wait for the response.
   *
   * Flow:
   *   1. `session.send()` — fires the prompt (returns when request is accepted)
   *   2. Wait for `session.idle` or `session.error` event
   *   3. `session.getMessages()` — fetch the completed response
   *   4. Return the last `assistant.message` content, or null
   *
   * @param sessionId - The session ID returned by `createSession()`.
   * @param text      - The prompt text.
   * @param _options  - Ignored (Copilot has no per-agent permission profiles).
   */
  async prompt(
    sessionId: string,
    text: string,
    _options?: { agent?: string },
  ): Promise<string | null> {
    const copilotSession = this._sessions.get(sessionId);
    if (!copilotSession) {
      throw new Error(`Copilot session ${sessionId} not found`);
    }

    // 1. Fire the prompt
    await copilotSession.send({ prompt: text });

    // 2. Wait for completion
    await new Promise<void>((resolve, reject) => {
      const unsubIdle = copilotSession.on("session.idle", () => {
        unsubIdle();
        unsubErr();
        resolve();
      });

      const unsubErr = copilotSession.on("session.error", (event: unknown) => {
        unsubIdle();
        unsubErr();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const msg = (event as any)?.data?.message ?? "unknown error";
        reject(new Error(`Copilot session error: ${msg}`));
      });
    });

    // 3. Fetch messages and return the last assistant text
    const events = await copilotSession.getMessages();
    const last = [...events]
      .reverse()
      .find((e) => e.type === "assistant.message");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (last as any)?.data?.content ?? null;
  }

  /**
   * Shuts down the Copilot client and releases all resources.
   *
   * Destroys all active sessions, then stops the Copilot client.
   * After cleanup, the provider instance must not be reused.
   * No-op if the provider was never initialized or already shut down.
   */
  async cleanup(): Promise<void> {
    const destroyOps = [...this._sessions.values()].map((s) =>
      s.destroy().catch(() => {}),
    );
    await Promise.all(destroyOps);
    this._sessions.clear();

    if (this._stopFn) {
      await this._stopFn();
      this._client = null;
      this._stopFn = null;
    }
  }

  /**
   * Alias for `cleanup()` — kept for backward compatibility with callers
   * that use the old `shutdown()` name.
   */
  async shutdown(): Promise<void> {
    return this.cleanup();
  }

  /**
   * Discovers a GitHub token from well-known environment variables.
   *
   * Returns `undefined` when no token is set — the SDK will then use the
   * Copilot CLI's own auth state instead.
   *
   * @internal
   */
  static _findToken(): string | undefined {
    for (const envVar of TOKEN_ENV_VARS) {
      const value = process.env[envVar];
      if (value) return value;
    }
    return undefined;
  }
}
