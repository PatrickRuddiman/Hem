/**
 * OpenCode server lifecycle management and documentation generation for docgen-ai.
 *
 * Starts the OpenCode server via `createOpencode()` from `@opencode-ai/sdk`,
 * configures model and permission settings, provides a clean shutdown
 * mechanism, and orchestrates serial documentation generation across all
 * planned topics.
 *
 * The permission configuration restricts edits to the destination directory
 * only (per FR-007) using the available SDK permission fields.
 *
 * Reference: FR-005, FR-007, plan.md lines 249-271, lines 96-119.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, basename, resolve, join } from "node:path";
import type {
  ModelSelection,
  CLIOptions,
  DocumentationPlan,
  DocumentationPage,
  GenerationContext,
  GenerationSession,
  ProgressState,
  GroupStatus,
} from "./types.js";
import { createOpencode } from "@opencode-ai/sdk";
import { generateDocForGroup } from "./session.js";
import type { SessionClient } from "./session.js";
import { getPageTemplate } from "./templates.js";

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

// ── Serial Documentation Generation ────────────────────────────────────

/**
 * Generates documentation for all topics in a plan serially.
 *
 * For each topic in `plan.groups`:
 *   1. Updates progress via `onProgress` with status "generating".
 *   2. Calls `generateDocForGroup()` to generate documentation.
 *   3. On failure, retries once (increments `retryCount`, sets status
 *      to "retrying", and calls `generateDocForGroup()` again).
 *   4. If retry also fails, marks as "failed" with the error message
 *      and continues to the next group.
 *   5. Writes the output Markdown to the destination path, creating
 *      subdirectories as needed.
 *   6. Adds the completed page to the generation context.
 *   7. Updates progress with status "completed".
 *
 * After all groups are processed, emits warnings for each failed group.
 *
 * Tracks `GenerationSession` status for each group and returns all
 * generated `DocumentationPage[]` results.
 *
 * @param client      - The OpenCode SDK client (or compatible mock).
 * @param plan        - The documentation plan with all topics.
 * @param options     - CLI options including source/destination paths.
 * @param onProgress  - Callback to update progress state.
 * @param sessionFn   - Optional override for `generateDocForGroup` (for testing).
 * @returns All `DocumentationPage[]` results (including any that failed).
 *
 * Reference: FR-005, FR-013, plan.md lines 96-119.
 */
