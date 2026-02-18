#!/usr/bin/env node

/**
 * CLI entry point for hemline.
 *
 * Configures Commander.js with all options, the `auth` subcommand, and
 * dispatches to either auth handling or the main generation pipeline.
 *
 * Implements the full startup sequence (T017) and pipeline wiring (T025):
 *   1. Parse CLI args
 *   2. If auth subcommand → dispatch and exit
 *   3. If --api-key without --model → exit with error
 *   4. Load preferences
 *   5. If --model flag → override preferences
 *   6. Start OpenCode server via createOpencode()
 *   7. If --api-key → inject via injectApiKey()
 *   8. detectAuthState()
 *   9. If no credentials and no model override → handleFirstRun()
 *  10. Pipeline: discovery → grouping → planning → generation → merge → dedup → indexing → complete
 *
 * Reference: FR-001, FR-022a, contracts/cli-interface.md lines 7-33, 36-41,
 *            193-215, plan.md lines 93-134, 141-152.
 */

import { Command } from "commander";
import { createRequire } from "node:module";
import { resolve, basename } from "node:path";
import { access } from "node:fs/promises";
import type {
  CLIOptions,
  ModelSelection,
  DocumentationPage,
  ProgressState,
  ExplorationFindings,
} from "./types.js";
import {
  loadPreferences,
  detectAuthState,
  injectApiKey,
  handleFirstRun,
  handleAuthLogin,
  handleAuthList,
  handleAuthLogout,
  validateStoredModel,
  INVALID_MODEL_WARNING,
  AuthExpiredError,
  InvalidApiKeyError,
  INVALID_API_KEY_ERROR,
  ZenCatalogError,
} from "./auth.js";
import { createOpencode } from "@opencode-ai/sdk";
import { findFreePort, trackServer, untrackServer } from "./server-utils.js";
import { discoverFiles } from "./discovery.js";
import { groupFiles } from "./grouping.js";
import { GroupingAgent } from "./agents/grouping-agent.js";
import { DocumentationAgent } from "./agents/documentation-agent.js";
import { ArchitectureAgent } from "./agents/architecture-agent.js";
import { DeduplicationAgent } from "./agents/deduplication-agent.js";
import { ExplorationAgent } from "./agents/exploration-agent.js";
import { createPlan } from "./planner.js";
import { createOrchestrator, generateDocumentation, runMergePhase, getExitCode } from "./orchestrator.js";
import { MergeAgent } from "./agents/merge-agent.js";

// Re-export getExitCode so existing imports from index.ts continue to work.
export { getExitCode };
import { renderDashboard } from "./progress.js";
import {
  createDedupIndex,
  embedSections,
  findDuplicates,
  cleanupIndex,
} from "./dedup.js";
import type { DedupIndex, DuplicateCluster } from "./dedup.js";
import {
  generateTableOfContents,
  writeTableOfContents,
  writeArchitectureOverview,
  generateTopicIndex,
  writeTopicIndex,
} from "./output.js";

// ── Version ────────────────────────────────────────────────────────────

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };

// ── Dependencies (overridable for testing) ─────────────────────────────

/**
 * Dependencies injected into `handleGenerate` and `handleAuth` for testability.
 * Production code uses the real implementations; tests can substitute mocks.
 */
export interface Dependencies {
  createOpencode: typeof createOpencode;
  findFreePort: typeof findFreePort;
  loadPreferences: typeof loadPreferences;
  detectAuthState: typeof detectAuthState;
  injectApiKey: typeof injectApiKey;
  handleFirstRun: typeof handleFirstRun;
  handleAuthLogin: typeof handleAuthLogin;
  handleAuthList: typeof handleAuthList;
  handleAuthLogout: typeof handleAuthLogout;
  /** Validate that a stored model is still available. */
  validateStoredModel: typeof validateStoredModel;
  /** Check whether a source directory exists. Throws if it doesn't. */
  checkSourceExists: (path: string) => Promise<void>;
  discoverFiles: typeof discoverFiles;
  groupFiles: typeof groupFiles;
  createPlan: typeof createPlan;
  createOrchestrator: typeof createOrchestrator;
  generateDocumentation: typeof generateDocumentation;
  runMergePhase: typeof runMergePhase;
  renderDashboard: (initialState: ProgressState, verbose?: boolean) => ReturnType<typeof renderDashboard>;
  createDedupIndex: typeof createDedupIndex;
  embedSections: typeof embedSections;
  findDuplicates: typeof findDuplicates;
  cleanupIndex: typeof cleanupIndex;
  generateTableOfContents: typeof generateTableOfContents;
  writeTableOfContents: typeof writeTableOfContents;
  writeArchitectureOverview: typeof writeArchitectureOverview;
  generateTopicIndex: typeof generateTopicIndex;
  writeTopicIndex: typeof writeTopicIndex;
}

