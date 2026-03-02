/**
 * GitHub Copilot provider implementation for Hem.
 *
 * Wraps the @github/copilot-sdk CopilotClient behind the {@link Provider}
 * interface, bridging the Copilot SDK's event-driven API to Hem's
 * polling-based session tracking.
 */

import { createSessionTracker } from "../session.js";
import type { SessionClient, SessionTracker } from "../session.js";
import type { Provider, ProviderConfig } from "./types.js";

// ── Types ───────────────────────────────────────────────────────────────

/**
 * Factory function type for creating a CopilotClient instance.
 * Accepts a GitHub token and returns an object with a client and stop method.
 * Overridable in tests.
 */
export type CreateCopilotClientFn = (token: string) => Promise<{
  client: SessionClient;
  stop: () => Promise<void>;
}>;

/** Environment variable names checked for GitHub token, in priority order. */
const TOKEN_ENV_VARS = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

// ── CopilotProvider ─────────────────────────────────────────────────────

/**
 * Provider implementation backed by the GitHub Copilot SDK.
 *
 * Manages the Copilot client lifecycle: token discovery from environment
 * variables, client creation via the SDK, session adapter bridging, and
 * clean shutdown.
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
    this._factory = factory ?? CopilotProvider._defaultFactory;
  }

  /** Returns the configuration used to initialize this provider. */
  get config(): ProviderConfig {
    return this._config;
  }

  /**
   * Discovers a GitHub token from environment variables and creates the
   * Copilot client.
   *
   * Checks `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, and `GITHUB_TOKEN` in
   * that order. Throws if no token is found.
   *
   * Idempotent — subsequent calls are no-ops if already initialized.
   *
   * @throws {Error} If no GitHub token is available in the environment.
   * @throws {Error} If the Copilot client fails to start.
   */
  async initialize(): Promise<void> {
    if (this._client) return;

    const token = CopilotProvider._findToken();
    if (!token) {
      throw new Error(
        "No GitHub token found. Set COPILOT_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN environment variable.",
      );
    }

    try {
      const { client, stop } = await this._factory(token);
      this._client = client;
      this._stopFn = stop;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to start Copilot client: ${message}\n` +
          `  Ensure the copilot CLI is installed and your GitHub token is valid.\n` +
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
   * @internal
   */
  static _findToken(): string | undefined {
    for (const envVar of TOKEN_ENV_VARS) {
      const value = process.env[envVar];
      if (value) return value;
    }
    return undefined;
  }

  /**
   * Default factory that creates a real CopilotClient from the SDK.
   * @internal
   */
  private static async _defaultFactory(_token: string): Promise<{
    client: SessionClient;
    stop: () => Promise<void>;
  }> {
    // Dynamic import to avoid loading the SDK at module level
    const { CopilotClient } = await import("@github/copilot-sdk");
    const copilot = new CopilotClient();
    // The real adapter implementation will go here
    // For now this is a placeholder — the CopilotSessionAdapter will wrap the client
    throw new Error("Default Copilot factory not yet implemented — use a test factory override.");
  }
}
