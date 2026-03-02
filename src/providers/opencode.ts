/**
 * OpenCode SDK provider implementation for Hem.
 *
 * Wraps the OpenCode server lifecycle, permission configuration,
 * MCP tool registration, and model string formatting behind the
 * {@link Provider} interface. Agents interact with the LLM through
 * the `SessionClient` and `SessionTracker` abstractions — this
 * module handles everything underneath.
 *
 * The logic here is extracted from `createOrchestrator()` in
 * `orchestrator.ts` to decouple the agent/orchestration layer from
 * the specific LLM backend.
 *
 * Reference: FR-005, FR-006, FR-007.
 */

import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createOpencode } from "@opencode-ai/sdk";
import { findFreePort, trackServer, untrackServer, startWithRetry } from "../server-utils.js";
// ── Permission Constants ────────────────────────────────────────────────

/**
 * Read-only bash permission set for agents that need filesystem inspection
 * but must never modify files or run arbitrary commands.
 *
 * Reference: T005.
 */
export const READ_ONLY_BASH = {
  "cat *": "allow",
  "head *": "allow",
  "tail *": "allow",
  "grep *": "allow",
  "find *": "allow",
  "ls *": "allow",
  "wc *": "allow",
  "file *": "allow",
  "tree *": "allow",
  "du *": "allow",
  "git status *": "allow",
  "git diff *": "allow",
  "*": "deny",
} as const;

/**
 * Extended bash permission set for organization workers. Inherits all
 * read-only commands from {@link READ_ONLY_BASH} and additionally allows
 * `rm` so workers can delete files when executing arbiter DELETE decisions
 * instead of writing empty content as a deletion proxy.
 */
export const ORG_AGENT_BASH = {
  ...READ_ONLY_BASH,
  "rm *": "allow",
} as const;
import { createSessionTracker } from "../session.js";
import type { SessionClient, SessionTracker } from "../session.js";
import type { Provider, ProviderConfig } from "./types.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Overridable factory for `createOpencode`, used for testing. */
export type CreateOpencodeFn = typeof createOpencode;

// ── OpenCode Provider ───────────────────────────────────────────────────

/**
 * Provider implementation backed by the OpenCode SDK.
 *
 * Manages the full OpenCode server lifecycle: port discovery, server
 * startup (with retry), permission scoping, MCP tool registration,
 * and clean shutdown.
 *
 * @example
 * ```ts
 * const provider = new OpenCodeProvider(config);
 * await provider.initialize();
 * const client = provider.getClient();
 * // ... use client ...
 * await provider.shutdown();
 * ```
 */
export class OpenCodeProvider implements Provider {
  private _config: ProviderConfig;
  private _client: SessionClient | null = null;
  private _shutdown: (() => Promise<void>) | null = null;
  private _factory: CreateOpencodeFn;
  private _findPort: () => Promise<number>;

  /**
   * Creates a new OpenCode provider.
   *
   * @param config   - Provider configuration (model, destination, permissions).
   * @param factory  - Optional `createOpencode` override for testing.
   * @param findPort - Optional port finder override for testing.
   */
  constructor(
    config: ProviderConfig,
    factory: CreateOpencodeFn = createOpencode,
    findPort: () => Promise<number> = findFreePort,
  ) {
    this._config = config;
    this._factory = factory;
    this._findPort = findPort;
  }

  /** Returns the configuration used to initialize this provider. */
  get config(): ProviderConfig {
    return this._config;
  }

