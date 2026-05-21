/**
 * GitHub Copilot provider implementation for Hem.
 *
 * Wraps the @github/copilot-sdk CopilotClient behind the {@link Provider}
 * interface. Provides full feature parity with OpenCodeProvider:
 *   - MCP server registration (hem-broadcast) per session
 *   - Per-agent permission profiles (mapped from agent name to Copilot SDK permissions)
 *   - Broadcast tool interception via `onPreToolUse` hook → normalized SSE events
 *   - Terminable SSE event stream via central emitter pattern
 *   - Verbose logging throughout
 *
 * Aligns with Dispatch's ProviderInstance pattern:
 *   - `createSession()` — creates a Copilot session with full MCP + permission config
 *   - `prompt(sessionId, text, { agent })` — sets agent context, sends prompt, waits for idle
 *   - `cleanup()` — destroys all sessions, terminates SSE generators, stops the client
 *
 * Authentication options (checked in order by the SDK):
 *   1. COPILOT_GITHUB_TOKEN / GH_TOKEN / GITHUB_TOKEN env vars
 *   2. Logged-in Copilot CLI user (default — no token needed)
 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionEvent, SessionEventPayload } from "@github/copilot-sdk";
import type { Provider, ProviderConfig, SseEvent } from "./types.js";

// ── Bash command allowlists ─────────────────────────────────────────────

/**
 * Base commands allowed in read-only bash mode.
 * Mirrors the READ_ONLY_BASH config in OpenCodeProvider.
 */
const READ_ONLY_CMDS = new Set([
  "cat", "head", "tail", "grep", "find", "ls",
  "wc", "file", "tree", "du",
]);

/**
 * Filesystem-setup commands writing agents are allowed to run. Mirrors
 * WRITING_AGENT_BASH in OpenCodeProvider. These are needed so agents can
 * create their per-group output subfolder without falling back to writing
 * throwaway scripts.
 */
const WRITING_AGENT_CMDS = new Set([
  ...READ_ONLY_CMDS,
  "mkdir", "rmdir", "touch", "echo", "mv", "cp",
]);

/**
 * Check whether a shell command is read-only (safe to run without write access).
 * Matches READ_ONLY_BASH from OpenCodeProvider:
 *   cat/head/tail/grep/find/ls/wc/file/tree/du → allow
 *   git status / git diff → allow (other git subcommands → deny)
 *   rm → allow only for ORG agents
 *   * → deny
 */
function isReadOnlyCommand(cmd: string): boolean {
  const parts = cmd.trim().split(/\s+/);
  const base = parts[0] ?? "";
  if (READ_ONLY_CMDS.has(base)) return true;
  if (base === "git") {
    const sub = parts[1] ?? "";
    return sub === "status" || sub === "diff";
  }
  return false;
}

/**
 * Check whether a shell command is allowed for writing agents. Includes
 * the read-only set plus filesystem-setup commands (mkdir, touch, etc.).
 */
function isWritingAgentCommand(cmd: string): boolean {
  if (isReadOnlyCommand(cmd)) return true;
  const base = cmd.trim().split(/\s+/)[0] ?? "";
  return WRITING_AGENT_CMDS.has(base);
}

/**
 * Writing agents that are allowed to mkdir / touch / mv / cp for
 * scaffolding their per-group output subfolder. Matches the OpenCode
 * `writingAgentPermission` / `orgAgentPermission` list.
 */
const WRITING_AGENTS: ReadonlySet<string> = new Set([
  "hem-doc",
  "hem-arch",
  "hem-index",
  "hem-org",
  "hem-xref",
]);

// ── Copilot SDK Interfaces ──────────────────────────────────────────────

/** Permission request kind from the Copilot SDK. */
type PermissionKind =
  | "shell"
  | "write"
  | "mcp"
  | "read"
  | "url"
  | "custom-tool"
  | "memory"
  | "hook";

