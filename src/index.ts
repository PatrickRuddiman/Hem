#!/usr/bin/env node

/**
 * CLI entry point for docgen-ai.
 *
 * Configures Commander.js with all options, the `auth` subcommand, and
 * dispatches to either auth handling or the main generation pipeline.
 *
 * Implements the full startup sequence (T017):
 *   1. Parse CLI args
 *   2. If auth subcommand → dispatch and exit
 *   3. If --api-key without --model → exit with error
 *   4. Load preferences
 *   5. If --model flag → override preferences
 *   6. Start OpenCode server via createOpencode()
 *   7. If --api-key → inject via injectApiKey()
 *   8. detectAuthState()
 *   9. If no credentials and no model override → handleFirstRun()
 *  10. Proceed to pipeline (placeholder for Phase 04)
 *
 * Reference: FR-001, FR-022a, contracts/cli-interface.md lines 7-33, 193-215,
 *            plan.md lines 141-152 (Startup Sequence).
 */

import { Command } from "commander";
import { createRequire } from "node:module";
import type { CLIOptions, ModelSelection } from "./types.js";
import {
  loadPreferences,
  detectAuthState,
  injectApiKey,
  handleFirstRun,
  handleAuthLogin,
  handleAuthList,
  handleAuthLogout,
} from "./auth.js";
import { createOpencode } from "@opencode-ai/sdk";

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
  loadPreferences: typeof loadPreferences;
  detectAuthState: typeof detectAuthState;
  injectApiKey: typeof injectApiKey;
  handleFirstRun: typeof handleFirstRun;
  handleAuthLogin: typeof handleAuthLogin;
  handleAuthList: typeof handleAuthList;
  handleAuthLogout: typeof handleAuthLogout;
}

/** Default (production) dependency bag. */
export const defaultDeps: Dependencies = {
  createOpencode,
  loadPreferences,
  detectAuthState,
  injectApiKey,
  handleFirstRun,
  handleAuthLogin,
  handleAuthList,
  handleAuthLogout,
};

// ── Handlers ───────────────────────────────────────────────────────────

/**
 * Handle the default generate command.
 *
 * Implements the full startup sequence:
 *   1. Parse CLI flags into `CLIOptions`, validate constraints.
 *   2. Load preferences via `loadPreferences()`.
 *   3. If `--model` flag provided, use it (override preferences).
 *   4. Start OpenCode server via `createOpencode()`.
 *   5. If `--api-key` provided, inject it via `injectApiKey()`.
 *   6. Call `detectAuthState(client)`.
 *   7. If no credentials and no model override → call `handleFirstRun(client)`.
 *      If returns null → exit with code 0.
 *   8. Proceed to pipeline (placeholder for Phase 04).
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
  },
  deps: Dependencies = defaultDeps,
): Promise<CLIOptions | null> {
  // ── Step 1: Validate --api-key requires --model ────────────────────
  if (opts.apiKey && !opts.model) {
    process.stderr.write(
      "--api-key requires --model to specify which provider to use.\n" +
        "  Example: npx docgen-ai --model anthropic/claude-sonnet-4 --api-key sk-ant-xxx\n",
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
    command: "generate",
    authAction: undefined,
    authTarget: undefined,
  };

  // ── Step 2: Load preferences ───────────────────────────────────────
  const preferences = await deps.loadPreferences();

  // ── Step 3: Resolve model (--model flag overrides preferences) ─────
  let resolvedModel: ModelSelection | undefined;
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
  }

  // ── Step 4: Start OpenCode server ──────────────────────────────────
  const { client, server } = await deps.createOpencode();

  try {
    // ── Step 5: Inject API key if provided ─────────────────────────────
    if (cliOptions.apiKey && cliOptions.model) {
      await deps.injectApiKey(client as any, cliOptions.model, cliOptions.apiKey);
    }

    // ── Step 6: Detect auth state ──────────────────────────────────────
    const authState = await deps.detectAuthState(client as any);

    // ── Step 7: First-run flow if needed ───────────────────────────────
    if (!authState.hasCredentials && !resolvedModel) {
      const firstRunResult = await deps.handleFirstRun(client as any);
      if (firstRunResult === null) {
        // User chose "exit" — clean shutdown.
        process.exitCode = 0;
        return null;
      }
      resolvedModel = firstRunResult;
    }

    // ── Step 8: Proceed to pipeline (placeholder for Phase 04) ────────
    console.log("Pipeline would start here");
    return cliOptions;
  } finally {
    // Always close the server when done (or on error).
    server.close();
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
    command: "auth",
    authAction: (action as CLIOptions["authAction"]) ?? undefined,
    authTarget: target,
  };

  // Start the OpenCode server for auth operations.
  const { client, server } = await deps.createOpencode();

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
    .name("docgen-ai")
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
