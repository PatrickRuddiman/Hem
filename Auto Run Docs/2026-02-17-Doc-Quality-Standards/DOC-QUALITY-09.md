# Phase 09: User Story 4 — Merge with Existing Documentation

This phase implements the MergeAgent and the conditional merge pipeline phase. When documentation already exists in the destination directory, hemline reads, assesses, and merges rather than overwriting. This preserves accurate existing content, updates stale content, and adds new sections without duplication.

## Spec Kit Context

- **Feature:** 002-doc-quality-standards
- **Specification:** specs/002-doc-quality-standards/spec.md (User Story 4, FR-008, FR-009)
- **Plan:** specs/002-doc-quality-standards/plan.md (Merge Strategy)
- **Data Model:** specs/002-doc-quality-standards/data-model.md (MergeDecision)
- **Contracts:** specs/002-doc-quality-standards/contracts/merge-agent-prompt.md

## Tasks

- [x] T032 [US4] Create `src/agents/merge-agent.ts` (or complete the implementation if a stub was created in Phase 07 T028). Read existing agent files to follow the established pattern. Read the merge-agent-prompt contract at `specs/002-doc-quality-standards/contracts/merge-agent-prompt.md`. Implement the `MergeAgent` class with: (1) Constructor that takes a `SessionClient` parameter. (2) Static `buildPrompt(generatedContent: string, existingContent: string, outputPath: string): string` pure function that constructs the merge prompt. The prompt must include the 5 merge principles from the contract: preserve accurate content, update stale content, add missing sections, mark deprecated content, maintain consistent style. The prompt must include the decision matrix: `use-generated` (no existing file or existing is fully stale), `preserve-existing` (existing is accurate and complete), `merge` (both have valuable content), `mark-deprecated` (feature no longer in codebase), `remove` (content is entirely obsolete). (3) Async `run(generatedContent: string, existingContent: string, outputPath: string): Promise<MergeDecision>` method that creates a session, sends the prompt with `agent: "hemline-merge"`, and parses the JSON response into a `MergeDecision` object. Export the class. Verify with `npx tsc --noEmit src/agents/merge-agent.ts`.
  > **Completed**: The MergeAgent was already substantially implemented in a prior phase (T028) as a "stub" that turned out to be a full implementation. Removed stale TODO(T032) comments. Verified: constructor takes `SessionClient`, `buildPrompt` includes all 5 merge principles + decision matrix, `run` creates session with `agent: "hemline-merge"`, parses JSON into `MergeDecision`, and `extractDecision` validates required fields. All 59 merge-agent tests pass. `npm run build` succeeds. All 1737 tests pass.

- [ ] T033 [US4] Add existing docs detection to `src/orchestrator.ts`. Read the current file. Before the merge phase (after documentation generation and architecture overview are complete), add logic to: (1) Scan the destination directory for existing `.md` files using `fast-glob` (already a dependency). (2) Read the content of each existing `.md` file using `fs.readFile`. (3) Build the `existingDocs` array (`Array<{ path: string; content: string }>`) and attach it to the `GenerationContext`. (4) Set a flag indicating whether merge is needed (i.e., `existingDocs.length > 0`). Handle errors gracefully — if the destination directory doesn't exist yet, skip the merge phase. Verify with `npx tsc --noEmit src/orchestrator.ts`.

- [ ] T034 [US4] Implement merge phase in `src/orchestrator.ts`. Read the current file. Add Phase 6 (merge with existing docs) that runs conditionally when `existingDocs.length > 0`. For each generated page that has a corresponding existing file at the same relative path: (1) Create a MergeAgent session via `mergeAgent.run(generatedContent, existingContent, outputPath)`. (2) Apply the merge decision: `use-generated` → write generated content as-is, `preserve-existing` → keep existing content (copy it to the generated pages array), `merge` → write `mergedContent` from the MergeDecision, `mark-deprecated` → add a deprecation notice header to existing content, `remove` → skip writing this file (effectively deleting it from output). (3) For existing files with no corresponding generated page, run MergeAgent to decide between `mark-deprecated` and `remove`. (4) Track merge results in `ProgressState.mergeResult` (preserved, updated, added counts). Use `p-limit` for concurrency control on merge sessions. Import `MergeAgent` from the new file. Verify with `npx tsc --noEmit src/orchestrator.ts`.

- [ ] T035 [US4] Update `src/progress.ts` to display merge phase. Read the current file. Add merge phase status to the Ink dashboard: (1) When `ProgressState.phase` is `"merge"`, display a merge progress indicator. (2) Show the merge result counts: `Preserved: X | Updated: Y | Added: Z` from `ProgressState.mergeResult`. (3) If no merge is needed (no existing docs), skip displaying the merge phase entirely. Follow the existing Ink component patterns in the file. Verify with `npx tsc --noEmit src/progress.ts`.

## Completion

- [ ] Verify all modified and new files compile with `npx tsc --noEmit`
- [ ] Verify `npm run build` succeeds
