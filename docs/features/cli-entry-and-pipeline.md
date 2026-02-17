# CLI Entry Point & Pipeline Orchestration

## Overview

This module group forms the backbone of hemline's command-line interface and documentation generation pipeline. It encompasses three files — `index.ts`, `orchestrator.ts`, and `server-utils.ts` — that together handle CLI argument parsing, authentication dispatch, OpenCode server lifecycle management, and the end-to-end pipeline that transforms source code into structured documentation.

The entry point (`index.ts`) uses Commander.js to parse CLI flags and route execution to either the `auth` subcommand or the main `generate` pipeline. The generate pipeline follows a strict ten-step sequence: CLI validation → preference loading → model resolution → OpenCode server startup → authentication → path resolution → dashboard rendering → discovery → grouping → planning → generation → deduplication → indexing → completion. The orchestrator (`orchestrator.ts`) manages OpenCode server instances with sandboxed permissions and coordinates parallel documentation generation across all planned topics using `p-limit` for concurrency control. Server utilities (`server-utils.ts`) provide ephemeral port discovery and automatic process cleanup to prevent zombie servers.

A dependency injection pattern (`Dependencies` interface) threads through both `handleGenerate` and `handleAuth`, making every external interaction — from server creation to file system access — substitutable for testing.

## Related Files

- **`src/index.ts`** — CLI entry point. Configures Commander.js with all options and the `auth` subcommand. Contains `handleGenerate()` (the full startup sequence and pipeline), `handleAuth()` (authentication subcommand dispatch), and `buildProgram()` (Commander program factory). Also defines the `Dependencies` interface for dependency injection.
- **`src/orchestrator.ts`** — OpenCode server lifecycle and parallel documentation generation. Exports `createOrchestrator()` to start a sandboxed server, `generateDocumentation()` to process all topics concurrently with retry logic, `generateAndWriteDoc()` for single-topic generation, and `getExitCode()` for result-based exit code calculation.
- **`src/server-utils.ts`** — Low-level server utilities. Provides `findFreePort()` for ephemeral port discovery, and `trackServer()` / `untrackServer()` for registering cleanup handlers that close servers on process exit or signal termination (SIGINT, SIGTERM).

## Detailed Explanation

### CLI Argument Parsing and Routing

`buildProgram()` constructs a Commander.js `Command` with the following options:

| Flag | Default | Purpose |
|------|---------|---------|
| `-s, --source <path>` | `./src` | Source directory to scan |
| `-d, --destination <path>` | `./docs` | Output directory for generated docs |
| `-f, --files <glob>` | `**/*` | Glob pattern for source file matching |
| `-c, --concurrency <n>` | `5` | Maximum parallel generation sessions |
| `-m, --model <id>` | — | Model override (e.g., `anthropic/claude-sonnet-4`) |
| `-k, --api-key <key>` | — | API key for the specified provider |
| `-v, --verbose` | `false` | Detailed logging to stderr |

The program registers two routes: the default action dispatches to `handleGenerate()`, while the `auth [action] [target]` subcommand dispatches to `handleAuth()`. Direct invocation detection uses `import.meta.url` comparison against `process.argv[1]` to avoid side effects when the module is imported programmatically (e.g., in tests).

### Dependency Injection Pattern

Both `handleGenerate()` and `handleAuth()` accept an optional `deps: Dependencies` parameter that defaults to `defaultDeps` — a bag of production implementations. The `Dependencies` interface maps every external interaction (server creation, authentication, file discovery, grouping, planning, generation, deduplication, indexing, and dashboard rendering) to a typed function slot. This design enables comprehensive unit testing without spawning real servers or hitting external APIs.

### The Generate Pipeline (Ten-Step Sequence)

`handleGenerate()` implements the full startup and generation sequence documented as T017/T025:

1. **Validation** — `--api-key` requires `--model`; exits with code 2 if violated.
2. **Preference Loading** — Reads `~/.config/hemline/preferences.json` for stored model preferences.
3. **Model Resolution** — `--model` flag takes precedence over stored preferences. The model string is parsed at the `/` delimiter into `{ providerID, modelID }`.
4. **Auth Server Startup** — A temporary OpenCode server is started on an ephemeral port (via `findFreePort()`) solely for authentication operations.
5. **API Key Injection** — If `--api-key` is provided, it is injected into the server via `injectApiKey()`.
6. **Auth State Detection** — `detectAuthState()` queries the server for connected providers and credentials.
7. **First-Run Flow** — If no credentials exist and no model was resolved (or a stored model was invalidated per T045), `handleFirstRun()` presents the interactive model selection prompt. If the user exits, the process terminates cleanly with code 0. If the Zen catalog is unreachable (T047), a clear error message is shown.
8. **Path Resolution** — Source and destination are resolved to absolute paths. The source directory is validated for existence (T043).
9. **Dashboard Startup** — The Ink-based terminal dashboard is initialized with a `ProgressState` and begins rendering phase transitions in real time.
10. **Pipeline Execution** — The core pipeline runs through six sub-phases:
    - **10a: Discovery** — `discoverFiles()` scans the source directory, filtering binary files. Exits with code 2 if no text files are found (T042).
    - **10b: Orchestrator Startup** — `createOrchestrator()` starts the generation server with sandboxed permissions.
    - **10c: Grouping** — The `GroupingAgent` attempts LLM-assisted file grouping; falls back to heuristic `groupFiles()` if unavailable.
    - **10d: Planning** — `createPlan()` produces a `DocumentationPlan` mapping groups to output topics.
    - **10e: Generation** — `generateDocumentation()` processes all topics in parallel (details below).
    - **10e (cont): Deduplication** — Post-generation dedup pass using vector embeddings to detect and consolidate duplicate concepts. Best-effort: failures are logged as warnings.
    - **10f: Indexing** — Generates `index.md`, `architecture.md`, and `topic-index.md` navigation documents. Also best-effort.
    - **10g: Completion** — Final progress update with timing and failure counts.

