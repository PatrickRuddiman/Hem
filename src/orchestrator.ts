/**
 * OpenCode server lifecycle management and documentation generation for hemline.
 *
 * Starts the OpenCode server via `createOpencode()` from `@opencode-ai/sdk`,
 * configures model and permission settings, provides a clean shutdown
 * mechanism, and orchestrates parallel documentation generation across all
 * planned topics using `p-limit` for concurrency control.
 *
 * Safety: A restrictive global baseline denies all direct edits, bash, and
 * webfetch. Per-agent permission overrides grant read-only bash access
 * (via `READ_ONLY_BASH`) and optional webfetch to agents that need it,
 * while keeping the baseline locked down for unknown agent names.
 * All file writing is handled by hemline itself via `fs.writeFile`,
 * strictly confined to the resolved destination directory (per FR-007,
 * spec.md US2).
 *
 * Reference: FR-005, FR-006, FR-007, plan.md lines 249-271, lines 96-119, lines 289-308.
 */

import { mkdir, writeFile, readFile } from "node:fs/promises";
import { dirname, basename, resolve, join, relative } from "node:path";
import pLimit from "p-limit";
import fg from "fast-glob";
import type {
  ModelSelection,
  CLIOptions,
  DocumentationPlan,
  DocumentationPage,
  GenerationContext,
  GenerationSession,
  ProgressState,
  GroupStatus,
  ExplorationFindings,
  MergeDecision,
  PlannedTopic,
} from "./types.js";
import { createOpencode } from "@opencode-ai/sdk";
import { DocumentationAgent } from "./agents/documentation-agent.js";
import { ExplorationAgent } from "./agents/exploration-agent.js";
import { MergeAgent } from "./agents/merge-agent.js";
import type { MergePromptParams } from "./agents/merge-agent.js";
import { getPageTemplate } from "./templates.js";
import { enrichPlanWithTSGs } from "./planner.js";
import { AuthExpiredError } from "./auth.js";
import { findFreePort, trackServer, untrackServer } from "./server-utils.js";

// ── Permission Constants ────────────────────────────────────────────────

/**
 * Read-only bash permission set for agents that need filesystem inspection
 * but must never modify files or run arbitrary commands.
 *
 * Used by quality-assessment agents (Phase 03+) that need to read source
 * files for context but must not mutate the repository.
 *
 * Reference: T005, plan.md Phase 02.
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
  "*": "deny",
} as const;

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
 *   - `config.permission` — restrictive global baseline: edit, bash, and
 *     webfetch all set to `"deny"`.
 *   - `config.agent` — per-agent permission overrides for each hemline
 *     agent. Agents that need filesystem access get `READ_ONLY_BASH`;
 *     agents that need external docs get `webfetch: "allow"`.
 *   - All file writing is handled by hemline itself via `fs.writeFile`,
 *     confined to `destinationPath`.
 *
 * @param model   - The resolved model selection (provider + model ID).
 * @param options - Orchestrator options including the destination path.
 * @param factory - Optional `createOpencode` override for testing.
 * @returns An object with `client` and `shutdown`.
 * @throws If the OpenCode server fails to start.
 * @throws If `destinationPath` is empty or blank.
 */