/**
 * Minimal permission request shape.
 *
 * Mirrors the discriminated union from `@github/copilot-sdk` (defined in
 * `generated/session-events.d.ts` as `PermissionRequest*`). The 0.3.0 SDK
 * carries the shell command text in `fullCommandText` (not `command`); the
 * old singular `command` field never existed in the published types, so
 * agents were silently rejected for every `mkdir`/`touch` they tried.
 */
interface PermissionRequest {
  kind: PermissionKind;
  /** Present on `kind: "shell"` — the full shell command text. */
  fullCommandText?: string;
  [key: string]: unknown;
}

/**
 * Minimal permission result returned to the SDK.
 *
 * Mirrors the subset of `PermissionDecision` from `@github/copilot-sdk`
 * we actually emit: a one-shot approval or a reject. The SDK changed
 * these literals in 0.3.0 (`approved` → `approve-once`,
 * `denied-by-rules` → `reject`); anything else round-trips as
 * `no-result`, which silently blocks tool calls.
 */
type PermissionResult =
  | { kind: "approve-once" }
  | { kind: "reject"; feedback?: string };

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
    workingDirectory?: string;
    onPermissionRequest?: (
      request: PermissionRequest,
      ctx: { sessionId: string },
    ) => PermissionResult | Promise<PermissionResult>;
    mcpServers?: Record<string, {
      type?: string;
      command?: string;
      args?: string[];
      tools?: string[];
    }>;
    hooks?: {
      onPreToolUse?: (
        input: { toolName: string; toolArgs: unknown },
        ctx: { sessionId: string },
      ) => Promise<{ permissionDecision?: string } | void> | void;
    };
    /** Disable persistent infinite-session workspace; hem sessions are single-shot. */
    infiniteSessions?: { enabled: boolean };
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

/** Mutable per-session agent context. Closes over permission handler. */
interface AgentContext {
  name: string | undefined;
}

/** Environment variable names checked for GitHub token, in priority order. */
const TOKEN_ENV_VARS = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

/** Resolve the broadcast MCP server path relative to this compiled module. */
function resolveBroadcastMcpPath(): string {
  const thisDir = dirname(fileURLToPath(import.meta.url));
  return join(thisDir, "..", "broadcast-mcp.js");
}

// ── Permission helpers ──────────────────────────────────────────────────

/**
 * Determine whether an agent name is allowed to perform write (edit) operations.
 * Mirrors the `edit` field in OpenCodeProvider's per-agent permission profiles.
 */
function agentAllowsEdit(agentName: string): boolean {
  // Agents that deny edit: hem-explore, hem-group, and any unknown agent (default-deny)
  return agentName === "hem-doc" ||
    agentName === "hem-arch" ||
    agentName === "hem-index" ||
    agentName === "hem-org" ||
    agentName === "hem-xref";
}

/**
 * Determine whether a shell command is allowed for the given agent.
 * Mirrors the `bash` field in OpenCodeProvider's per-agent permission profiles.
 */
function agentAllowsShell(agentName: string, command: string): boolean {
  // hem-group uses READ_ONLY_BASH too (bash is explicitly read-only, not "deny")
  if (isReadOnlyCommand(command)) return true;
  // Writing agents (hem-doc / hem-arch / hem-index / hem-org / hem-xref)
  // also need mkdir/touch/mv/cp/echo/rmdir to scaffold their output folder.
  if (WRITING_AGENTS.has(agentName) && isWritingAgentCommand(command)) return true;
  // hem-org additionally allows rm (mirrors ORG_AGENT_BASH)
  if (agentName === "hem-org" && command.trim().split(/\s+/)[0] === "rm") return true;
  return false;
}

/**
 * Determine whether an agent is allowed to fetch URLs (webfetch).
 * Mirrors the `webfetch` field in OpenCodeProvider's per-agent permission profiles.
 */