/** Default (production) dependency bag. */
export const defaultDeps: Dependencies = {
  createOpencode,
  findFreePort,
  loadPreferences,
  detectAuthState,
  injectApiKey,
  handleFirstRun,
  handleAuthLogin,
  handleAuthList,
  handleAuthLogout,
  validateStoredModel,
  checkSourceExists: (path: string) => access(path),
  discoverFiles,
  groupFiles,
  createPlan,
  createOrchestrator,
  generateDocumentation,
  runMergePhase,
  renderDashboard,
  createDedupIndex,
  embedSections,
  findDuplicates,
  cleanupIndex,
  generateTableOfContents,
  writeTableOfContents,
  writeArchitectureOverview,
  generateTopicIndex,
  writeTopicIndex,
};

// ── Handlers ───────────────────────────────────────────────────────────

/**
 * Handle the default generate command.
 *
 * Implements the full startup sequence and pipeline:
 *   1. Parse CLI flags into `CLIOptions`, validate constraints.
 *   2. Load preferences via `loadPreferences()`.
 *   3. If `--model` flag provided, use it (override preferences).
 *   4. Start OpenCode server via `createOpencode()`.
 *   5. If `--api-key` provided, inject it via `injectApiKey()`.
 *   6. Call `detectAuthState(client)`.
 *   7. If no credentials and no model override → call `handleFirstRun(client)`.
 *      If returns null → exit with code 0.
 *   8. Resolve source/destination paths to absolute.
 *   9. Start Ink dashboard via `renderDashboard()`.
 *  10. Discovery → Grouping → Planning → Generation → Complete.
 *  11. Exit with appropriate exit code.
 *
 * @param opts — Parsed CLI flags from Commander.
 * @param deps — Injectable dependencies (defaults to production implementations).
 * @returns The resolved `CLIOptions`, or `null` if the user exited early.
 */
