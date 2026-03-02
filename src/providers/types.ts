/**
 * Provider abstraction layer type definitions for Hem.
 *
 * Defines the {@link Provider} interface that all LLM provider
 * implementations must satisfy, the {@link ProviderConfig} configuration
 * type, and re-exports of the agent-facing session abstractions from
 * `session.ts` for consumer convenience.
 *
 * Agents interact with the LLM exclusively through `SessionClient` and
 * `SessionTracker` — the provider layer sits above these, responsible for
 * server lifecycle, client creation, tracker creation, and configuration.
 */

import type { SessionClient, SessionTracker, SessionStatus, SseEvent, MessagePart } from "../session.js";
import type { ModelSelection, AgentPermissionConfig } from "../types.js";

// ── Re-exports ───────────────────────────────────────────────────────

export type { SessionClient, SessionTracker, SessionStatus, SseEvent, MessagePart };

// ── Configuration ────────────────────────────────────────────────────

/**
 * Configuration for initializing an LLM provider.
 *
 * Combines model selection, destination path for scoped file permissions,
 * and optional per-agent permission overrides. Provider implementations
 * translate these into provider-specific server or client configuration.
 */
export interface ProviderConfig {
  /** The resolved model to use (provider ID + model ID). */
  model: ModelSelection;

  /**
   * Absolute path to the destination directory for generated documentation.
   * Used by providers that scope file-write permissions to a specific directory.
   */
  destinationPath: string;

  /**
   * Optional per-agent permission overrides.
   * When provided, the provider applies these permission scopes to its
   * underlying session engine. The key is the agent name.
   */
  agentPermissions?: Record<string, AgentPermissionConfig>;

  /**
   * Optional verbose logging callback.
   * Providers should call this for diagnostic output when set.
   */
  verbose?: (msg: string) => void;
}

// ── Provider Interface ───────────────────────────────────────────────

/**
 * Core provider interface that all LLM provider implementations must satisfy.
 *
 * A provider encapsulates the full lifecycle of an LLM backend:
 * initialization (starting a server or establishing a connection),
 * producing a {@link SessionClient} for agent interaction, creating a
 * {@link SessionTracker} for monitoring session completion, and clean
 * shutdown.
 *
 * Agents remain provider-agnostic — they receive `SessionClient` and
 * `SessionTracker` from the provider and never interact with
 * provider-specific APIs directly.
 */
export interface Provider {
  /**
   * Initialize the provider (e.g., start a local server, establish a connection).
   *
   * Must be called before {@link getClient} or {@link createTracker}.
   * Implementations may throw if initialization fails (e.g., port conflict,
   * auth failure, network error).
   *
   * @throws {Error} If the provider fails to initialize.
   */
  initialize(): Promise<void>;

  /**
   * Returns the session client for agent interaction.
   *
   * The returned client satisfies the {@link SessionClient} interface and
   * can be passed directly to agent constructors.
   *
   * @returns The provider's session client.
   * @throws {Error} If called before {@link initialize}.
   */
  getClient(): SessionClient;

  /**
   * Creates a new session tracker for monitoring session completion.
   *
   * Each call returns a fresh {@link SessionTracker} instance. Callers are
   * responsible for calling `stop()` on the returned tracker when done.
   *
   * @returns A new session tracker instance.
   * @throws {Error} If called before {@link initialize}.
   */
  createTracker(): SessionTracker;

  /**
   * Shut down the provider and release all resources.
   *
   * After shutdown, the provider instance must not be reused.
   * Implementations should clean up servers, connections, and timers.
   */
  shutdown(): Promise<void>;

  /**
   * Returns the configuration used to initialize this provider.
   */
  readonly config: ProviderConfig;
}