function agentAllowsWebfetch(agentName: string): boolean {
  // hem-group denies webfetch; all others allow it
  return agentName !== "hem-group";
}

// ── CopilotProvider ─────────────────────────────────────────────────────

/**
 * Provider implementation backed by the GitHub Copilot SDK.
 *
 * Provides full feature parity with OpenCodeProvider:
 *   - MCP server: hem-broadcast registered on every session
 *   - Per-agent permissions: mapped from agent name via onPermissionRequest
 *   - Broadcast relay: onPreToolUse hook emits normalized message.part.updated events
 *   - SSE events: central emitter with terminable generators
 *   - Verbose logging throughout
 *
 * When no token is found in environment variables the SDK uses the
 * Copilot CLI's own auth state (set up via `gh auth login`).
 *
 * @example
 * ```ts
 * const provider = await CopilotProvider.create(config);
 * const sessionId = await provider.createSession();
 * const result = await provider.prompt(sessionId, "Explain this code", { agent: "hem-doc" });
 * await provider.cleanup();
 * ```
 */
export class CopilotProvider implements Provider {
  private _config: ProviderConfig;
  private _client: CopilotClientLike | null = null;
  private _stopFn: (() => Promise<void>) | null = null;
  private _factory: CreateCopilotClientFn;
  private _sessions: Map<string, CopilotSessionLike> = new Map();
  private _sessionMeta: Map<string, { agentContext: AgentContext }> = new Map();