export async function handleGenerate(
  opts: {
    source: string;
    destination: string;
    files: string;
    concurrency: number;
    model?: string;
    apiKey?: string;
    verbose?: boolean;
  },
  deps: Dependencies = defaultDeps,
): Promise<CLIOptions | null> {
  // ── Step 1: Validate --api-key requires --model ────────────────────
  if (opts.apiKey && !opts.model) {
    process.stderr.write(
      "--api-key requires --model to specify which provider to use.\n" +
        "  Example: npx hemline --model anthropic/claude-sonnet-4 --api-key sk-ant-xxx\n",
    );
    process.exitCode = 2;
    return null;
  }

  const cliOptions: CLIOptions = {
    source: opts.source,
    destination: opts.destination,
    files: opts.files,
    concurrency: opts.concurrency,
    model: opts.model,
    apiKey: opts.apiKey,
    verbose: opts.verbose ?? false,
    command: "generate",
    authAction: undefined,
    authTarget: undefined,
  };

  // ── Step 2: Load preferences ───────────────────────────────────────
  const preferences = await deps.loadPreferences();

  // ── Step 3: Resolve model (--model flag overrides preferences) ─────
  let resolvedModel: ModelSelection | undefined;
  let modelFromPreferences = false;
  if (cliOptions.model) {
    // --model flag provided: parse "provider/model" into a ModelSelection.
    const slashIndex = cliOptions.model.indexOf("/");
    if (slashIndex > 0) {
      resolvedModel = {
        providerID: cliOptions.model.slice(0, slashIndex),
        modelID: cliOptions.model.slice(slashIndex + 1),
      };
    } else {
      // Treat whole string as model ID with unknown provider.
      resolvedModel = { providerID: cliOptions.model, modelID: "default" };
    }
  } else if (preferences?.model) {
    resolvedModel = preferences.model;
    modelFromPreferences = true;
  }

  // ── Step 4: Start OpenCode server ──────────────────────────────────
  // The auth server is only needed for steps 5-7. We close it before the
  // pipeline starts so that createOrchestrator() can start its own server.
  const authPort = await deps.findFreePort();
  const { client, server } = await deps.createOpencode({ port: authPort });
  trackServer(() => server.close());

  try {
    // ── Step 5: Inject API key if provided ─────────────────────────────
    if (cliOptions.apiKey && cliOptions.model) {
      await deps.injectApiKey(client as any, cliOptions.model, cliOptions.apiKey);
    }

    // ── Step 6: Detect auth state ──────────────────────────────────────
    const authState = await deps.detectAuthState(client as any);

    // Verbose: log auth state
    if (cliOptions.verbose) {
      const providers = authState.connectedProviders.length > 0
        ? authState.connectedProviders.map(
            (p) => `${p.id} (${p.authMethod})`,
          ).join(", ")
        : "none";
      process.stderr.write(`[auth] Detected providers: ${providers}\n`);
      process.stderr.write(`[auth] Has credentials: ${authState.hasCredentials}\n`);
    }

    // ── T045: Edge case — stored model no longer available ─────────────
    // If the resolved model came from preferences (not --model flag),
    // validate it against available providers. If invalid, warn the user
    // and clear the resolved model so the first-run prompt is triggered.
    if (modelFromPreferences && resolvedModel && preferences) {
      const isValid = await deps.validateStoredModel(client as any, preferences);
      if (!isValid) {
        const warning = INVALID_MODEL_WARNING
          .replace("{providerID}", resolvedModel.providerID)
          .replace("{modelID}", resolvedModel.modelID);
        process.stderr.write(warning);
        resolvedModel = undefined;
      }
    }

    // ── Step 7: First-run flow if needed ───────────────────────────────
    // Trigger the first-run prompt if:
    //   (a) No credentials and no resolved model (standard first-run), OR
    //   (b) The stored model was invalidated (T045 — fall back to re-select)
    if ((!authState.hasCredentials && !resolvedModel) ||
        (modelFromPreferences && !resolvedModel)) {
      let firstRunResult: ModelSelection | null;
      try {
        firstRunResult = await deps.handleFirstRun(client as any);
      } catch (firstRunError: unknown) {
        // T047: Zen catalog unreachable — show clear message and exit.
        if (firstRunError instanceof ZenCatalogError) {
          process.stderr.write(firstRunError.message);
        } else {
          const errorMsg = firstRunError instanceof Error
            ? firstRunError.message
            : String(firstRunError);
          process.stderr.write(errorMsg + "\n");
        }
        process.exitCode = 2;
        return null;
      }
      if (firstRunResult === null) {
        // User chose "exit" — clean shutdown.
        process.exitCode = 0;
        return null;
      }
      resolvedModel = firstRunResult;
    }
  } finally {
    // Close the auth server to free resources for the generation server.
    server.close();
    untrackServer();
  }

  // Verbose: always log resolved model after auth
  if (cliOptions.verbose) {
    if (resolvedModel) {
      const modelDesc =
        resolvedModel.modelID === "default"
          ? `${resolvedModel.providerID} (server default)`
          : `${resolvedModel.providerID}/${resolvedModel.modelID}`;
      process.stderr.write(`[auth] Provider: ${resolvedModel.providerID}, Model: ${modelDesc}\n`);
    } else {
      process.stderr.write(`[auth] Provider: none, Model: none (will use server default)\n`);
    }
  }

  // ── Step 8: Resolve absolute paths ─────────────────────────────────
  const absoluteSource = resolve(cliOptions.source);
  const absoluteDestination = resolve(cliOptions.destination);
  const projectName = basename(absoluteSource);

  // ── T043: Edge case — source directory doesn't exist ─────────────
  try {
    await deps.checkSourceExists(absoluteSource);
  } catch {
    process.stderr.write(
      `Source directory ${absoluteSource} does not exist.\n`,
    );
    process.exitCode = 2;
    return null;
  }

  // Build model label for dashboard display
  const modelLabel = resolvedModel
    ? `${resolvedModel.providerID}/${resolvedModel.modelID}`
    : "default";

  // ── Step 9: Start Ink dashboard ────────────────────────────────────
  const startedAt = Date.now();
  const initialState: ProgressState = {
    phase: "discovery",
    modelLabel,
    totalFiles: 0,
    binaryFilesSkipped: 0,
    totalGroups: 0,
    featureGroups: 0,
    layerGroups: 0,
    totalPages: 0,
    groupStatuses: [],
    explorationStatuses: [],
    dedupResult: undefined,
    indexFiles: [],
    completedSessions: 0,
    failedSessions: 0,
    startedAt,
    completedAt: undefined,
    warnings: [],
  };

  const { updateState, waitUntilExit } = deps.renderDashboard(initialState, cliOptions.verbose);

  try {
    // ── Step 10a: Discovery phase ──────────────────────────────────────
    const allFiles = await deps.discoverFiles(
      absoluteSource,
      cliOptions.files,
      absoluteDestination,
    );
    const textFiles = allFiles.filter((f) => !f.isBinary);
    const binaryCount = allFiles.length - textFiles.length;

    // T042: Edge case — no non-binary files found.
    if (textFiles.length === 0) {
      process.stderr.write(
        `No files found matching pattern "${cliOptions.files}" in ${absoluteSource}\n` +
          "  Check your --source and --files options.\n",
      );
      process.exitCode = 2;
      await waitUntilExit();
      return null;
    }

    if (cliOptions.verbose) {
      process.stderr.write(`[discovery] Found ${allFiles.length} files (${binaryCount} binary skipped)\n`);
    }

    updateState({
      phase: "grouping",
      totalFiles: allFiles.length,
      binaryFilesSkipped: binaryCount,
    });

    // ── Step 10b: Start orchestrator ─────────────────────────────────────
    // Start the generation server early so we can use it for LLM-assisted
    // grouping as well as documentation generation.
    if (!resolvedModel) {
      // Should not happen at this point, but guard defensively.
      resolvedModel = { providerID: "opencode", modelID: "default" };
    }

    let orchestrator: Awaited<ReturnType<typeof deps.createOrchestrator>>;
    try {
      orchestrator = await deps.createOrchestrator(
        resolvedModel,
        { destinationPath: absoluteDestination },
      );
    } catch (orchError: unknown) {
      // T044: Edge case — OpenCode server fails to start.
      const errorMessage =
        orchError instanceof Error ? orchError.message : String(orchError);
      process.stderr.write(errorMessage + "\n");
      process.exitCode = 2;
      await waitUntilExit();
      return null;
    }

    // ── Step 10c: Grouping phase (LLM with heuristic fallback) ─────────
    const verboseLog = cliOptions.verbose
      ? (msg: string) => {
          const ts = new Date().toISOString().slice(11, 23); // HH:mm:ss.SSS
          process.stderr.write(`[${ts}] ${msg}\n`);
        }
      : undefined;

    const agent = new GroupingAgent(orchestrator.client as any, projectName);
    let groups = await agent.run(textFiles, verboseLog);
    if (!groups) {
      if (cliOptions.verbose) {
        verboseLog!(`[grouping] LLM grouping unavailable, using heuristic fallback`);
      }
      groups = deps.groupFiles(textFiles);
    }

    const featureGroups = groups.filter((g) => g.type === "vertical").length;
    const layerGroups = groups.filter((g) => g.type === "horizontal").length;

    if (cliOptions.verbose) {
      process.stderr.write(`[grouping] ${groups.length} groups (${featureGroups} feature, ${layerGroups} layer)\n`);
    }

    updateState({
      phase: "planning",
      totalGroups: groups.length,
      featureGroups,
      layerGroups,
    });

    // ── Step 10d: Planning phase ───────────────────────────────────────
    const plan = deps.createPlan(groups, projectName);

    if (cliOptions.verbose) {
      process.stderr.write(`[planning] ${plan.groups.length} documentation pages planned\n`);
    }

    updateState({
      phase: "generation",
      totalPages: plan.groups.length,
      groupStatuses: plan.groups.map((topic) => ({
        topicId: topic.id,
        outputPath: topic.outputPath,
        label: topic.title,
        status: "queued" as const,
      })),
    });

    let pages: DocumentationPage[];
    let explorationFindings: ExplorationFindings[] = [];
    try {
      const docAgent = new DocumentationAgent(orchestrator.client as any);
      const exploreAgent = new ExplorationAgent(orchestrator.client as any);
      const genResult = await deps.generateDocumentation(
        docAgent,
        plan,
        cliOptions,
        (partial) => updateState(partial),
        exploreAgent,
      );
      pages = genResult.pages;
      explorationFindings = genResult.explorationFindings;

      // ── Step 10e: Merge phase (conditional) ────────────────────────────
      // If the destination directory already contains documentation, run the
      // MergeAgent to decide how to combine existing and generated content.
      // Only runs when existing docs are present. Merge failures are non-fatal
      // — if the merge fails, we keep the generated content as-is.
      // Reference: FR-008, FR-009, spec.md US4, plan.md Phase 6.
      if (genResult.existingDocs.length > 0) {
        try {
          const mergeAgent = new MergeAgent(orchestrator.client as any);
          pages = await deps.runMergePhase(
            mergeAgent,
            pages,
            genResult.existingDocs,
            absoluteDestination,
            resolve(cliOptions.source),
            cliOptions.concurrency,
            (partial) => updateState(partial),
            verboseLog,
          );
        } catch (mergeError: unknown) {
          // T046: Auth expiry during merge — propagate immediately.
          if (mergeError instanceof AuthExpiredError) {
            throw mergeError;
          }
          // Merge is best-effort — log a warning but don't fail the run.
          const mergeMessage =
            mergeError instanceof Error
              ? mergeError.message
              : String(mergeError);
          updateState({
            warnings: [`Merge phase failed: ${mergeMessage}`],
          });
        }
      }

      // ── Step 10f: Dedup phase (Phase 7) ────────────────────────────────
      // Post-generation deduplication pass: detect duplicated concepts across
      // pages and consolidate with cross-reference links. This is a P2 quality
      // enhancement — if it fails, we log a warning and continue (docs are
      // still usable without dedup).
      try {
        updateState({ phase: "dedup" });

        const dedupIndex = await deps.createDedupIndex();

        try {
          if (cliOptions.verbose) {
            const sectionCount = pages.reduce((sum, p) => sum + p.sections.length, 0);
            process.stderr.write(`[dedup] Embedding ${sectionCount} sections...\n`);
          }

          await deps.embedSections(dedupIndex, pages);
          const duplicates = await deps.findDuplicates(dedupIndex, pages);

          if (cliOptions.verbose) {
            process.stderr.write(`[dedup] Found ${duplicates.length} duplicate clusters\n`);
          }

          if (duplicates.length > 0) {
            const dedupAgent = new DeduplicationAgent(orchestrator.client as any);
            pages = await dedupAgent.run(
              pages,
              duplicates,
              absoluteDestination,
              verboseLog,
            );
          }

          updateState({
            dedupResult: { duplicatesFound: duplicates.length },
          });
        } finally {
          await deps.cleanupIndex(dedupIndex.tempDir);
        }
      } catch (dedupError: unknown) {
        // Dedup is best-effort — log a warning but don't fail the run.
        const dedupMessage =
          dedupError instanceof Error
            ? dedupError.message
            : String(dedupError);
        updateState({
          dedupResult: { duplicatesFound: 0 },
          warnings: [`Dedup phase failed: ${dedupMessage}`],
        });
      }

      // ── Step 10g: Indexing phase (Phase 8) ─────────────────────────────
      // Generate structural navigation documents: index.md, architecture.md,
      // topic-index.md. These tie all generated pages into a coherent hierarchy.
      // Each index file is generated independently so that a failure in one
      // (e.g., the architecture agent LLM call) does not prevent the others.
      {
        updateState({ phase: "indexing" });
        const indexFiles: string[] = [];

        // Table of contents (pure function, no LLM)
        try {
          const tocContent = deps.generateTableOfContents(plan, pages);
          await deps.writeTableOfContents(absoluteDestination, tocContent);
          indexFiles.push("index.md");
        } catch (tocErr: unknown) {
          const msg =
            tocErr instanceof Error ? tocErr.message : String(tocErr);
          updateState({
            warnings: [`Table of contents generation failed: ${msg}`],
          });
        }

        // Architecture overview (requires LLM session via orchestrator client)
        try {
          const archAgent = new ArchitectureAgent(
            orchestrator.client as any,
          );
          const archContent = await archAgent.run(
            {
              projectName,
              sourceRoot: resolve(cliOptions.source),
              destinationRoot: absoluteDestination,
              allFindings: explorationFindings,
              allGroupSummaries: plan.groups.map((topic) => ({
                id: topic.id,
                label: topic.title,
                outputPath: topic.outputPath,
                files: topic.group.files.map((f) => f.path),
              })),
              pages,
            },
            verboseLog,
          );
          await deps.writeArchitectureOverview(
            absoluteDestination,
            archContent,
          );
          indexFiles.push("architecture.md");
        } catch (archErr: unknown) {
          const msg =
            archErr instanceof Error ? archErr.message : String(archErr);
          updateState({
            warnings: [`Architecture overview generation failed: ${msg}`],
          });
        }

        // Topic index (pure function, no LLM)
        try {
          const topicContent = deps.generateTopicIndex(
            pages,
            plan.tsgTopics,
          );
          await deps.writeTopicIndex(absoluteDestination, topicContent);
          indexFiles.push("topic-index.md");
        } catch (topicErr: unknown) {
          const msg =
            topicErr instanceof Error
              ? topicErr.message
              : String(topicErr);
          updateState({
            warnings: [`Topic index generation failed: ${msg}`],
          });
        }

        if (indexFiles.length > 0) {
          updateState({ indexFiles });
        }
      }
    } finally {
      await orchestrator.shutdown();
    }

    // ── Step 10h: Complete phase ──────────────────────────────────────
    const completedAt = Date.now();
    const failedPages = pages.filter((p) => p.status === "failed");
    const warnings = failedPages.map(
      (p) => `Failed to generate: ${p.outputPath}${p.error ? ` (${p.error})` : ""}`,
    );

    updateState({
      phase: "complete",
      completedAt,
      completedSessions: pages.length - failedPages.length,
      failedSessions: failedPages.length,
      warnings,
    });

    // Wait for Ink to finish rendering
    await waitUntilExit();

    // ── Step 11: Set exit code ─────────────────────────────────────────
    const exitCode = getExitCode(pages);
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }

    return cliOptions;
  } catch (pipelineError: unknown) {
    // T048: Invalid API key — when --api-key was provided and the pipeline
    // fails with an auth error, produce the API-key-specific message.
    if (pipelineError instanceof AuthExpiredError && cliOptions.apiKey) {
      // Extract the provider ID from the model string (everything before "/").
      const providerID = cliOptions.model
        ? cliOptions.model.split("/")[0]!
        : pipelineError.providerName;
      const message = INVALID_API_KEY_ERROR.replace("{providerID}", providerID);
      process.stderr.write(message);
      process.exitCode = 2;
      await waitUntilExit();
      return null;
    }

    // T046: Auth expiry — show a clear, actionable message to stderr.
    if (pipelineError instanceof AuthExpiredError) {
      process.stderr.write(pipelineError.message);
      process.exitCode = 2;
      await waitUntilExit();
      return null;
    }

    // Fatal pipeline error — update dashboard to error state and exit with code 2.
    const completedAt = Date.now();
    const errorMessage =
      pipelineError instanceof Error
        ? pipelineError.message
        : String(pipelineError);

    updateState({
      phase: "error",
      completedAt,
      warnings: [errorMessage],
    });

    await waitUntilExit();
    process.exitCode = 2;
    return null;
  }
}