The auth server is explicitly closed in a `finally` block after step 7, freeing the port for the generation server started in step 10b. This two-server design isolates authentication concerns from the generation pipeline.

### Error Handling Strategy

The pipeline employs a layered error handling approach:

- **Auth errors** (`AuthExpiredError`, `InvalidApiKeyError`) — Detected during generation and propagated immediately. If `--api-key` was provided, a provider-specific error message is shown (T048). Otherwise, a general re-authentication message is displayed (T046).
- **Orchestrator startup failure** (T044) — Caught separately with port-conflict-specific hints.
- **Best-effort phases** (dedup, indexing) — Wrapped in independent try/catch blocks. Failures are recorded as warnings but do not affect the exit code or block other phases.
- **Fatal pipeline errors** — The outer catch in `handleGenerate()` updates the dashboard to an `error` phase and exits with code 2.

### OpenCode Server Lifecycle

`createOrchestrator()` in `orchestrator.ts` starts an OpenCode server with a security-hardened permission configuration:

```
permission: {
  edit: "deny",    // All file writes handled by hemline via fs.writeFile
  bash: "deny",    // No shell execution needed for doc generation
  webfetch: "deny" // No external URL fetching
}
```

This ensures the AI model cannot modify source files, execute arbitrary commands, or fetch external resources. All file output is handled by hemline's own `writeFile` calls, strictly confined to the resolved destination directory (FR-007).

When `modelID` is `"default"`, the `config.model` field is omitted entirely, allowing the server to use its built-in default model rather than rejecting an invalid `"provider/default"` string.

### Parallel Documentation Generation

`generateDocumentation()` uses `p-limit` to process all topics concurrently up to the configured concurrency limit (default: 5). For each topic:

1. The group status is updated to `"generating"` on the dashboard.
2. `generateAndWriteDoc()` creates documentation via the `DocumentationAgent`, then writes the output file using `fs.writeFile` with `mkdir({ recursive: true })` for path creation.
3. On failure, a single retry is attempted (FR-013). Auth errors (`AuthExpiredError`) bypass retry and propagate immediately.
4. If the retry also fails, a `DocumentationPage` with `status: "failed"` is returned — the group is marked as failed but does not block other groups.
5. Completed pages are pushed to a shared `GenerationContext.completedPages` array, making them available as cross-reference context for subsequently generated pages.

`Promise.allSettled()` ensures all groups are processed regardless of individual failures. After settlement, the results are scanned for `AuthExpiredError` rejections, which are re-thrown to trigger the pipeline-level auth error handler.

### Exit Code Semantics

`getExitCode()` maps generation results to process exit codes:

| Condition | Exit Code |
|-----------|-----------|
| All pages succeeded | `0` |
| Some pages failed, some succeeded | `1` |
| All pages failed or no pages generated | `2` |

### Server Cleanup and Port Management

`server-utils.ts` addresses two operational concerns:

- **Port conflicts** — `findFreePort()` binds a temporary TCP server to port `0` on `127.0.0.1`, reads the OS-assigned ephemeral port, and closes the server. This avoids the SDK's default port 4096, which may be held by a stale process from a previous run.
- **Zombie prevention** — `trackServer()` registers a cleanup function that is called on `process.exit`, `SIGINT`, and `SIGTERM`. Only one server is tracked at a time (matching the architecture where auth and generation servers run sequentially, not concurrently). `untrackServer()` clears the cleanup slot after explicit `server.close()` to prevent double-close on normal shutdown. Signal handlers re-raise the signal after cleanup so the process exits with the correct status code.

