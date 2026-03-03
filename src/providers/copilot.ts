/**
 * GitHub Copilot provider implementation for Hem.
 *
 * Wraps the @github/copilot-sdk CopilotClient behind the {@link Provider}
 * interface, bridging the Copilot SDK's event-driven API to Hem's
 * polling-based session tracking.
 *
 * Authentication options (checked in order by the SDK):
 *   1. Logged-in Copilot CLI user (default — no token needed)
 *   2. COPILOT_GITHUB_TOKEN / GH_TOKEN / GITHUB_TOKEN env vars
 */

import { createSessionTracker } from "../session.js";
import type { SessionClient, SessionTracker } from "../session.js";
import type { Provider, ProviderConfig } from "./types.js";
import { CopilotSessionAdapter } from "./copilot-adapter.js";
import type { CopilotClientLike } from "./copilot-adapter.js";

// ── Types ───────────────────────────────────────────────────────────────

/**
 * Factory function type for creating a CopilotClient instance.
 * Accepts an optional GitHub token (used when an env-var token is found).
 * Returns an object with a client and stop method.
 * Overridable in tests.
 */
export type CreateCopilotClientFn = (token?: string) => Promise<{
  client: SessionClient;
  stop: () => Promise<void>;
}>;

/** Environment variable names checked for GitHub token, in priority order. */
const TOKEN_ENV_VARS = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

// ── CopilotProvider ─────────────────────────────────────────────────────

/**
 * Provider implementation backed by the GitHub Copilot SDK.
 *
 * Manages the Copilot client lifecycle: optional token discovery from
 * environment variables, client creation via the SDK, session adapter
 * bridging, and clean shutdown.
 *
 * When no token is found in environment variables the SDK uses the
 * Copilot CLI's own auth state (set up via `gh auth login`), mirroring
 * how the Dispatch project uses the SDK.
 *
 * @example
 * ```ts
 * const provider = new CopilotProvider(config);
 * await provider.initialize();
 * const client = provider.getClient();
 * // ... use client ...
 * await provider.shutdown();
 * ```
 */
export class CopilotProvider implements Provider {
  private _config: ProviderConfig;
  private _client: SessionClient | null = null;
  private _stopFn: (() => Promise<void>) | null = null;
  private _factory: CreateCopilotClientFn;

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
      const adapter = new CopilotSessionAdapter(copilot as unknown as CopilotClientLike, this._config.model.modelID);
      return {
        client: adapter,
        stop: async () => { await copilot.stop(); },
      };
    });
  }

  /** Returns the configuration used to initialize this provider. */
  get config(): ProviderConfig {
    return this._config;
  }

  /**
   * Starts the Copilot client.
   *
   * Checks `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, and `GITHUB_TOKEN` environment
   * variables and passes the token to the SDK when found. When no token is
   * present the SDK uses the Copilot CLI's own auth state — no explicit token
   * is required for users who have run `gh auth login`.
   *
   * Idempotent — subsequent calls are no-ops if already initialized.
   *
   * @throws {Error} If the Copilot client fails to start (e.g. CLI not installed
   *   or not authenticated and no token env var set).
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

  /**
   * Returns the session client for agent interaction.
   *
   * @returns The Copilot session adapter as a SessionClient.
   * @throws {Error} If called before {@link initialize}.
   */
  getClient(): SessionClient {
    if (!this._client) {
      throw new Error(
        "CopilotProvider has not been initialized. Call initialize() first.",
      );
    }
    return this._client;
  }

  /**
   * Creates a new session tracker for monitoring session completion.
   *
   * Delegates to `createSessionTracker()` from session.ts, reusing the
   * existing polling infrastructure.
   *
   * @returns A new session tracker instance.
   * @throws {Error} If called before {@link initialize}.
   */
  createTracker(): SessionTracker {
    if (!this._client) {
      throw new Error(
        "CopilotProvider has not been initialized. Call initialize() first.",
      );
    }
    return createSessionTracker(this._client, {
      verbose: this._config.verbose,
    });
  }

  /**
   * Shuts down the Copilot client and releases all resources.
   *
   * After shutdown, the provider instance must not be reused.
   * No-op if the provider was never initialized or already shut down.
   */
  async shutdown(): Promise<void> {
    if (this._stopFn) {
      await this._stopFn();
      this._client = null;
      this._stopFn = null;
    }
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
