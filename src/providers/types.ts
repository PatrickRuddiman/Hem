/**
 * Provider abstraction layer type definitions for Hem.
 *
 * Defines the {@link Provider} interface that all LLM provider
 * implementations must satisfy, the {@link ProviderConfig} configuration
 * type, and the {@link SseEvent} type used by the SSE relay.
 *
 * Aligns with Dispatch's `ProviderInstance` pattern:
 *   - `createSession()` — create an isolated session, returns session ID
 *   - `prompt(sessionId, text)` — send a prompt and wait for completion
 *   - `cleanup()` — tear down the provider
 *
 * Also exposes low-level `session` and `event` properties for agents that
 * need direct session control (OrganizationAgent, CrossRefAgent, etc.).
 */

import type { ModelSelection, AgentPermissionConfig } from "../types.js";

// ── SSE Event Types ──────────────────────────────────────────────────

/**
 * Minimal SSE event type for broadcast interception.
 * We only need to match `message.part.updated` and `session.created` events.
 */
export interface SseEvent {
  type: string;
  properties: Record<string, unknown>;
}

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

  /**
   * Absolute path to the `.hem/search-index.db` file.
   * When set, the `hem-search` MCP tool is registered and available
   * to doc/org/xref agents for on-demand doc search.
   */
  searchDbPath?: string;
}

// ── Provider Interface ───────────────────────────────────────────────

/**
 * Core provider interface that all LLM provider implementations must satisfy.
 *
 * Aligns with Dispatch's `ProviderInstance` pattern — providers expose
 * `createSession()`, `prompt()`, and `cleanup()` for the common case, plus
 * low-level `session` and `event` properties for agents that need direct
 * session control (e.g., OrganizationAgent's broadcast relay).
 *
 * Providers are constructed and initialized via `static async create()`.
 * Callers receive an already-initialized provider and never call
 * `initialize()` through the interface.
 */
export interface Provider {
  // ── Identity ──────────────────────────────────────────────────────

  /** Human-readable provider name (e.g. "copilot", "opencode"). */
  readonly name: string;

  /**
   * Full model identifier (e.g. "anthropic/claude-sonnet-4"), if known.
   * May be undefined until after the first session is created.
   */
  readonly model?: string;

  // ── Dispatch-compatible high-level methods ─────────────────────────

  /**
   * Create a new isolated session for a single task.
   * Returns an opaque session identifier.
   */
  createSession(): Promise<string>;

  /**
   * Send a prompt to an existing session and wait for the agent to finish.
   * Returns the agent's text response, or null if no response was produced.
   *
   * @param sessionId - The session ID returned by `createSession()`.
   * @param text      - The prompt text to send.
   * @param options   - Optional: `agent` selects the permission profile
   *                    (OpenCode only; ignored by Copilot provider).
   */
  prompt(
    sessionId: string,
    text: string,
    options?: { agent?: string },
  ): Promise<string | null>;

  /**
   * Tear down the provider — stop servers, release resources.
   * Safe to call multiple times.
   */
  cleanup(): Promise<void>;

  // ── Low-level session control ──────────────────────────────────────
  // Used by OrganizationAgent and CrossRefAgent for broadcast relay,
  // fire-and-forget prompts, and session lifecycle management.

  readonly session: {
    /**
     * Fire-and-forget prompt — does not wait for the session to become idle.
     * Used by OrganizationAgent to relay broadcast messages concurrently.
     */
    promptAsync(options: {
      path: { id: string };
      body: {
        parts: Array<{ type: "text"; text: string }>;
        agent?: string;
      };
    }): Promise<{ data?: void; error?: unknown }>;

    /**
     * Abort any in-progress work in the session (best-effort).
     * Called before `delete()` to ensure the session is idle.
     */
    abort(options: {
      path: { id: string };
    }): Promise<{ data?: boolean; error?: unknown }>;

    /**
     * Delete/destroy the session and release its resources.
     */
    delete(options: {
      path: { id: string };
    }): Promise<{ data?: boolean; error?: unknown }>;
  };

  readonly event: {
    /**
     * Subscribe to SSE events from the provider.
     *
     * Returns an async generator that yields events. Callers iterate
     * the stream until they receive a terminal event or break.
     *
     * Used by OrganizationAgent and CrossRefAgent to intercept broadcast
     * tool calls and child session creation events.
     */
    subscribe(options?: Record<string, unknown>): Promise<{
      stream: AsyncGenerator<SseEvent, void, unknown>;
    }>;
  };

  // ── Configuration ─────────────────────────────────────────────────

  /**
   * Returns the configuration used to initialize this provider.
   */
  readonly config: ProviderConfig;
}
