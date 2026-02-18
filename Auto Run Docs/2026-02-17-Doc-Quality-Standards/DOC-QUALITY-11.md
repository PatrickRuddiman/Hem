# Phase 11: Polish & Cross-Cutting Concerns

This phase handles cross-cutting improvements and end-to-end verification. It adds the exploration phase display to the progress dashboard, verifies the full pipeline integration, fixes any compilation or test issues, and runs a smoke test to confirm the complete output structure.

## Spec Kit Context

- **Feature:** 002-doc-quality-standards
- **Specification:** specs/002-doc-quality-standards/spec.md (all user stories)
- **Plan:** specs/002-doc-quality-standards/plan.md (Revised Pipeline Phases)
- **Contracts:** specs/002-doc-quality-standards/contracts/output-structure.md

## Tasks

- [x] T038 Update `src/progress.ts` to display exploration phase. Read the current file. Add exploration phase status to the Ink dashboard: (1) When `ProgressState.phase` is `"exploration"`, display a per-group exploration progress view similar to the existing generation phase display. (2) Use the `ProgressState.explorationStatuses` array (type: `GroupStatus[]`) to show each group's exploration status (pending, in-progress, complete, failed). (3) Show a summary count (e.g., `Exploring: 3/8 groups complete`). (4) Follow the existing Ink component patterns and styling in the file. Verify with `npx tsc --noEmit src/progress.ts`.
<!-- T038 completed: Added exploration phase to PIPELINE_PHASES (between planning and generation), created ExplorationDashboard component, wired into App component, added exploration logging to LogDashboard with per-group start/complete/fail tracking. 28 new tests added across dashboard-components.test.tsx and log-dashboard.test.tsx. All 1855 tests pass, build succeeds. -->

- [x] T039 Verify end-to-end pipeline integration in `src/orchestrator.ts`. Read the entire orchestrator file and verify the full pipeline runs correctly in order: discovery → grouping → planning → exploration (Phase A) → generation (Phase B) → architecture → merge (conditional) → dedup → indexing. Specifically verify: (1) `Promise.allSettled` is used for exploration phase so individual failures don't abort the pipeline. (2) Failed explorations are logged as warnings but processing continues. (3) Exploration findings from successful results are correctly collected and passed to documentation and architecture agents. (4) The merge phase only runs when `existingDocs.length > 0`. (5) Progress state transitions correctly through all phases including the new `"exploration"` and `"merge"` phases. (6) All agent sessions use the correct agent name in `sendPrompt()`. Fix any issues found. Verify with `npx tsc --noEmit src/orchestrator.ts`.
<!-- T039 completed: Verified all 6 checkpoints. Found merge phase was never wired into src/index.ts — added runMergePhase import, Dependencies interface entry, defaultDeps entry, and conditional merge step (Step 10e) between generation and dedup. Updated test helpers (createMockDeps, plus 11 inline generateDocumentation mock overrides across pipeline-wiring, dedup-pipeline, and indexing-pipeline test files) to include existingDocs: []. All 1855 tests pass, tsc --noEmit succeeds. -->

- [x] T040 Run `npm run build` and fix any TypeScript compilation errors across all modified files. Run the build command, inspect any errors, and fix them. Common issues to look for: (1) Import paths for new files (`exploration-agent.ts`, `merge-agent.ts`). (2) Interface mismatches where callers of modified functions haven't been updated. (3) Missing type exports from `src/types.ts`. (4) Incompatible `sendPrompt()` call signatures. Iterate until `npm run build` succeeds with zero errors.
<!-- T040 completed: `npm run build` (tsc) succeeds with zero errors on first run — no compilation issues found. All import paths, interface contracts, type exports, and sendPrompt() signatures are consistent across the codebase. Verified `npm test` also passes all 1855 tests with no regressions. -->

- [x] T041 Run `npm test` and fix any test failures caused by changed interfaces or agent signatures. Run the test suite, inspect failures, and fix them. Common issues: (1) Tests that construct `PageTemplateData` objects without the new required fields (`architectureDesign`, `keyConcepts`, `tsgLinks`). (2) Tests that call `sendPrompt()` and need to accommodate the new optional third parameter. (3) Tests that assert on prompt content and need updating for new prompt sections. (4) Mock objects that need new fields from modified interfaces. Iterate until all tests pass.
<!-- T041 completed: All 1855 tests across 48 test files pass with zero failures. No test fixes were needed — all PageTemplateData constructions, sendPrompt() calls, prompt assertions, and mock objects are already consistent with current interfaces. `npm run build` (tsc) also succeeds with zero errors. -->

- [ ] T042 Run quickstart.md smoke test. Execute `npx hemline -s ./src -d ./test-docs` (or the equivalent command from `specs/002-doc-quality-standards/quickstart.md`) against the hemline source code itself. Verify the output directory `./test-docs` contains: (1) `index.md` — table of contents with links to all sections including TSGs. (2) `architecture.md` — architecture overview with at least one Mermaid diagram. (3) `topic-index.md` — alphabetical index including TSG entries. (4) `features/` directory with feature documentation pages. (5) `layers/` directory with layer documentation pages. (6) `tsgs/` directory with troubleshooting guide pages. (7) Bidirectional links between feature pages and TSG pages. (8) No verbatim source code in feature/layer pages (TSG operational commands are OK). (9) All pages follow Google style guide (ATX headings, single H1, informative links). After verification, clean up: `rm -rf ./test-docs`. Report any issues found and fix them.

## Completion

- [ ] Verify `npm run build` succeeds with zero errors
- [ ] Verify `npm test` passes all tests
- [ ] Verify smoke test output structure matches the expected output-structure contract