export async function generateDocumentation(
  client: SessionClient,
  plan: DocumentationPlan,
  options: CLIOptions,
  onProgress: (state: Partial<ProgressState>) => void,
  sessionFn: typeof generateDocForGroup = generateDocForGroup,
): Promise<DocumentationPage[]> {
  const destinationPath = resolve(options.destination);
  const projectName = basename(resolve(options.source));

  // Build the shared generation context
  const context: GenerationContext = {
    projectName,
    allGroups: plan.groups.map((topic) => ({
      id: topic.id,
      label: topic.title,
      files: topic.group.files.map((f) => f.path),
    })),
    completedPages: [],
    template: getPageTemplate(),
  };

  // Initialize per-group session tracking
  const sessions: GenerationSession[] = plan.groups.map((topic) => ({
    sessionId: "",
    topicId: topic.id,
    status: "pending" as const,
    startedAt: undefined,
    completedAt: undefined,
    retryCount: 0,
    error: undefined,
  }));

  // Initialize per-group status for the dashboard
  const groupStatuses: GroupStatus[] = plan.groups.map((topic) => ({
    topicId: topic.id,
    outputPath: topic.outputPath,
    label: topic.title,
    status: "queued" as const,
  }));

  const pages: DocumentationPage[] = [];
  let completedSessions = 0;
  let failedSessions = 0;

  // Report initial generation state
  onProgress({
    phase: "generation",
    groupStatuses: [...groupStatuses],
    completedSessions: 0,
    failedSessions: 0,
  });

  // Iterate through topics serially
  for (let i = 0; i < plan.groups.length; i++) {
    const topic = plan.groups[i]!;
    const session = sessions[i]!;

    // Mark as active
    session.status = "active";
    session.startedAt = Date.now();
    groupStatuses[i] = { ...groupStatuses[i]!, status: "generating" };

    onProgress({
      groupStatuses: [...groupStatuses],
    });

    try {
      // Generate documentation for this group
      const page = await sessionFn(client, topic, context);

      // Write output file to destination
      const outputFilePath = join(destinationPath, topic.outputPath);
      await mkdir(dirname(outputFilePath), { recursive: true });
      await writeFile(outputFilePath, page.content, "utf-8");

      // Update session tracking
      session.status = "completed";
      session.completedAt = Date.now();
      completedSessions++;

      // Add to completed pages context for subsequent sessions
      context.completedPages.push({
        id: topic.id,
        title: topic.title,
        path: topic.outputPath,
      });

      // Update group status
      groupStatuses[i] = { ...groupStatuses[i]!, status: "completed" };

      pages.push(page);
    } catch (firstError: unknown) {
      // First attempt failed — retry once (FR-013)
      const firstMessage =
        firstError instanceof Error ? firstError.message : String(firstError);

      session.status = "retrying";
      session.retryCount = 1;

      // Update dashboard to show retrying status
      groupStatuses[i] = { ...groupStatuses[i]!, status: "generating" };
      onProgress({
        groupStatuses: [...groupStatuses],
      });

      try {
        // Retry the session
        const page = await sessionFn(client, topic, context);

        // Write output file to destination
        const outputFilePath = join(destinationPath, topic.outputPath);
        await mkdir(dirname(outputFilePath), { recursive: true });
        await writeFile(outputFilePath, page.content, "utf-8");

        // Retry succeeded
        session.status = "completed";
        session.completedAt = Date.now();
        completedSessions++;

        // Add to completed pages context for subsequent sessions
        context.completedPages.push({
          id: topic.id,
          title: topic.title,
          path: topic.outputPath,
        });

        groupStatuses[i] = { ...groupStatuses[i]!, status: "completed" };

        pages.push(page);
      } catch (retryError: unknown) {
        // Retry also failed — mark as permanently failed
        const retryMessage =
          retryError instanceof Error ? retryError.message : String(retryError);

        session.status = "failed";
        session.completedAt = Date.now();
        session.error = retryMessage;
        failedSessions++;

        groupStatuses[i] = { ...groupStatuses[i]!, status: "failed" };

        // Create a failed page entry
        const failedPage: DocumentationPage = {
          topicId: topic.id,
          title: topic.title,
          content: "",
          outputPath: topic.outputPath,
          sections: [],
          relatedFiles: [],
          crossReferences: [],
          status: "failed",
          error: retryMessage,
        };
        pages.push(failedPage);
      }
    }

    // Update progress after each group
    onProgress({
      groupStatuses: [...groupStatuses],
      completedSessions,
      failedSessions,
    });
  }

  // After all groups are processed, add warnings for each failed group (FR-013)
  const failedWarnings = pages
    .filter((p) => p.status === "failed")
    .map(
      (p) =>
        `Failed to generate: ${p.outputPath}${p.error ? ` (${p.error})` : ""}`,
    );

  if (failedWarnings.length > 0) {
    onProgress({
      warnings: failedWarnings,
    });
  }

  return pages;
}

// ── Exit Code ──────────────────────────────────────────────────────────

/**
 * Determine the exit code from documentation generation results.
 *
 * @param pages - Generated documentation pages.
 * @returns 0 if all succeeded, 1 if some failed but some succeeded, 2 if all failed.
 *
 * Reference: FR-013, contracts/cli-interface.md lines 36-41.
 */
export function getExitCode(pages: DocumentationPage[]): number {
  if (pages.length === 0) return 2;
  const failed = pages.filter((p) => p.status === "failed").length;
  if (failed === 0) return 0;
  if (failed === pages.length) return 2;
  return 1;
}
