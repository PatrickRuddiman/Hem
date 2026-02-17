# Phase 08: Hierarchical Documentation Structure (US6)

This phase generates the navigation and structural documents that make the documentation browsable: a table of contents (`index.md`), an architecture overview (`architecture.md`), and a topic index (`topic-index.md`). These are the final output artifacts that tie all generated documentation pages into a coherent, navigable hierarchy. This is a P3 enhancement that depends on Phase 04 (US1) and benefits from Phase 07 (US5 dedup) being complete first.

## Spec Kit Context

- **Feature:** 001-docgen-ai-cli
- **Specification:** specs/001-docgen-ai-cli/spec.md (User Story 6, lines 98-109)
- **Plan:** specs/001-docgen-ai-cli/plan.md (Pipeline Phases, lines 129-134)
- **Data Model:** specs/001-docgen-ai-cli/data-model.md (DocumentationPlan, HierarchyNode, PlannedTopic)
- **CLI Contract:** specs/001-docgen-ai-cli/contracts/cli-interface.md (Output Structure, lines 44-63)

## Tasks

- [x] T038 [P] [US6] Implement table of contents generation in `src/output.ts`. Add to the existing `src/output.ts` file: `generateTableOfContents(plan: DocumentationPlan, pages: DocumentationPage[]): string` that: (1) Traverses the `HierarchyNode` tree from the `DocumentationPlan`, (2) Generates a Markdown `index.md` with: an H1 title (`{projectName} Documentation`), a brief intro paragraph, a link to `architecture.md`, a link to `topic-index.md`, then a nested list structure following the hierarchy — "Features" section with links to each feature page, "Layers" section with links to each layer page, (3) Each link includes the page title and a brief one-line description, (4) Uses relative paths for all links (e.g., `./features/user.md`), (5) Marks failed/missing pages with a note. Also create `writeTableOfContents(destinationPath: string, content: string): Promise<void>` that writes the TOC to `{destinationPath}/index.md`. Reference: FR-010, contracts/cli-interface.md lines 44-63.
  > **Completed:** Implemented `generateTableOfContents()` with recursive `renderHierarchyNode()` helper and `writeTableOfContents()`. Added 18 unit tests covering hierarchy traversal, failed/missing page annotations, flat fallback, relative paths, and file write. All 821 tests pass, `tsc --noEmit` clean.

- [x] T039 [P] [US6] Implement architecture overview generation in `src/output.ts`. Add: `generateArchitectureOverview(client: any, plan: DocumentationPlan, pages: DocumentationPage[]): Promise<string>` that: (1) Creates an OpenCode session via `client.session.create()`, (2) Sends a prompt that includes: the list of all file groups with their labels and file paths, the documentation plan hierarchy, summaries of generated pages (first 200 chars of each page's content), (3) Instructs the LLM to generate an `architecture.md` that serves as the top-level entry point: system overview, key components/modules, how they interact, links to detailed documentation pages, (4) Returns the generated Markdown string. Also create `writeArchitectureOverview(destinationPath: string, content: string): Promise<void>` that writes to `{destinationPath}/architecture.md`. Reference: FR-017, contracts/cli-interface.md lines 44-63.
  > **Completed:** Implemented `generateArchitectureOverview()` using `SessionClient` type, `buildArchitecturePrompt()` (pure, testable prompt builder), `extractArchitectureMarkdown()` helper, and `writeArchitectureOverview()`. Also added `renderHierarchyForPrompt()` for hierarchy-to-text conversion in prompts. Added 18 unit tests covering prompt construction (file groups, hierarchy, page summaries, edge cases), session lifecycle (create, prompt, error handling, empty response, fence stripping), and file write. All 849 tests pass, `tsc --noEmit` clean.

- [x] T040 [US6] Implement topic index generation in `src/output.ts`. Add: `generateTopicIndex(pages: DocumentationPage[]): string` that: (1) Collects all concepts from all pages' `PageSection.concepts` arrays and `CrossReference` entries, (2) Creates an alphabetically sorted index mapping each concept to the page(s) that discuss it, (3) Generates a Markdown `topic-index.md` with: H1 title "Topic Index", an intro paragraph, then an alphabetical list where each entry shows the concept name and links to all pages covering it (e.g., `- **UserModel** — [User Feature](./features/user.md), [Models Layer](./layers/models.md)`), (4) Uses relative paths for all links. Also create `writeTopicIndex(destinationPath: string, content: string): Promise<void>`. Reference: FR-010.
  > **Completed:** Implemented `generateTopicIndex()` with case-insensitive concept deduplication, cross-reference target association, and `writeTopicIndex()`. Added 18 unit tests covering concept collection from sections and cross-references, alphabetical sorting, page deduplication per concept, failed page exclusion, empty/whitespace concept filtering, case-insensitive merging, and file write. All 869 tests pass, `tsc --noEmit` clean.

- [ ] T041 [US6] Wire the indexing phase into the pipeline in `src/index.ts`. Update the main pipeline to add an indexing phase after dedup: (1) Update progress to `phase: "indexing"`, (2) Call `generateTableOfContents()` and `writeTableOfContents()`, (3) Call `generateArchitectureOverview()` and `writeArchitectureOverview()` (this requires the OpenCode client), (4) Call `generateTopicIndex()` and `writeTopicIndex()`, (5) Update progress with `indexFiles: ["index.md", "architecture.md", "topic-index.md"]`, (6) Update progress to `phase: "complete"` with `completedAt` timestamp, (7) Handle errors gracefully — if indexing fails, log a warning but still report success for the documentation pages that were generated. Reference: plan.md lines 129-134 (Phase 6: Index Generation).

## Completion

- [ ] Verify `npx tsc` compiles without errors
- [ ] Verify the indexing phase is wired into the pipeline after dedup
- [ ] Verify all three index files (`index.md`, `architecture.md`, `topic-index.md`) would be generated in the destination directory