## Usage Examples
```typescript
// ── Example 1: Programmatic invocation of the generate pipeline ─────
import { handleGenerate, defaultDeps } from "./index.js";

const result = await handleGenerate(
  {
    source: "./src",
    destination: "./docs",
    files: "**/*.ts",
    concurrency: 3,
    model: "anthropic/claude-sonnet-4",
    verbose: true,
  },
  defaultDeps,
);

if (result === null) {
  console.error("Generation aborted or failed.");
} else {
  console.log(`Generated docs from ${result.source} to ${result.destination}`);
}

// ── Example 2: Running the CLI via buildProgram() ───────────────────
import { buildProgram } from "./index.js";

const program = buildProgram();
await program.parseAsync([
  "node", "hemline",
  "--source", "./lib",
  "--destination", "./out/docs",
  "--files", "**/*.{ts,tsx}",
  "--concurrency", "8",
  "--verbose",
]);

// ── Example 3: Auth subcommand dispatch ─────────────────────────────
import { handleAuth } from "./index.js";

// List connected providers
await handleAuth("list", undefined);

// Logout a specific provider
await handleAuth("logout", "anthropic");

// ── Example 4: Using the orchestrator directly ──────────────────────
import { createOrchestrator, generateDocumentation, getExitCode } from "./orchestrator.js";
import { DocumentationAgent } from "./agents/documentation-agent.js";

const orchestrator = await createOrchestrator(
  { providerID: "anthropic", modelID: "claude-sonnet-4" },
  { destinationPath: "/absolute/path/to/docs" },
);

try {
  const agent = new DocumentationAgent(orchestrator.client);
  const pages = await generateDocumentation(agent, plan, cliOptions, (state) => {
    console.log(`Phase: ${state.phase}, Completed: ${state.completedSessions}`);
  });

  const exitCode = getExitCode(pages);
  console.log(`Finished with exit code ${exitCode}`);
} finally {
  await orchestrator.shutdown();
}

// ── Example 5: Testing with dependency injection ────────────────────
import { handleGenerate, type Dependencies, defaultDeps } from "./index.js";

const testDeps: Dependencies = {
  ...defaultDeps,
  // Stub the server to avoid real network operations
  createOpencode: async ({ port }: { port: number }) => ({
    client: createMockClient(),
    server: { close: () => {} },
  }),
  findFreePort: async () => 9999,
  // Stub auth to skip interactive prompts
  detectAuthState: async () => ({
    hasCredentials: true,
    connectedProviders: [{ id: "test", authMethod: "api-key" }],
  }),
  // Stub discovery to return a fixed file list
  discoverFiles: async () => [
    { path: "src/main.ts", isBinary: false, sizeBytes: 500 },
  ],
  renderDashboard: () => ({
    updateState: () => {},
    waitUntilExit: async () => {},
  }),
};

const result = await handleGenerate(
  { source: "./src", destination: "./docs", files: "**/*", concurrency: 1 },
  testDeps,
);

// ── Example 6: Server utilities ─────────────────────────────────────
import { findFreePort, trackServer, untrackServer } from "./server-utils.js";

const port = await findFreePort();
console.log(`Using port ${port}`);

const { server } = await startSomeServer(port);
trackServer(() => server.close()); // Auto-cleanup on SIGINT/SIGTERM

try {
  // ... do work ...
} finally {
  server.close();
  untrackServer(); // Prevent double-close on normal exit
}
```

## Cross-References

- **[Authentication & User Preferences](./authentication-and-preferences.md)** — `handleGenerate()` delegates to `loadPreferences()`, `detectAuthState()`, `injectApiKey()`, `handleFirstRun()`, and `validateStoredModel()` from `auth.ts`. The `handleAuth()` function dispatches to `handleAuthLogin()`, `handleAuthList()`, and `handleAuthLogout()`. Error types `AuthExpiredError`, `InvalidApiKeyError`, and `ZenCatalogError` are imported from `auth.ts` for pipeline error handling.
- **[File Discovery & Grouping](./file-discovery-and-grouping.md)** — The pipeline invokes `discoverFiles()` from `discovery.ts` during phase 10a and `groupFiles()` from `grouping.ts` as a heuristic fallback during phase 10c. The `GroupingAgent` provides LLM-assisted grouping as the primary strategy.
- **[Documentation Generation](./documentation-generation.md)** — `createPlan()` from `planner.ts` produces the `DocumentationPlan` consumed by `generateDocumentation()`. The `DocumentationAgent` is instantiated by the pipeline and passed to the orchestrator. `getPageTemplate()` from `templates.ts` provides the prompt template for each session.
- **[Deduplication & Cross-Reference Indexing](./deduplication-and-indexing.md)** — Phase 10e uses `createDedupIndex()`, `embedSections()`, `findDuplicates()`, and `cleanupIndex()` from `dedup.ts`, along with the `DeduplicationAgent` and `ArchitectureAgent`. Phase 10f generates navigation documents via `generateTableOfContents()`, `writeTableOfContents()`, `writeArchitectureOverview()`, `generateTopicIndex()`, and `writeTopicIndex()` from `output.ts`.
- **[Terminal UI & Progress Display](./terminal-ui-and-progress.md)** — `renderDashboard()` from `progress.tsx` is called during phase 9 and receives `ProgressState` updates throughout the pipeline. The `updateState()` callback drives real-time phase transitions, group status changes, and warning display.
- **[Shared Types & Utilities](./shared-types-and-utilities.md)** — `CLIOptions`, `ModelSelection`, `DocumentationPage`, `DocumentationPlan`, `ProgressState`, `GroupStatus`, `GenerationContext`, and `GenerationSession` are all defined in `types.ts`. `server-utils.ts` provides `findFreePort()`, `trackServer()`, and `untrackServer()` used by both `index.ts` and `orchestrator.ts`.