/**
 * Handle the `auth` subcommand.
 *
 * Validates the action argument, starts the OpenCode server, and dispatches
 * to the appropriate auth handler:
 *   - `login`  → `handleAuthLogin(client)` — interactive auth flow
 *   - `list`   → `handleAuthList(client)` — show connected providers
 *   - `logout` → `handleAuthLogout(client, target?)` — remove credentials
 *   - (none)   → defaults to `login`
 *
 * @param action — The auth action: "login", "list", "logout", or undefined.
 * @param target — Optional provider ID for `logout <id>`.
 * @param deps — Injectable dependencies (defaults to production implementations).
 * @returns The parsed `CLIOptions`, or `null` on validation error.
 */
export async function handleAuth(
  action: string | undefined,
  target: string | undefined,
  deps: Dependencies = defaultDeps,
): Promise<CLIOptions | null> {
  // Validate the action argument.
  const validActions = ["login", "list", "logout"];
  if (action && !validActions.includes(action)) {
    process.stderr.write(
      `Unknown auth action: "${action}". Valid actions: login, list, logout\n`,
    );
    process.exitCode = 2;
    return null;
  }

  const cliOptions: CLIOptions = {
    source: "./src",
    destination: "./docs",
    files: "**/*",
    concurrency: 5,
    model: undefined,
    apiKey: undefined,
    verbose: false,
    command: "auth",
    authAction: (action as CLIOptions["authAction"]) ?? undefined,
    authTarget: target,
  };

  // Start the OpenCode server for auth operations.
  const authPort = await deps.findFreePort();
  const { client, server } = await deps.createOpencode({ port: authPort });
  trackServer(() => server.close());

  try {
    // Dispatch to the appropriate auth handler.
    const resolvedAction = cliOptions.authAction ?? "login";

    switch (resolvedAction) {
      case "login":
        await deps.handleAuthLogin(client as any);
        break;
      case "list":
        await deps.handleAuthList(client as any);
        break;
      case "logout":
        await deps.handleAuthLogout(client as any, cliOptions.authTarget);
        break;
    }
  } finally {
    server.close();
    untrackServer();
  }

  return cliOptions;
}