export async function createOrchestrator(
  model: ModelSelection,
  options: OrchestratorOptions,
  factory: CreateOpencodeFn = createOpencode,
  findPort: () => Promise<number> = findFreePort,
): Promise<OrchestratorResult> {
  // Resolve destination to an absolute path to prevent path traversal issues.
  // All output files are written relative to this resolved path.
  const absoluteDestination = resolve(options.destinationPath);

  if (absoluteDestination.trim() === "") {
    throw new Error(
      "destinationPath must be a non-empty string. " +
        "Provide a valid directory path for generated documentation.",
    );
  }

  // When modelID is "default", omit config.model entirely so the opencode
  // server uses its own default model. Passing "provider/default" is rejected
  // by the server as an invalid model name.
  const modelString =
    model.modelID === "default"
      ? undefined
      : `${model.providerID}/${model.modelID}`;

  try {
    const port = await findPort();
    const { client, server } = await factory({
      port,
      config: {
        ...(modelString != null && { model: modelString }),
        /*
         * Safety: Global baseline denies all permissions. Per-agent overrides
         * (below) grant narrowly-scoped access. Any agent name not listed
         * here inherits the deny-all baseline.
         *
         * Our safety strategy:
         *   - edit: "deny" globally — no agent may edit files directly.
         *   - bash: "deny" globally — only overridden to READ_ONLY_BASH
         *     for agents that need filesystem inspection.
         *   - webfetch: "deny" globally — only overridden for agents that
         *     need to fetch external documentation or style guides.
         *   - All file writing is handled by hemline itself via
         *     `fs.writeFile`, which only writes to `absoluteDestination`.
         *
         * Reference: T007, FR-007, spec.md US2, plan.md lines 172-251.
         */
        permission: {
          edit: "deny",
          bash: "deny",
          webfetch: "deny",
        },
        /*
         * Per-agent permission overrides (T007, plan.md lines 172-251).
         *
         * Each agent runs with its own permission profile, overriding the
         * restrictive global baseline above. Agents that need filesystem
         * inspection get `READ_ONLY_BASH`; agents that may need to fetch
         * external documentation or style guides get `webfetch: "allow"`.
         *
         * Agent profiles:
         *   hemline-explore  → reads source files + fetches external docs
         *   hemline-doc      → reads source files + fetches external docs
         *   hemline-arch     → reads source files + fetches external docs
         *   hemline-group    → reads source files only (no webfetch)
         *   hemline-dedup    → works on in-memory data only (no bash/webfetch)
         *   hemline-merge    → reads source files only (no webfetch)
         */
        agent: {
          "hemline-explore": {
            permission: {
              edit: "deny",
              bash: READ_ONLY_BASH,
              webfetch: "allow",
            },
          },
          "hemline-doc": {
            permission: {
              edit: "deny",
              bash: READ_ONLY_BASH,
              webfetch: "allow",
            },
          },
          "hemline-arch": {
            permission: {
              edit: "deny",
              bash: READ_ONLY_BASH,
              webfetch: "allow",
            },
          },
          "hemline-group": {
            permission: {
              edit: "deny",
              bash: READ_ONLY_BASH,
              webfetch: "deny",
            },
          },
          "hemline-dedup": {
            permission: {
              edit: "deny",
              bash: "deny",
              webfetch: "deny",
            },
          },
          "hemline-merge": {
            permission: {
              edit: "deny",
              bash: READ_ONLY_BASH,
              webfetch: "deny",
            },
          },
        },
      },
    });

    trackServer(() => server.close());

    const shutdown = async (): Promise<void> => {
      server.close();
      untrackServer();
    };

    return { client, shutdown };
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

// ── Existing Docs Detection ────────────────────────────────────────────

/**
 * Scans the destination directory for existing `.md` files and reads
 * their content.
 *
 * Used before the merge phase to determine whether existing documentation
 * needs to be merged with newly generated content rather than overwritten.
 *
 * @param destinationPath - Absolute path to the documentation destination.
 * @param verbose         - Optional verbose logger.
 * @returns An array of `{ path, content }` for each existing `.md` file.
 *          Returns an empty array if the destination doesn't exist or
 *          contains no `.md` files.
 *
 * Reference: FR-008, FR-009, spec.md US4, plan.md Phase 6.
 */
export async function scanExistingDocs(
  destinationPath: string,
  verbose?: (msg: string) => void,
): Promise<Array<{ path: string; content: string }>> {
  const absoluteDestination = resolve(destinationPath);

  if (verbose) {
    verbose(`[orchestrator] Scanning for existing docs in: ${absoluteDestination}`);
  }

  let mdFiles: string[];
  try {
    mdFiles = await fg("**/*.md", {
      cwd: absoluteDestination,
      absolute: false,
      onlyFiles: true,
      dot: false,
    });
  } catch {
    // Destination directory doesn't exist yet — no existing docs to merge.
    if (verbose) {
      verbose("[orchestrator] Destination directory does not exist; skipping existing docs scan");
    }
    return [];
  }

  if (mdFiles.length === 0) {
    if (verbose) {
      verbose("[orchestrator] No existing .md files found in destination");
    }
    return [];
  }

  if (verbose) {
    verbose(`[orchestrator] Found ${mdFiles.length} existing .md file(s)`);
  }

  const existingDocs: Array<{ path: string; content: string }> = [];

  for (const relPath of mdFiles) {
    const absPath = join(absoluteDestination, relPath);
    try {
      const content = await readFile(absPath, "utf-8");
      existingDocs.push({ path: relPath, content });
    } catch (err: unknown) {
      // If a single file can't be read, log and skip it — don't abort.
      if (verbose) {
        const msg = err instanceof Error ? err.message : String(err);
        verbose(`[orchestrator] Could not read existing doc "${relPath}": ${msg}`);
      }
    }
  }

  if (verbose) {
    verbose(
      `[orchestrator] Successfully read ${existingDocs.length}/${mdFiles.length} existing doc(s)`,
    );
  }

  return existingDocs;
}

// ── Phase A: Parallel Exploration ──────────────────────────────────────

/**
 * Runs the exploration phase for all groups in parallel.
 *
 * Each group gets its own ExplorationAgent session. Results are collected
 * via `Promise.allSettled` — failed explorations are logged as warnings
 * but do not abort the pipeline. The documentation phase can proceed
 * with partial or no exploration findings.
 *
 * @param explorationAgent - The exploration agent instance.
 * @param plan             - The documentation plan with all groups.
 * @param options          - CLI options including source path and concurrency.
 * @param onProgress       - Callback to update progress state.
 * @returns All successful `ExplorationFindings[]`.
 *
 * Reference: US8, plan.md lines 268-278.
 */
export async function runExploration(
  explorationAgent: ExplorationAgent,
  plan: DocumentationPlan,
  options: CLIOptions,
  onProgress: (state: Partial<ProgressState>) => void,
): Promise<ExplorationFindings[]> {
  const sourceRoot = resolve(options.source);

  // Build verbose logger from CLI options — writes to stderr.
  const verbose = options.verbose
    ? (msg: string) => {
        const ts = new Date().toISOString().slice(11, 23); // HH:mm:ss.SSS
        process.stderr.write(`[${ts}] ${msg}\n`);
      }
    : undefined;

  if (verbose) {
    verbose(`[orchestrator] Starting exploration: ${plan.groups.length} groups, concurrency=${options.concurrency}`);
  }

  // Build allGroups summary for cross-group awareness
  const allGroups = plan.groups.map((topic) => ({
    id: topic.id,
    label: topic.title,
    files: topic.group.files.map((f) => f.path),
  }));

  // Initialize per-group exploration status for the dashboard
  const explorationStatuses: GroupStatus[] = plan.groups.map((topic) => ({
    topicId: topic.id,
    outputPath: topic.outputPath,
    label: topic.title,
    status: "queued" as const,
  }));

  // Report initial exploration state
  onProgress({
    phase: "exploration",
    explorationStatuses: [...explorationStatuses],
  });

  // Create concurrency limiter
  const limit = pLimit(options.concurrency);

  // Process all groups in parallel with concurrency control
  const results = await Promise.allSettled(
    plan.groups.map((topic, i) =>
      limit(async (): Promise<ExplorationFindings> => {
        // Mark as active
        explorationStatuses[i] = { ...explorationStatuses[i]!, status: "generating" };
        onProgress({
          explorationStatuses: [...explorationStatuses],
        });

        try {
          const findings = await explorationAgent.run(
            topic.group,
            sourceRoot,
            allGroups,
            verbose,
          );

          // Mark as completed
          explorationStatuses[i] = { ...explorationStatuses[i]!, status: "completed" };
          onProgress({
            explorationStatuses: [...explorationStatuses],
          });

          return findings;
        } catch (error: unknown) {
          // If the error is an auth expiry, re-throw immediately
          if (error instanceof AuthExpiredError) {
            throw error;
          }

          // Mark as failed but don't abort — exploration failures are non-fatal
          const message =
            error instanceof Error ? error.message : String(error);

          if (verbose) {
            verbose(`[orchestrator] Exploration failed for "${topic.id}": ${message}`);
          }

          explorationStatuses[i] = { ...explorationStatuses[i]!, status: "failed" };
          onProgress({
            explorationStatuses: [...explorationStatuses],
          });

          throw error;
        }
      }),
    ),
  );

  // Check for AuthExpiredError in settled results
  for (const result of results) {
    if (
      result.status === "rejected" &&
      result.reason instanceof AuthExpiredError
    ) {
      throw result.reason;
    }
  }

  // Collect successful findings, log warnings for failures
  const allFindings: ExplorationFindings[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < results.length; i++) {
    const result = results[i]!;
    if (result.status === "fulfilled") {
      allFindings.push(result.value);
    } else {
      const topicId = plan.groups[i]!.id;
      const errorMsg =
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason);
      warnings.push(
        `Exploration failed for "${topicId}": ${errorMsg}`,
      );
    }
  }

  if (warnings.length > 0) {
    onProgress({ warnings });
    if (verbose) {
      for (const warning of warnings) {
        verbose(`[orchestrator] WARNING: ${warning}`);
      }
    }
  }

  if (verbose) {
    verbose(
      `[orchestrator] Exploration complete: ${allFindings.length}/${plan.groups.length} groups explored successfully`,
    );
  }

  return allFindings;
}

// ── Phase B: Parallel Documentation Generation ────────────────────────

/**
 * Generates and writes documentation for a single group.
 *
 * This is an extracted helper used by the parallel execution pipeline.
 * It handles a single group: generates docs via the session function,
 * writes the output file, and returns the resulting page.
 *
 * @param agent           - The documentation agent instance.
 * @param topic           - The planned topic to generate docs for.
 * @param context         - Shared generation context.
 * @param destinationPath - Absolute path to the output directory.
 * @returns The generated `DocumentationPage`.
 * @throws If generation or file writing fails.
 */
export async function generateAndWriteDoc(
  agent: DocumentationAgent,
  topic: DocumentationPlan["groups"][number],
  context: GenerationContext,
  destinationPath: string,
  verbose?: (msg: string) => void,
): Promise<DocumentationPage> {
  // Generate documentation for this group
  const page = await agent.run(topic, context, verbose);

  // Write output file to destination
  const outputFilePath = join(destinationPath, topic.outputPath);
  await mkdir(dirname(outputFilePath), { recursive: true });
  await writeFile(outputFilePath, page.content, "utf-8");

  if (verbose) {
    verbose(`[orchestrator] Wrote ${topic.outputPath} (${page.content.length.toLocaleString()} chars)`);
  }

  return page;
}

/**
 * Generates documentation for all topics in a plan in parallel.
 *
 * Implements the two-phase pipeline:
 *   - **Phase A (Exploration)**: If an `explorationAgent` is provided,
 *     runs all ExplorationAgent sessions in parallel to discover questions,
 *     integrations, complexity signals, and cross-group dependencies.
 *   - **Phase B (Documentation)**: Runs all DocumentationAgent sessions
 *     in parallel, passing each agent its group's specific findings
 *     via `groupFindings` and all findings via `explorationFindings`
 *     in the `GenerationContext`.
 *
 * Uses `p-limit` with `options.concurrency` (default: 5) to control
 * the number of simultaneously active sessions. Each group is processed
 * independently via `Promise.allSettled()`, ensuring that one failure
 * does not block other groups.
 *
 * For each topic in `plan.groups` (processed in parallel):
 *   1. Updates progress via `onProgress` with status "generating".
 *   2. Calls `generateAndWriteDoc()` to generate and write documentation.
 *   3. On failure, retries once (sets status to "generating" again).
 *   4. If retry also fails, marks as "failed" with the error message.
 *   5. Adds the completed page to the generation context atomically.
 *   6. Updates progress with status "completed" or "failed".
 *
 * After all promises settle, emits warnings for each failed group.
 *
 * @param agent              - The documentation agent instance.
 * @param plan               - The documentation plan with all topics.
 * @param options            - CLI options including source/destination paths.
 * @param onProgress         - Callback to update progress state.
 * @param explorationAgent   - Optional exploration agent for Phase A.
 * @returns An object with `pages` (all DocumentationPage results including
 *          any that failed), `explorationFindings` from Phase A, and
 *          `existingDocs` detected in the destination directory.
 *
 * Reference: FR-005, FR-006, FR-008, FR-009, FR-013, US4, US8,
 *   plan.md lines 96-119, 152-156, 268-294.
 */
export async function generateDocumentation(
  agent: DocumentationAgent,
  plan: DocumentationPlan,
  options: CLIOptions,
  onProgress: (state: Partial<ProgressState>) => void,
  explorationAgent?: ExplorationAgent,
): Promise<{
  pages: DocumentationPage[];
  explorationFindings: ExplorationFindings[];
  existingDocs: Array<{ path: string; content: string }>;
}> {
  const destinationPath = resolve(options.destination);
  const projectName = basename(resolve(options.source));

  // Build verbose logger from CLI options — writes to stderr.
  const verbose = options.verbose
    ? (msg: string) => {
        const ts = new Date().toISOString().slice(11, 23); // HH:mm:ss.SSS
        process.stderr.write(`[${ts}] ${msg}\n`);
      }
    : undefined;

  // ── Phase A: Exploration ──────────────────────────────────────────
  // If an exploration agent is provided, run exploration for all groups
  // first to discover questions, integrations, and complexity signals.
  // Failed explorations are logged as warnings but do not abort.

  let allFindings: ExplorationFindings[] = [];

  if (explorationAgent) {
    if (verbose) {
      verbose(`[orchestrator] Phase A: Running exploration for ${plan.groups.length} groups`);
    }

    allFindings = await runExploration(
      explorationAgent,
      plan,
      options,
      onProgress,
    );

    if (verbose) {
      verbose(
        `[orchestrator] Phase A complete: ${allFindings.length}/${plan.groups.length} groups explored`,
      );
    }
  }

  // Enrich the plan with TSG topics derived from exploration findings.
  // Must happen after Phase A (needs findings) and before Phase B (needs
  // enriched plan with TSG topics for generation).
  if (allFindings.length > 0) {
    enrichPlanWithTSGs(plan, allFindings);
    if (verbose) {
      verbose(
        `[orchestrator] Enriched plan with ${plan.tsgTopics?.length ?? 0} TSG topics`,
      );
    }
  }

  // ── Phase B: Documentation ────────────────────────────────────────

  // Combine module-level groups and TSG topics into a single list for
  // generation. TSG topics (from plan.tsgTopics) were previously only
  // used for bidirectional linking but never actually generated — they
  // must flow through the same DocumentationAgent path as regular topics.
  // Reference: FR-005, output-structure.md (TSG folder convention).
  const tsgTopics = plan.tsgTopics ?? [];
  const allTopics: PlannedTopic[] = [...plan.groups, ...tsgTopics];

  if (verbose) {
    verbose(`[orchestrator] Phase B: Starting generation: ${allTopics.length} topics (${plan.groups.length} modules + ${tsgTopics.length} TSGs), concurrency=${options.concurrency}`);
  }

  // Build the shared generation context with exploration findings
  const context: GenerationContext = {
    projectName,
    sourceRoot: resolve(options.source),
    allGroups: plan.groups.map((topic) => ({
      id: topic.id,
      label: topic.title,
      files: topic.group.files.map((f) => f.path),
    })),
    completedPages: [],
    template: getPageTemplate(),
    explorationFindings: allFindings,
    existingDocs: [],
    tsgTopics: plan.tsgTopics,
  };

  // Initialize per-topic session tracking (includes both modules and TSGs)
  const sessions: GenerationSession[] = allTopics.map((topic) => ({
    sessionId: "",
    topicId: topic.id,
    status: "pending" as const,
    startedAt: undefined,
    completedAt: undefined,
    retryCount: 0,
    error: undefined,
  }));

  // Initialize per-topic status for the dashboard (includes both modules and TSGs)
  const groupStatuses: GroupStatus[] = allTopics.map((topic) => ({
    topicId: topic.id,
    outputPath: topic.outputPath,
    label: topic.title,
    status: "queued" as const,
  }));

  // Shared mutable counters — safe because JS is single-threaded
  let completedSessions = 0;
  let failedSessions = 0;

  // Report initial generation state
  onProgress({
    phase: "generation",
    groupStatuses: [...groupStatuses],
    completedSessions: 0,
    failedSessions: 0,
  });

  // Create concurrency limiter (FR-006, plan.md lines 289-308)
  const limit = pLimit(options.concurrency);

  // Process all topics (modules + TSGs) in parallel with concurrency control
  const results = await Promise.allSettled(
    allTopics.map((topic, i) =>
      limit(async (): Promise<DocumentationPage> => {
        const session = sessions[i]!;

        // Mark as active
        session.status = "active";
        session.startedAt = Date.now();
        groupStatuses[i] = { ...groupStatuses[i]!, status: "generating" };

        onProgress({
          groupStatuses: [...groupStatuses],
        });

        // Build per-group context with group-specific exploration findings
        const groupFindings = allFindings.find(
          (f) => f.groupId === topic.group.id,
        );
        const groupContext: GenerationContext = {
          ...context,
          groupFindings,
        };

        try {
          // Generate and write documentation for this group
          const page = await generateAndWriteDoc(
            agent,
            topic,
            groupContext,
            destinationPath,
            verbose,
          );

          // Update session tracking
          session.status = "completed";
          session.completedAt = Date.now();
          completedSessions++;

          // Atomically add to completed pages context (push to shared array)
          context.completedPages.push({
            id: topic.id,
            title: topic.title,
            path: topic.outputPath,
          });

          // Update group status
          groupStatuses[i] = { ...groupStatuses[i]!, status: "completed" };

          // Update progress after completion
          onProgress({
            groupStatuses: [...groupStatuses],
            completedSessions,
            failedSessions,
          });

          return page;
        } catch (firstError: unknown) {
          // T046: If the error is an auth expiry, do NOT retry — fail fast
          // and propagate so the pipeline can show the user an actionable message.
          if (firstError instanceof AuthExpiredError) {
            throw firstError;
          }

          // First attempt failed — retry once (FR-013)
          session.status = "retrying";
          session.retryCount = 1;
          if (verbose) {
            verbose(`[orchestrator] Retrying ${topic.outputPath} (attempt 2)...`);
          }

          // Update dashboard to show retrying status
          groupStatuses[i] = { ...groupStatuses[i]!, status: "generating" };
          onProgress({
            groupStatuses: [...groupStatuses],
          });

          try {
            // Retry the session (reuse the same per-group context)
            const page = await generateAndWriteDoc(
              agent,
              topic,
              groupContext,
              destinationPath,
              verbose,
            );

            // Retry succeeded
            session.status = "completed";
            session.completedAt = Date.now();
            completedSessions++;

            // Atomically add to completed pages context
            context.completedPages.push({
              id: topic.id,
              title: topic.title,
              path: topic.outputPath,
            });

            groupStatuses[i] = { ...groupStatuses[i]!, status: "completed" };

            // Update progress after successful retry
            onProgress({
              groupStatuses: [...groupStatuses],
              completedSessions,
              failedSessions,
            });

            return page;
          } catch (retryError: unknown) {
            // Retry also failed — mark as permanently failed
            const retryMessage =
              retryError instanceof Error
                ? retryError.message
                : String(retryError);

            session.status = "failed";
            session.completedAt = Date.now();
            session.error = retryMessage;
            failedSessions++;

            groupStatuses[i] = { ...groupStatuses[i]!, status: "failed" };

            // Update progress after failure
            onProgress({
              groupStatuses: [...groupStatuses],
              completedSessions,
              failedSessions,
            });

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
            return failedPage;
          }
        }
      }),
    ),
  );

  // T046: Check for AuthExpiredError in settled results. If any group
  // failed due to auth expiry, re-throw immediately so the pipeline
  // can show the user an actionable error message instead of treating
  // it as a normal generation failure.
  for (const result of results) {
    if (
      result.status === "rejected" &&
      result.reason instanceof AuthExpiredError
    ) {
      throw result.reason;
    }
  }

  // Collect pages from settled results
  const pages: DocumentationPage[] = results.map((result) => {
    if (result.status === "fulfilled") {
      return result.value;
    }
    // This branch should not be reached because the inner function
    // catches all errors and returns a failed page, but handle defensively.
    const error =
      result.reason instanceof Error
        ? result.reason.message
        : String(result.reason);
    return {
      topicId: "unknown",
      title: "Unknown",
      content: "",
      outputPath: "",
      sections: [],
      relatedFiles: [],
      crossReferences: [],
      status: "failed" as const,
      error,
    };
  });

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

  // ── Existing docs detection ──────────────────────────────────────
  // Scan destination for existing .md files. This data is used by
  // the merge phase (Phase 6, T034) to decide whether to merge,
  // preserve, or replace existing documentation.
  // Reference: FR-008, FR-009, spec.md US4.

  const existingDocs = await scanExistingDocs(destinationPath, verbose);

  // Attach to context so downstream phases (merge) have access.
  context.existingDocs = existingDocs;

  if (verbose) {
    verbose(
      `[orchestrator] Existing docs detection: ${existingDocs.length} file(s) found` +
        (existingDocs.length > 0 ? " — merge phase will run" : " — merge phase will be skipped"),
    );
  }

  return { pages, explorationFindings: allFindings, existingDocs };
}

// ── Phase 6: Merge with Existing Documentation ─────────────────────────

/**
 * Deprecation notice header prepended to documentation pages
 * whose content is about a feature that no longer exists in the codebase.
 *
 * Reference: FR-009, merge-agent-prompt.md decision matrix.
 */
const DEPRECATION_NOTICE =
  "> **DEPRECATED**: This documentation describes a feature that is " +
  "no longer present in the codebase. It is retained for historical " +
  "reference only.\n\n";

/**
 * Merge result tracking counters.
 *
 * Used to report merge phase outcomes in the progress dashboard.
 */
export interface MergeResult {
  /** Pages where existing content was preserved (action: preserve-existing). */
  preserved: number;
  /** Pages where content was updated via merge or use-generated. */
  updated: number;
  /** Pages newly generated with no existing counterpart. */
  added: number;
}

/**
 * Runs the merge phase (Phase 6) for documentation that already exists
 * in the destination directory.
 *
 * For each generated page that has a corresponding existing file at the
 * same relative path, the MergeAgent decides how to combine them. For
 * existing files with no corresponding generated page, the MergeAgent
 * decides between `mark-deprecated` and `remove`.
 *
 * @param mergeAgent       - The merge agent instance.
 * @param pages            - Generated documentation pages from Phase B.
 * @param existingDocs     - Existing documentation files found in the destination.
 * @param destinationPath  - Absolute path to the output directory.
 * @param sourceRoot       - Absolute path to the source root.
 * @param concurrency      - Maximum concurrent merge sessions.
 * @param onProgress       - Callback to update progress state.
 * @param verbose          - Optional verbose logging callback.
 * @returns Updated pages array with merge decisions applied.
 *
 * Reference: FR-008, FR-009, spec.md US4, plan.md Phase 6.
 */
export async function runMergePhase(
  mergeAgent: MergeAgent,
  pages: DocumentationPage[],
  existingDocs: Array<{ path: string; content: string }>,
  destinationPath: string,
  sourceRoot: string,
  concurrency: number,
  onProgress: (state: Partial<ProgressState>) => void,
  verbose?: (msg: string) => void,
): Promise<DocumentationPage[]> {
  if (verbose) {
    verbose(
      `[orchestrator] Phase 6: Merge with existing docs — ` +
        `${pages.length} generated, ${existingDocs.length} existing`,
    );
  }

  // Signal merge phase start
  onProgress({ phase: "merge" });

  // Build a map of existing docs by path for fast lookups
  const existingByPath = new Map<string, string>();
  for (const doc of existingDocs) {
    existingByPath.set(doc.path, doc.content);
  }

  // Track which existing paths have corresponding generated pages
  const matchedExistingPaths = new Set<string>();

  // Track merge results
  const mergeResult: MergeResult = { preserved: 0, updated: 0, added: 0 };

  // Create the merged pages array (starts as copy of original pages)
  const mergedPages = [...pages];

  // Create concurrency limiter
  const limit = pLimit(concurrency);

  // ── Process generated pages with existing counterparts ──────────────

  const mergePromises: Array<Promise<void>> = [];

  for (let i = 0; i < mergedPages.length; i++) {
    const page = mergedPages[i]!;

    // Skip failed pages — nothing to merge
    if (page.status === "failed") {
      continue;
    }

    const existingContent = existingByPath.get(page.outputPath);

    if (existingContent === undefined) {
      // No existing counterpart — this is a new page
      mergeResult.added++;
      continue;
    }

    // Mark as matched so we can process unmatched existing docs later
    matchedExistingPaths.add(page.outputPath);

    const pageIndex = i;
    mergePromises.push(
      limit(async () => {
        const params: MergePromptParams = {
          existingDocPath: join(destinationPath, page.outputPath),
          existingContent,
          generatedContent: page.content,
          outputPath: page.outputPath,
          sourceRoot,
        };

        try {
          const decision = await mergeAgent.run(params, verbose);
          applyMergeDecision(
            mergedPages,
            pageIndex,
            decision,
            existingContent,
            mergeResult,
            destinationPath,
            verbose,
          );
        } catch (error: unknown) {
          // If the error is an auth expiry, re-throw immediately
          if (error instanceof AuthExpiredError) {
            throw error;
          }

          // Merge failures are non-fatal — keep the generated content
          const message =
            error instanceof Error ? error.message : String(error);
          if (verbose) {
            verbose(
              `[orchestrator] Merge failed for "${page.outputPath}": ${message} — using generated content`,
            );
          }
          mergeResult.updated++;
        }
      }),
    );
  }

  // ── Process unmatched existing docs ─────────────────────────────────
  // Existing files with no corresponding generated page need a merge
  // decision to determine if they should be deprecated or removed.

  const unmatchedExisting = existingDocs.filter(
    (doc) => !matchedExistingPaths.has(doc.path),
  );

  for (const doc of unmatchedExisting) {
    mergePromises.push(
      limit(async () => {
        const params: MergePromptParams = {
          existingDocPath: join(destinationPath, doc.path),
          existingContent: doc.content,
          generatedContent: "",
          outputPath: doc.path,
          sourceRoot,
        };

        try {
          const decision = await mergeAgent.run(params, verbose);

          if (decision.action === "remove") {
            // Skip writing this file — effectively removing it from output
            if (verbose) {
              verbose(
                `[orchestrator] Removing obsolete existing doc: ${doc.path}`,
              );
            }
          } else if (decision.action === "mark-deprecated") {
            // Add deprecated notice and include as a generated page
            const deprecatedContent = DEPRECATION_NOTICE + doc.content;
            const deprecatedPage: DocumentationPage = {
              topicId: `existing-${doc.path.replace(/[/.]/g, "-")}`,
              title: extractTitleFromContent(doc.content) ?? doc.path,
              content: deprecatedContent,
              outputPath: doc.path,
              sections: [],
              relatedFiles: [],
              crossReferences: [],
              status: "generated",
              error: undefined,
            };
            mergedPages.push(deprecatedPage);

            // Write the deprecated file
            const outputFilePath = join(destinationPath, doc.path);
            await mkdir(dirname(outputFilePath), { recursive: true });
            await writeFile(outputFilePath, deprecatedContent, "utf-8");

            if (verbose) {
              verbose(
                `[orchestrator] Marked as deprecated: ${doc.path}`,
              );
            }
          } else {
            // preserve-existing or other — keep the file as-is
            const preservedPage: DocumentationPage = {
              topicId: `existing-${doc.path.replace(/[/.]/g, "-")}`,
              title: extractTitleFromContent(doc.content) ?? doc.path,
              content: doc.content,
              outputPath: doc.path,
              sections: [],
              relatedFiles: [],
              crossReferences: [],
              status: "generated",
              error: undefined,
            };
            mergedPages.push(preservedPage);
            mergeResult.preserved++;

            if (verbose) {
              verbose(
                `[orchestrator] Preserved unmatched existing doc: ${doc.path}`,
              );
            }
          }
        } catch (error: unknown) {
          if (error instanceof AuthExpiredError) {
            throw error;
          }

          // Merge failures for unmatched docs — preserve the existing content
          const message =
            error instanceof Error ? error.message : String(error);
          if (verbose) {
            verbose(
              `[orchestrator] Merge decision failed for unmatched "${doc.path}": ${message} — preserving existing`,
            );
          }
          const preservedPage: DocumentationPage = {
            topicId: `existing-${doc.path.replace(/[/.]/g, "-")}`,
            title: extractTitleFromContent(doc.content) ?? doc.path,
            content: doc.content,
            outputPath: doc.path,
            sections: [],
            relatedFiles: [],
            crossReferences: [],
            status: "generated",
            error: undefined,
          };
          mergedPages.push(preservedPage);
          mergeResult.preserved++;
        }
      }),
    );
  }

  // Wait for all merge operations to complete
  const results = await Promise.allSettled(mergePromises);

  // Check for AuthExpiredError in settled results
  for (const result of results) {
    if (
      result.status === "rejected" &&
      result.reason instanceof AuthExpiredError
    ) {
      throw result.reason;
    }
  }

  // Report merge results
  onProgress({
    mergeResult: {
      preserved: mergeResult.preserved,
      updated: mergeResult.updated,
      added: mergeResult.added,
    },
  });

  if (verbose) {
    verbose(
      `[orchestrator] Phase 6 complete: preserved=${mergeResult.preserved}, ` +
        `updated=${mergeResult.updated}, added=${mergeResult.added}`,
    );
  }

  return mergedPages;
}

/**
 * Applies a merge decision to update a page in the pages array.
 *
 * @param pages            - The pages array to mutate.
 * @param pageIndex        - Index of the page to update.
 * @param decision         - The merge decision from MergeAgent.
 * @param existingContent  - The existing file content.
 * @param mergeResult      - Merge result counters to update.
 * @param destinationPath  - Absolute path to the output directory.
 * @param verbose          - Optional verbose logging callback.
 *
 * @internal
 */
function applyMergeDecision(
  pages: DocumentationPage[],
  pageIndex: number,
  decision: MergeDecision,
  existingContent: string,
  mergeResult: MergeResult,
  destinationPath: string,
  verbose?: (msg: string) => void,
): void {
  const page = pages[pageIndex]!;

  switch (decision.action) {
    case "use-generated":
      // Keep generated content as-is (already written to disk)
      mergeResult.updated++;
      if (verbose) {
        verbose(
          `[orchestrator] Merge decision: use-generated for ${page.outputPath}`,
        );
      }
      break;

    case "preserve-existing":
      // Replace generated content with existing content
      pages[pageIndex] = {
        ...page,
        content: existingContent,
      };
      mergeResult.preserved++;
      if (verbose) {
        verbose(
          `[orchestrator] Merge decision: preserve-existing for ${page.outputPath}`,
        );
      }
      break;

    case "merge":
      // Use merged content from the decision
      if (decision.mergedContent) {
        pages[pageIndex] = {
          ...page,
          content: decision.mergedContent,
        };
      }
      mergeResult.updated++;
      if (verbose) {
        verbose(
          `[orchestrator] Merge decision: merge for ${page.outputPath}`,
        );
      }
      break;

    case "mark-deprecated":
      // Add deprecation notice to the existing content
      pages[pageIndex] = {
        ...page,
        content: DEPRECATION_NOTICE + existingContent,
      };
      mergeResult.updated++;
      if (verbose) {
        verbose(
          `[orchestrator] Merge decision: mark-deprecated for ${page.outputPath}`,
        );
      }
      break;

    case "remove":
      // Mark as removed — the file will not be written to output
      pages[pageIndex] = {
        ...page,
        content: "",
        status: "failed",
        error: "Removed: content is entirely obsolete",
      };
      if (verbose) {
        verbose(
          `[orchestrator] Merge decision: remove for ${page.outputPath}`,
        );
      }
      break;

    default:
      // Unknown action — keep generated content
      mergeResult.updated++;
      if (verbose) {
        verbose(
          `[orchestrator] Merge decision: unknown action "${(decision as MergeDecision).action}" for ${page.outputPath} — keeping generated`,
        );
      }
      break;
  }
}

/**
 * Extracts the title from a Markdown document's first H1 heading.
 *
 * @param content - Markdown content to extract the title from.
 * @returns The title text, or undefined if no H1 heading is found.
 *
 * @internal
 */
function extractTitleFromContent(content: string): string | undefined {
  const match = content.match(/^#\s+(.+)$/m);
  return match?.[1]?.trim();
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