  /**
   * Starts the OpenCode server and configures permissions and MCP tools.
   *
   * Must be called exactly once before {@link getClient} or
   * {@link createTracker}. Subsequent calls are no-ops if already
   * initialized.
   *
   * @throws {Error} If `destinationPath` is empty or blank.
   * @throws {Error} If the OpenCode server fails to start.
   */
  async initialize(): Promise<void> {
    if (this._client) return;

    // Resolve destination to an absolute path to prevent path traversal issues.
    const absoluteDestination = resolve(this._config.destinationPath);

    if (absoluteDestination.trim() === "") {
      throw new Error(
        "destinationPath must be a non-empty string. " +
          "Provide a valid directory path for generated documentation.",
      );
    }

    // When modelID is "default", omit config.model entirely so the opencode
    // server uses its own default model.
    const modelString =
      this._config.model.modelID === "default"
        ? undefined
        : `${this._config.model.providerID}/${this._config.model.modelID}`;

    // Writing agents get scoped access to the destination directory.
    const writingAgentPermission = {
      edit: "allow" as const,
      bash: READ_ONLY_BASH,
      webfetch: "allow" as const,
      external_directory: "allow" as const,
    };

    // Organization workers additionally need `rm` to execute arbiter DELETE
    // decisions (instead of writing empty content as a deletion proxy).
    const orgAgentPermission = {
      edit: "allow" as const,
      bash: ORG_AGENT_BASH,
      webfetch: "allow" as const,
      external_directory: "allow" as const,
    };

    // Resolve the path to the compiled broadcast MCP server script.
    // At runtime, this file lives at dist/providers/opencode.js, so the
    // broadcast script is at dist/broadcast-mcp.js one directory up.
    const thisDir = dirname(fileURLToPath(import.meta.url));
    const broadcastMcpPath = join(thisDir, "..", "broadcast-mcp.js");

    try {
      const { client, server } = await startWithRetry(async () => {
        const port = await this._findPort();
        return this._factory({
          port,
          config: {
            ...(modelString != null && { model: modelString }),
            /*
             * Register the broadcast MCP server for inter-agent communication.
             * Org workers call the `broadcast` tool to relay messages to peers.
             * The orchestrator intercepts these calls via SSE and routes them.
             */
            mcp: {
              "hem-broadcast": {
                type: "local" as const,
                command: ["node", broadcastMcpPath],
                enabled: true,
              },
            },
            /*
             * Safety: Global baseline denies all permissions. Per-agent overrides
             * (below) grant narrowly-scoped access. Any agent name not listed
             * here inherits the deny-all baseline.
             */
            permission: {
              edit: "deny",
              bash: "deny",
              webfetch: "deny",
            },
            /*
             * Per-agent permission overrides.
             *
             * Writing agents (doc, arch, xref):
             *   - edit: "allow" — agents write documentation files directly
             *   - external_directory: scoped to destination directory only
             *   - bash: READ_ONLY_BASH — can inspect source files
             *   - webfetch: "allow" — can fetch external documentation
             *
             * Organization agent (org):
             *   - Same as writing agents, but bash uses ORG_AGENT_BASH which
             *     extends READ_ONLY_BASH with `rm` for executing DELETE decisions
             *
             * Read-only agents (explore, group):
             *   - edit: "deny" — cannot write files
             *   - bash: READ_ONLY_BASH or "deny"
             */
            agent: {
              "hem-explore": {
                permission: {
                  edit: "deny",
                  bash: READ_ONLY_BASH,
                  webfetch: "allow",
                },
              },
              "hem-doc": {
                permission: writingAgentPermission,
              },
              "hem-arch": {
                permission: writingAgentPermission,
              },
              "hem-org": {
                permission: orgAgentPermission,
              },
              "hem-xref": {
                permission: writingAgentPermission,
              },
              "hem-group": {
                permission: {
                  edit: "deny",
                  bash: READ_ONLY_BASH,
                  webfetch: "deny",
                },
              },
            },
          },
        });
      });

      trackServer(() => server.close());

      this._client = client as SessionClient;
      this._shutdown = async (): Promise<void> => {
        server.close();
        untrackServer();
      };
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : String(error);
      const isPortConflict = /EADDRINUSE|port.*in use|already.*listening/i.test(message);
      const hint = isPortConflict
        ? `  A process is already using this port. Kill stale OpenCode processes or restart your terminal.\n`
        : `  This may be a Node.js version issue (requires 20+) or a network problem.\n`;
      throw new Error(
        `Failed to start OpenCode server: ${message}\n` +
          hint +
          `  Run with --verbose for detailed logs.`,
      );
    }
  }

  /**
   * Returns the session client for agent interaction.
   *
   * @returns The provider's session client.
   * @throws {Error} If called before {@link initialize}.
   */
  getClient(): SessionClient {
    if (!this._client) {
      throw new Error(
        "OpenCodeProvider has not been initialized. Call initialize() first.",
      );
    }
    return this._client;
  }

  /**
   * Creates a new session tracker for monitoring session completion.
   *
   * Each call returns a fresh {@link SessionTracker} instance. Callers are
   * responsible for calling `stop()` on the returned tracker when done.
   *
   * @returns A new session tracker instance.
   * @throws {Error} If called before {@link initialize}.
   */
  createTracker(): SessionTracker {
    if (!this._client) {
      throw new Error(
        "OpenCodeProvider has not been initialized. Call initialize() first.",
      );
    }
    return createSessionTracker(this._client, {
      verbose: this._config.verbose,
    });
  }

  /**
   * Shuts down the OpenCode server and releases all resources.
   *
   * After shutdown, the provider instance must not be reused.
   * No-op if the provider was never initialized or already shut down.
   */
  async shutdown(): Promise<void> {
    if (this._shutdown) {
      await this._shutdown();
      this._client = null;
    }
  }
}
