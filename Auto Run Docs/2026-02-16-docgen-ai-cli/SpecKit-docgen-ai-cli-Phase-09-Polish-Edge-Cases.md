# Phase 09: Polish & Edge Cases

This phase handles error edge cases, TTY fallback for non-interactive environments, and the final smoke test. Every common failure mode should produce a clear, actionable error message. The Ink dashboard should degrade gracefully when output is piped. After this phase, docgen-ai is production-ready with robust error handling across all user scenarios.

## Spec Kit Context

- **Feature:** 001-docgen-ai-cli
- **Specification:** specs/001-docgen-ai-cli/spec.md (Edge Cases, lines 114-128)
- **Plan:** specs/001-docgen-ai-cli/plan.md
- **CLI Contract:** specs/001-docgen-ai-cli/contracts/cli-interface.md (Error Messages, lines 193-215; Exit Codes, lines 36-41)

## Tasks

- [x] T042 [P] Handle edge case in `src/index.ts`: no files match the glob pattern. After `discoverFiles()` returns, check if the result contains zero non-binary files. If so, print error message: `"No files found matching pattern \"{globPattern}\" in {sourcePath}\n  Check your --source and --files options."` and exit with code 2. Reference: spec.md line 119, contracts/cli-interface.md line 194.
  <!-- COMPLETED: Added zero non-binary files check after discoverFiles() in handleGenerate(). Writes error to stderr with glob pattern and absolute source path, sets exitCode=2, calls waitUntilExit(), returns null. 7 new tests added covering: empty results, binary-only results, correct error message format, pipeline short-circuit, waitUntilExit call, server cleanup, and normal flow with text files present. All 894 tests pass. -->

- [x] T043 [P] Handle edge case in `src/index.ts`: source directory doesn't exist. Before calling `discoverFiles()`, check if the source directory exists using `fs.access()` or `fs.stat()`. If it doesn't exist, print error message: `"Source directory {sourcePath} does not exist."` and exit with code 2. Reference: spec.md edge cases, contracts/cli-interface.md line 200.
  <!-- COMPLETED: Added checkSourceExists to Dependencies interface for testability. In handleGenerate(), after resolving absolute paths (Step 8) and before starting the Ink dashboard (Step 9), calls deps.checkSourceExists(absoluteSource). On failure, writes error to stderr with the resolved absolute source path, sets exitCode=2, and returns null. Server cleanup is ensured via the existing try/finally block. 7 new tests added covering: exitCode=2 on missing dir, correct error message format with resolved path, pipeline short-circuit (no discoverFiles/groupFiles/createPlan/etc.), no dashboard rendered, server cleanup, normal flow when dir exists, and correct absolute path passed to checkSourceExists. All 901 tests pass. -->

- [ ] T044 [P] Handle edge case in `src/orchestrator.ts`: OpenCode server fails to start. In `createOrchestrator()`, wrap the `createOpencode()` call in a try/catch. On failure, print error message: `"Failed to start OpenCode server: {error.message}\n  This may be a Node.js version issue (requires 20+) or a network problem.\n  Run with DEBUG=1 for detailed logs."` and exit with code 2. Reference: spec.md line 117, contracts/cli-interface.md lines 201-203.

- [ ] T045 [P] Handle edge case in `src/auth.ts`: stored preferences reference a nonexistent model. In `loadPreferences()` or during startup, after loading preferences, validate the stored model by checking if it's still available via the provider. Create a helper `validateStoredModel(client: any, prefs: UserPreferences): Promise<boolean>` that calls `client.config.providers()` and checks if the stored provider/model combination is valid. If invalid, print warning: `"Model \"{providerID}/{modelID}\" is no longer available.\n  Run \`npx docgen-ai\` without --model to select a new model."` and fall back to the first-run prompt. Reference: spec.md line 123, contracts/cli-interface.md lines 208-209.

- [ ] T046 [P] Handle edge case in `src/auth.ts`: OAuth token expired. In `detectAuthState()` or when making the first API call, detect authentication failures (HTTP 401/403 from the provider). Create a helper `isAuthExpired(error: unknown): boolean` that checks error codes. When detected, print: `"Authentication expired for {providerName}.\n  Run \`npx docgen-ai auth login\` to re-authenticate."` and exit with code 2. Reference: spec.md line 124, contracts/cli-interface.md lines 205-206.

- [ ] T047 [P] Handle edge case in `src/auth.ts`: Zen catalog unreachable. In `fetchFreeModels()`, when the fetch to `https://opencode.ai/zen/v1/models` fails (network error, timeout, non-200 status), print: `"Could not reach OpenCode Zen model catalog.\n  Check your internet connection, or log in with an existing provider:\n  npx docgen-ai auth login"` and return an empty array or throw depending on whether this was the user's only auth path. Reference: spec.md line 122, contracts/cli-interface.md lines 211-213.

- [ ] T048 [P] Handle edge case in `src/auth.ts`: invalid `--api-key`. In `injectApiKey()` or after key injection, attempt to use the key by making a test call. If the provider returns an auth failure, print: `"Authentication failed for provider \"{providerID}\".\n  Please verify your API key is correct and has not expired."` and exit with code 2. This doesn't need to be a separate test call — it can be detected when the first actual generation session fails with an auth error. Add detection logic in `generateDocForGroup()` in `src/session.ts` to distinguish auth errors from other failures. Reference: spec.md line 127, contracts/cli-interface.md.

- [ ] T049 Implement TTY detection and log-style fallback in `src/progress.ts`. Add TTY detection at the top of `renderDashboard()`: check `process.stdout.isTTY`. If NOT a TTY (piped output, CI environment, etc.): (1) Instead of rendering the Ink React app, use simple `console.log()` calls for each phase transition, (2) Create a `LogDashboard` class or set of functions that output: `"[discovery] Found {n} files ({m} binary skipped)"`, `"[grouping] {n} groups ({f} feature, {l} layer)"`, `"[planning] {n} documentation pages planned"`, `"[generation] Starting {outputPath}..."` / `"[generation] Completed {outputPath}"` / `"[generation] Failed {outputPath}: {error}"`, `"[dedup] {n} duplicate concepts consolidated"`, `"[indexing] Generated index.md, architecture.md, topic-index.md"`, `"Done: {n} pages generated in {time}"`, (3) Return the same `{ updateState, waitUntilExit }` interface so the pipeline code doesn't need to change. Reference: plan.md line 331, FR-012.

- [ ] T050 Run the smoke test: (1) Build the project with `npm run build`, (2) Verify `npx tsc` completes without errors, (3) Verify `node dist/index.js --help` shows the complete help text with all flags and the auth subcommand, (4) Verify `node dist/index.js --api-key test` (without --model) exits with code 2, (5) Verify the output structure would match `contracts/cli-interface.md` by tracing through the code to confirm: index.ts wires auth → discovery → grouping → planning → generation → dedup → indexing, output files go to `features/` and `layers/` subdirectories, and exit codes are correctly set. Note: A full end-to-end test against a real codebase with LLM calls is outside the scope of automated testing but should be done manually.

## Completion

- [ ] Verify `npx tsc` compiles without errors
- [ ] Verify `npm run build` succeeds
- [ ] Verify `node dist/index.js --help` displays complete help text
