#!/usr/bin/env node

/**
 * CLI entry point for docgen-ai.
 *
 * Configures Commander.js with all options, the `auth` subcommand, and
 * dispatches to either auth handling or the main generation pipeline.
 *
 * Reference: FR-001, FR-022a, contracts/cli-interface.md lines 7-33, 193-215.
 */

import { Command } from "commander";
import { createRequire } from "node:module";
import type { CLIOptions } from "./types.js";

// ── Version ────────────────────────────────────────────────────────────

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };

// ── Handlers ───────────────────────────────────────────────────────────

/**
 * Handle the default generate command.
 * Parses CLI flags into a `CLIOptions` object, validates constraints,
 * and dispatches to the generation pipeline (placeholder for now).
 */
export async function handleGenerate(opts: {
  source: string;
  destination: string;
  files: string;
  concurrency: number;
  model?: string;
  apiKey?: string;
}): Promise<CLIOptions | null> {
  // Validate: --api-key requires --model.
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

  // Placeholder: Pipeline wiring will be completed in Phase 04 (T017).
  console.log("Pipeline would start here");
  console.log("Options:", JSON.stringify(cliOptions, null, 2));
  return cliOptions;
}

/**
 * Handle the `auth` subcommand.
 * Validates the action argument and dispatches to the appropriate handler.
 */
export async function handleAuth(
  action: string | undefined,
  target: string | undefined,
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

  // Placeholder: Auth handlers will be wired in T016/T017.
  console.log("Auth command:", cliOptions.authAction ?? "no action");
  if (cliOptions.authTarget) {
    console.log("Target:", cliOptions.authTarget);
  }
  return cliOptions;
}

// ── Program builder ────────────────────────────────────────────────────

/**
 * Build and return a configured Commander program.
 * Exported for testing — allows tests to call `buildProgram().parseAsync()`
 * without side effects from module-level parsing.
 */
export function buildProgram(): Command {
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
      await handleGenerate(opts);
    });

  prog
    .command("auth [action] [target]")
    .description(
      "Manage authentication. Actions: login, list, logout. Use 'logout <id>' to remove a specific provider.",
    )
    .action(async (action: string | undefined, target: string | undefined) => {
      await handleAuth(action, target);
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