  // ── Central SSE event emitter ──────────────────────────────────────
  private _eventHandlers: Set<(event: SseEvent) => void> = new Set();
  private _sseCleanupHandlers: Set<() => void> = new Set();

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
      const copilot = new CopilotClient(token ? { gitHubToken: token } : {});
      await copilot.start();
      return {
        client: copilot as unknown as CopilotClientLike,
        stop: async () => { await copilot.stop(); },
      };
    });

    const self = this;

    this.session = {
      async promptAsync(options) {
        // Set agent context before sending so the permission handler is primed
        const meta = self._sessionMeta.get(options.path.id);
        if (meta && options.body.agent && !meta.agentContext.name) {
          meta.agentContext.name = options.body.agent;
        }

        const copilotSession = self._sessions.get(options.path.id);
        if (!copilotSession) return { error: "Session not found" };
        const text = options.body.parts.map((p) => p.text).join("\n");
        try {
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
          self._sessionMeta.delete(options.path.id);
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
        let stopped = false;

        const handler = (event: SseEvent): void => {
          eventQueue.push(event);
          waiting?.();
          waiting = null;
        };

        const cleanupFn = (): void => {
          stopped = true;
          self._eventHandlers.delete(handler);
          waiting?.();
          waiting = null;
        };

        self._eventHandlers.add(handler);
        self._sseCleanupHandlers.add(cleanupFn);

        const stream: AsyncGenerator<SseEvent, void, unknown> = (async function* () {
          try {
            while (!stopped) {
              while (eventQueue.length > 0) {
                yield eventQueue.shift()!;
              }
              if (stopped) break;
              await new Promise<void>((resolve) => {
                waiting = resolve;
              });
            }
          } finally {
            self._sseCleanupHandlers.delete(cleanupFn);
            self._eventHandlers.delete(handler);
          }
        })();

        return { stream };
      },
    };
  }

  // ── Identity ───────────────────────────────────────────────────────

  get name(): string { return "copilot"; }
  /**
   * The full model identifier in `github-copilot/{modelID}` form, derived
   * directly from the provider configuration. Returns `undefined` when the
   * user selected `"default"` because in that case the actual model is
   * chosen by the GitHub Copilot service at request time and is not
   * statically known here.
   */
  get model(): string | undefined {
    const modelID = this._config.model.modelID;
    if (modelID === "default") return undefined;
    return `github-copilot/${modelID}`;
  }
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

  // ── Private helpers ─────────────────────────────────────────────────

  /** Fan out an SSE event to all active subscribers. */
  private _emit(event: SseEvent): void {
    for (const handler of this._eventHandlers) {
      handler(event);
    }
  }

  /**
   * Build a Copilot SDK permission handler that enforces the OpenCode-equivalent
   * permission profile for the given agent context.
   *
   * Defaults to approve-all when `agentContext.name` is not yet set (i.e., before
   * the first `prompt()` call). In practice, all tool calls arrive after the
   * prompt, so the agent name is always set before any permission request.
   */
  private _buildPermissionHandler(
    agentContext: AgentContext,
  ): (request: PermissionRequest, ctx: { sessionId: string }) => PermissionResult {
    return (request) => {
      const agent = agentContext.name;

      // No agent context yet — default to approve-all.
      if (!agent) {
        return { kind: "approve-once" };
      }

      switch (request.kind) {
        case "write":
          return agentAllowsEdit(agent)
            ? { kind: "approve-once" }
            : { kind: "reject" };

        case "shell": {
          const cmd = (request.fullCommandText as string | undefined) ?? "";
          return agentAllowsShell(agent, cmd)
            ? { kind: "approve-once" }
            : { kind: "reject" };
        }

        case "memory":
        case "hook":
          // Both are SDK-internal mechanisms (agent self-memory and
          // pre/post-tool-use hook permissions). Approve so the agent can
          // run its own lifecycle plumbing — the per-tool permissions
          // above are what gate user-visible side effects.
          return { kind: "approve-once" };

        case "url":
          return agentAllowsWebfetch(agent)
            ? { kind: "approve-once" }
            : { kind: "reject" };

        case "mcp":
        case "read":
        case "custom-tool":
          // Always allow MCP (broadcast), read-only access, and custom tools.
          return { kind: "approve-once" };

        default:
          return { kind: "reject" };
      }
    };
  }

  /**
   * Build the full session config for a new Copilot session.
   *
   * Includes:
   *   - MCP server: hem-broadcast (mirrors OpenCodeProvider's MCP config)
   *   - onPermissionRequest: agent-aware permission handler
   *   - hooks.onPreToolUse: intercepts broadcast tool calls → emits normalized SSE
   *   - workingDirectory: scoped to destination path
   */
  private _buildSessionConfig(agentContext: AgentContext): Parameters<CopilotClientLike["createSession"]>[0] {
    const broadcastMcpPath = resolveBroadcastMcpPath();
    const modelId =
      this._config.model.modelID !== "default"
        ? this._config.model.modelID
        : undefined;

    return {
      ...(modelId ? { model: modelId } : {}),
      workingDirectory: this._config.destinationPath,
      // Disable infinite-session persistence: hem sessions are single-shot
      // doc-generation runs, not resumable chats. With the SDK default
      // (enabled: true) every tool-use event gets written to a workspace
      // log on disk; the on-disk schema requires `ephemeral: true` on
      // certain event types (e.g. `session.idle`), and any mismatch leaves
      // a "Session file is corrupted" file in VS Code's Copilot session
      // picker. Disabling also avoids the persist round-trip on every
      // tool call, which is dead weight for our use case.
      infiniteSessions: { enabled: false },
      mcpServers: {
        "hem-broadcast": {
          type: "local",
          command: "node",
          args: [broadcastMcpPath],
          tools: ["*"],
        },
      },
      onPermissionRequest: this._buildPermissionHandler(agentContext),
      hooks: {
        onPreToolUse: async (
          { toolName, toolArgs }: { toolName: string; toolArgs: unknown },
          { sessionId }: { sessionId: string },
        ) => {
          // Intercept broadcast tool calls and emit a normalized SSE event.
          // Mirrors OpenCode's message.part.updated SSE event for broadcast detection
          // in OrganizationAgent and CrossRefAgent.
          // NOTE: Copilot CLI passes plain MCP tool names (e.g. "broadcast"), not the
          // "{server}_{tool}" format OpenCode uses in SSE events.
          if (toolName === "broadcast") {
            const message = (toolArgs as Record<string, unknown> | undefined)?.message as string | undefined;
            if (message) {
              this._emit({
                type: "message.part.updated",
                properties: {
                  part: {
                    type: "tool",
                    sessionID: sessionId,
                    tool: "hem-broadcast_broadcast",
                    state: { status: "running", input: { message } },
                  },
                },
              });
            }
          }
        },
      },
    };
  }

  // ── Lifecycle ──────────────────────────────────────────────────────

  /**
   * Starts the Copilot client.
   *
   * Checks `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, and `GITHUB_TOKEN` environment
   * variables and passes the token to the SDK when found. When no token is
   * present the SDK uses the Copilot CLI's own auth state.
   *
   * Registers the client-level `session.created` listener once (used by agents
   * that monitor child session creation via the SSE event stream).
   *
   * Idempotent — subsequent calls are no-ops if already initialized.
   *
   * @throws {Error} If the Copilot client fails to start.
   */
  async initialize(): Promise<void> {
    if (this._client) return;

    const token = CopilotProvider._findToken();
    if (this._config.verbose) {
      this._config.verbose(
        `[copilot] Starting client${token ? ` (token from ${CopilotProvider._findTokenSource()})` : " (CLI auth)"}`,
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
          `  Ensure the Copilot CLI is installed and authenticated.\n` +
          `  Run \`gh auth login\` or set the COPILOT_GITHUB_TOKEN environment variable.\n` +
          `  Run with --verbose for detailed logs.`,
      );
    }

    // Register client-level session.created listener once.
    // Agents (OrganizationAgent, CrossRefAgent) use this to track child sessions.
    this._client.on("session.created", (...args: unknown[]) => {
      const event = args[0] as { sessionId?: string } | undefined;
      if (event?.sessionId) {
        this._emit({
          type: "session.created",
          properties: {
            session: { id: event.sessionId, parentID: undefined },
          },
        });
      }
    });

    if (this._config.verbose) {
      this._config.verbose("[copilot] Client started");
    }
  }

  // ── Provider interface methods ─────────────────────────────────────

  /**
   * Create a new Copilot session with MCP server and permission configuration.
   *
   * Each session is created with:
   *   - hem-broadcast MCP server (matches OpenCodeProvider's MCP config)
   *   - A permission handler that enforces agent-specific rules once the agent
   *     name is set via `prompt()` or `session.promptAsync()`
   *   - An `onPreToolUse` hook for broadcast interception
   *   - SSE event listeners for session.idle and session.error
   *
   * @returns The session ID.
   * @throws {Error} If the provider is not initialized.
   */
  async createSession(): Promise<string> {
    if (!this._client) {
      throw new Error("CopilotProvider not initialized. Call initialize() first.");
    }

    const agentContext: AgentContext = { name: undefined };
    const copilotSession = await this._client.createSession(
      this._buildSessionConfig(agentContext),
    );

    const sid = copilotSession.sessionId;
    this._sessions.set(sid, copilotSession);
    this._sessionMeta.set(sid, { agentContext });

    // Emit session lifecycle events into the central SSE stream so agents
    // that monitor the event stream (via event.subscribe()) can track completion.
    copilotSession.on("session.idle", () => {
      this._emit({
        type: "session.idle",
        properties: { sessionID: sid },
      });
    });

    copilotSession.on("session.error", (...args: unknown[]) => {
      const err = args[0] as { data?: { message?: string } } | undefined;
      this._emit({
        type: "session.error",
        properties: {
          sessionID: sid,
          error: err?.data?.message ?? "unknown error",
        },
      });
    });

    if (this._config.verbose) {
      const modelHint = this._config.model.modelID !== "default"
        ? ` (model: ${this._config.model.modelID})`
        : "";
      this._config.verbose(`[copilot] Session created: ${sid}${modelHint}`);
    }

    return sid;
  }

  /**
   * Send a prompt to a Copilot session and wait for the response.
   *
   * Sets the agent context from `options.agent` so the permission handler
   * enforces the correct per-agent policy for all subsequent tool calls.
   *
   * Flow:
   *   1. Set agent context (for permission enforcement)
   *   2. `session.send()` — fires the prompt
   *   3. Wait for `session.idle` or `session.error` event
   *   4. `session.getMessages()` — fetch the completed response
   *   5. Return the last `assistant.message` content, or null
   *
   * @param sessionId - The session ID returned by `createSession()`.
   * @param text      - The prompt text.
   * @param options   - Optional: `agent` sets the permission profile for this session.
   */
  async prompt(
    sessionId: string,
    text: string,
    options?: { agent?: string },
  ): Promise<string | null> {
    const copilotSession = this._sessions.get(sessionId);
    if (!copilotSession) {
      throw new Error(`Copilot session ${sessionId} not found`);
    }

    // Set agent context so the permission handler knows which policy to apply.
    const meta = this._sessionMeta.get(sessionId);
    if (meta && options?.agent && !meta.agentContext.name) {
      meta.agentContext.name = options.agent;
    }

    if (this._config.verbose) {
      this._config.verbose(
        `[copilot] Prompt → ${sessionId.slice(0, 8)}…` +
        (options?.agent ? ` (agent: ${options.agent})` : "") +
        ` [${text.length.toLocaleString()} chars]`,
      );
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

      const unsubErr = copilotSession.on("session.error", (...args) => {
        unsubIdle();
        unsubErr();
        const event = args[0] as SessionEventPayload<"session.error"> | undefined;
        const msg = event?.data?.message ?? "unknown error";
        reject(new Error(`Copilot session error: ${msg}`));
      });
    });

    if (this._config.verbose) {
      this._config.verbose(`[copilot] Session idle: ${sessionId.slice(0, 8)}…`);
    }

    // 3. Fetch messages and return the last assistant text
    const events = (await copilotSession.getMessages()) as SessionEvent[];
    const last = [...events]
      .reverse()
      .find(
        (e): e is SessionEventPayload<"assistant.message"> =>
          e.type === "assistant.message",
      );
    return last?.data?.content ?? null;
  }

  /**
   * Shuts down the Copilot client and releases all resources.
   *
   * 1. Terminates all active SSE generators (unblocks pending iterators).
   * 2. Destroys all active sessions.
   * 3. Stops the Copilot client.
   *
   * After cleanup, the provider instance must not be reused.
   * No-op if the provider was never initialized or already shut down.
   */
  async cleanup(): Promise<void> {
    // 1. Terminate all active SSE generators so subscribers don't hang.
    for (const cleanupFn of this._sseCleanupHandlers) {
      cleanupFn();
    }
    this._sseCleanupHandlers.clear();

    if (this._config.verbose && this._sessions.size > 0) {
      this._config.verbose(`[copilot] Cleaning up ${this._sessions.size} session(s)`);
    }

    // 2. Destroy all active sessions.
    const destroyOps = [...this._sessions.values()].map((s) =>
      s.destroy().catch(() => {}),
    );
    await Promise.all(destroyOps);
    this._sessions.clear();
    this._sessionMeta.clear();

    // 3. Stop the client.
    if (this._stopFn) {
      await this._stopFn();
      this._client = null;
      this._stopFn = null;
    }

    if (this._config.verbose) {
      this._config.verbose("[copilot] Client stopped");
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

  /**
   * Returns the name of the env var that provided the token, for logging.
   * @internal
   */
  static _findTokenSource(): string {
    for (const envVar of TOKEN_ENV_VARS) {
      if (process.env[envVar]) return envVar;
    }
    return "unknown";
  }
}
