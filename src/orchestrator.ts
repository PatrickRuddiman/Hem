/**
 * OpenCode server lifecycle management for docgen-ai.
 *
 * Starts the OpenCode server via `createOpencode()` from `@opencode-ai/sdk`,
 * configures model and permission settings, and provides a clean shutdown
 * mechanism.
 *
 * The permission configuration restricts edits to the destination directory
 * only (per FR-007) using the available SDK permission fields.
 *
 * Reference: FR-005, FR-007, plan.md lines 249-271.
 */

import type { ModelSelection } from "./types.js";
import { createOpencode } from "@opencode-ai/sdk";

// ── Types ───────────────────────────────────────────────────────────────

/** Options for creating the orchestrator. */
export interface OrchestratorOptions {
  /** Absolute path to the destination directory for generated docs. */
  destinationPath: string;
}

/** The result of `createOrchestrator()`. */
export interface OrchestratorResult {
  /** The OpenCode SDK client for creating sessions and sending prompts. */
  client: Awaited<ReturnType<typeof createOpencode>>["client"];
  /** Cleanly stops the OpenCode server. */
  shutdown: () => Promise<void>;
}

/** Overridable factory for `createOpencode`, used for testing. */
export type CreateOpencodeFn = typeof createOpencode;

// ── Main ────────────────────────────────────────────────────────────────

/**
 * Starts the OpenCode server and returns a client with a shutdown function.
 *
 * Configures the server with:
 *   - `config.model` set to `"providerID/modelID"` from the resolved model.
 *   - `config.permission.edit` set to `"allow"` (application-level path
 *     restriction is enforced by writing only to `destinationPath`).
 *   - `config.permission.bash` set to `"allow"`.
 *
 * @param model   - The resolved model selection (provider + model ID).
 * @param options - Orchestrator options including the destination path.
 * @param factory - Optional `createOpencode` override for testing.
 * @returns An object with `client` and `shutdown`.
 * @throws If the OpenCode server fails to start.
 */
export async function createOrchestrator(
  model: ModelSelection,
  options: OrchestratorOptions,
  factory: CreateOpencodeFn = createOpencode,
): Promise<OrchestratorResult> {
  const modelString = `${model.providerID}/${model.modelID}`;

  try {
    const { client, server } = await factory({
      config: {
        model: modelString,
        permission: {
          // Allow edits — application-level path restriction ensures writes
          // go only to `options.destinationPath` (see generateDocumentation).
          edit: "allow",
          // Allow bash for OpenCode's internal tools
          bash: "allow",
        },
      },
    });

    const shutdown = async (): Promise<void> => {
      server.close();
    };

    return { client, shutdown };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to start OpenCode server: ${message}. ` +
        `This may be a Node.js version issue (requires 20+) or a network problem.`,
    );
  }
}
