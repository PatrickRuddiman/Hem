# Phase 06: User Story 2 — Structured Documentation Hierarchy

This phase implements the full documentation hierarchy: TSG templates, TSG planning in the planner, TSG folder output structure, and bidirectional linking between feature/layer pages and TSGs. After this phase, hemline produces documentation with overview pages (WHAT/WHY), organized sub-sections (features, layers), and a dedicated `tsgs/` folder with bidirectional links.

## Spec Kit Context

- **Feature:** 002-doc-quality-standards
- **Specification:** specs/002-doc-quality-standards/spec.md (User Story 2, FR-003, FR-004, FR-005)
- **Plan:** specs/002-doc-quality-standards/plan.md (Output Structure Changes)
- **Contracts:** specs/002-doc-quality-standards/contracts/page-template.md, specs/002-doc-quality-standards/contracts/output-structure.md

## Tasks

- [x] T020 [US2] Add TSG template to `src/templates.ts`. Read the current file and the page-template contract at `specs/002-doc-quality-standards/contracts/page-template.md`. Implement two new exported functions: (1) `getTSGTemplate(): string` — returns a Markdown template string with the TSG structure: `Title → Symptoms → Diagnosis → Resolution → Prevention → Related Documentation`. (2) `formatTSGFromTemplate(data: TSGTemplateData): string` — takes a `TSGTemplateData` object (defined in Phase 01 types) and formats it into the TSG template. The Symptoms section should render as a bullet list. The Resolution section may include operational command code blocks (fenced with appropriate language tags). The Related Documentation section should render as a bullet list of Markdown links from `data.relatedDocs`. Verify with `npx tsc --noEmit src/templates.ts`.
  > **Completed:** Added `getTSGTemplate()` and `formatTSGFromTemplate()` to `src/templates.ts`. Both functions follow the TSG page template contract. The `TSGTemplateData` type is re-exported from `types.ts`. Added 25 tests covering all sections, edge cases (empty arrays, special characters, multiple code blocks), and conditional rendering. All 65 template tests pass; `npx tsc --noEmit src/templates.ts` compiles cleanly.

- [ ] T021 [US2] Update `src/planner.ts` to support TSG planning. Read the current file. Add logic to plan TSG topics based on exploration findings: (1) For each `IntegrationDiscovery` that has troubleshooting-category questions in the exploration findings, create a TSG `PlannedTopic` entry with `level: "tsg"`. (2) For each `ComplexitySignal` that indicates potential operational issues, suggest a TSG topic. (3) Add TSG entries to `DocumentationPlan.tsgTopics`. (4) TSG topics should be named after problem domains (e.g., "Database Connectivity", "Authentication Failures"), not features (per output-structure contract naming convention). (5) Populate `tsgSymptoms` for each TSG topic based on the operational questions discovered. Read `specs/002-doc-quality-standards/contracts/output-structure.md` for naming conventions. Verify with `npx tsc --noEmit src/planner.ts`.

- [ ] T022 [US2] Update `src/output.ts` to create TSG folder and generate revised index files. Read the current file and the output-structure contract at `specs/002-doc-quality-standards/contracts/output-structure.md`. (1) Add `tsgs/` folder creation in the output directory (create it alongside `features/` and `layers/`). (2) Update `index.md` generation to include a "Troubleshooting Guides" section with links to all TSG pages in the `tsgs/` folder. (3) Update `topic-index.md` generation to include TSG entries in the alphabetical index, tagged or grouped so they're distinguishable from feature/layer docs. The output structure should match: `docs/ → index.md, architecture.md, topic-index.md, features/, layers/, tsgs/`. Verify with `npx tsc --noEmit src/output.ts`.

- [ ] T023 [US2] Implement bidirectional TSG linking in `src/agents/documentation-agent.ts`. Read the current `buildPrompt()` method. Update the prompt to instruct the agent: (1) In feature and layer pages, include a "Troubleshooting" section near the bottom that links to relevant TSGs (e.g., `For connectivity issues, see [Database Connectivity TSG](../tsgs/database-connectivity.md)`). (2) In TSG pages, include a "Related Documentation" section that links back to the feature/layer pages that reference this TSG (e.g., `See also: [Database Feature](../features/database.md)`). (3) Use relative path links that work within the output directory structure. This implements FR-005 (bidirectional TSG links). Verify with `npx tsc --noEmit src/agents/documentation-agent.ts`.

- [ ] T024 [US2] Update `src/output.ts` to handle TSG output paths. Read the current file. Ensure that `DocumentationPage` objects with `level: "tsg"` are written to the `tsgs/` subdirectory instead of `features/` or `layers/`. Use kebab-case naming for TSG files (e.g., `tsgs/database-connectivity.md`, `tsgs/authentication-failures.md`) per the output-structure contract naming convention. Update any path resolution logic to handle the three output subdirectories: `features/`, `layers/`, `tsgs/`. Verify with `npx tsc --noEmit src/output.ts`.

## Completion

- [ ] Verify all modified files compile with `npx tsc --noEmit`
- [ ] Verify `npm run build` succeeds