// ── Program builder ────────────────────────────────────────────────────

/**
 * Build and return a configured Commander program.
 * Exported for testing — allows tests to call `buildProgram().parseAsync()`
 * without side effects from module-level parsing.
 *
 * @param deps — Injectable dependencies (defaults to production implementations).
 */
export function buildProgram(deps: Dependencies = defaultDeps): Command {
  const prog = new Command();

  prog
    .name("hemline")
    .description(
      "AI-powered documentation generator. Scans your source code and produces a complete, cross-referenced documentation site.",
    )
    .version(version, "-V, --version")
    .option(
      "-s, --source <path>",
      "Source directory to scan for files",
      "./src",
    )
    .option(
      "-d, --destination <path>",
      "Output directory for generated documentation",
      "./docs",
    )
    .option(
      "-f, --files <glob>",
      "Glob pattern to match source files",
      "**/*",
    )
    .option(
      "-c, --concurrency <n>",
      "Maximum parallel documentation sessions",
      (v: string) => {
        const n = parseInt(v, 10);
        if (Number.isNaN(n) || n < 1) {
          throw new Error("concurrency must be a positive integer");
        }
        return n;
      },
      5,
    )
    .option(
      "-m, --model <id>",
      "Model to use (e.g., opencode/gpt-5-nano, anthropic/claude-sonnet-4). Overrides stored preferences.",
    )
    .option(
      "-k, --api-key <key>",
      "API key for the provider specified in --model. Bypasses OAuth and interactive prompts.",
    )
    .option(
      "-v, --verbose",
      "Show detailed logs and LLM output on stderr",
      false,
    )
    .action(async (opts) => {
      await handleGenerate(opts, deps);
    });

  prog
    .command("auth [action] [target]")
    .description(
      "Manage authentication. Actions: login, list, logout. Use 'logout <id>' to remove a specific provider.",
    )
    .action(async (action: string | undefined, target: string | undefined) => {
      await handleAuth(action, target, deps);
    });

  return prog;
}

// ── Parse & run ────────────────────────────────────────────────────────

// Run the CLI when this module is the entry point.
// Use import.meta.url to detect direct invocation.
const scriptUrl = new URL(import.meta.url).pathname;
const isDirectRun =
  process.argv[1] !== undefined &&
  (scriptUrl === process.argv[1] ||
    scriptUrl === new URL(`file://${process.argv[1]}`).pathname);

if (isDirectRun) {
  const prog = buildProgram();
  prog.parseAsync(process.argv);
}
