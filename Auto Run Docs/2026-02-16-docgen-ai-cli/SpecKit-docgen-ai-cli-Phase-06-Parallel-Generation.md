# Phase 06: Parallel Documentation Generation (US4)

This phase upgrades the serial documentation generation from Phase 04 to parallel execution using `p-limit` with configurable concurrency. Multiple file groups will be processed simultaneously, significantly reducing total generation time for large codebases. The Ink dashboard will show multiple active spinners during concurrent processing. This is a P2 enhancement that depends on Phase 04 (US1 Core Generation) being complete.

## Spec Kit Context

- **Feature:** 001-docgen-ai-cli
- **Specification:** specs/001-docgen-ai-cli/spec.md (User Story 4, lines 68-80)
- **Plan:** specs/001-docgen-ai-cli/plan.md (Concurrency Model, lines 289-308)
- **Data Model:** specs/001-docgen-ai-cli/data-model.md (GenerationSession, ProgressState, GroupStatus)
- **CLI Contract:** specs/001-docgen-ai-cli/contracts/cli-interface.md (Progress Display, lines 148-189)

## Tasks

- [x] T030 [US4] Implement parallel generation in `src/orchestrator.ts`. Refactor `generateDocumentation()` to replace the serial `for` loop with parallel execution: (1) Import `pLimit` from `p-limit`, (2) Create a limiter with `pLimit(options.concurrency)` (default: 5), (3) Replace the sequential iteration with `Promise.allSettled(plan.groups.map(topic => limit(() => generateAndWriteDoc(client, topic, context, destinationPath, onProgress))))`, where `generateAndWriteDoc` is an extracted helper that handles a single group (generate, write file, update progress), (4) Process the `Promise.allSettled()` results: fulfilled results are successful pages, rejected results are failures, (5) Each parallel call should still update progress via `onProgress` independently (the Ink dashboard handles concurrent state updates). Ensure `GenerationContext.completedPages` is updated atomically (push to a shared array after each completion). Reference: FR-006, plan.md lines 289-308.

- [x] T031 [US4] Update the Ink dashboard for concurrent display in `src/progress.ts`. Modify the `GenerationDashboard` and `GroupRow` components to correctly display multiple simultaneously active groups: (1) Multiple rows can show the spinner icon + "Generating..." at the same time (not just one), (2) The `groupStatuses` array in `ProgressState` is the source of truth — each `GroupStatus` has its own `status` field that updates independently, (3) Ensure the dashboard re-renders correctly when multiple status updates arrive in rapid succession (React batching handles this), (4) Add a counter showing active sessions: e.g., `"[generation] 7/14 complete (3 active)"`. The visual format should match `contracts/cli-interface.md` lines 157-169 where multiple spinners and checkmarks coexist. Reference: FR-012, plan.md lines 310-351.
  <!-- COMPLETED: Updated the generation phase description in PIPELINE_PHASES to dynamically count active (generating) groups and display "(N active)" suffix. GroupRow and GenerationDashboard already supported multiple simultaneous spinners. Added 10 tests covering concurrent display and active counter behavior. -->

- [x] T032 [US4] Implement resilient parallel execution in `src/orchestrator.ts`. Ensure the parallel generation is fault-tolerant: (1) `Promise.allSettled()` already prevents one failure from blocking others — verify this is used (not `Promise.all()`), (2) The retry logic from T026 should still work within each parallel task: on first failure, retry once before marking as failed, (3) Failed groups should not affect the progress or execution of other groups, (4) After all promises settle, collect results: map fulfilled results to successful `DocumentationPage[]`, extract failed group info from rejected results, (5) Update progress state with final `completedSessions` and `failedSessions` counts, (6) Add warning messages for each failed group to the progress state's `warnings` array. Reference: FR-013, spec.md US4 scenario 2.
  <!-- COMPLETED: Verified all 6 resilience sub-requirements were already implemented in orchestrator.ts (Promise.allSettled at line 257, retry logic lines 304-381, result collection lines 387-409, warnings lines 411-423). Added 9 dedicated T032 tests covering: failure isolation across groups, retry within parallel tasks, accurate session counts, per-group warnings with error details, fulfilled/rejected result mapping, independent progress tracking, no-warning-on-success, and concurrent multi-failure with retry scenarios. All 687 tests pass, npx tsc compiles cleanly. -->

## Completion

- [x] Verify `npx tsc` compiles without errors
- [x] Verify the orchestrator uses `p-limit` with the configured concurrency level
- [x] Verify `Promise.allSettled()` is used (not `Promise.all()`) so failures don't block other sessions
