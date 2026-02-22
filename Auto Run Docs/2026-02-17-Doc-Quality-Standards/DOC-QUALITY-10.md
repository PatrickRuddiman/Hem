# Phase 10: User Story 7 — Style/Brand Guidelines Documentation

This phase adds discovery and documentation of style guides, brand guidelines, and design system artifacts found in the codebase. The ExplorationAgent is updated to look for these artifacts, and the DocumentationAgent is updated to generate documentation covering their purpose, location, and compliance instructions.

## Spec Kit Context

- **Feature:** 002-doc-quality-standards
- **Specification:** specs/002-doc-quality-standards/spec.md (User Story 7, FR-012)
- **Plan:** specs/002-doc-quality-standards/plan.md
- **Data Model:** specs/002-doc-quality-standards/data-model.md (StyleGuideReference)

## Tasks

- [x] T036 [US7] Update ExplorationAgent prompt in `src/agents/exploration-agent.ts` to discover style guides. Read the current `buildPrompt()` method. Add or update the exploration step that discovers style guides (this should be step #5 or similar in the prompt's exploration workflow). The prompt must instruct the agent to look for: (1) `.editorconfig` files (coding style). (2) ESLint configuration files (`.eslintrc.*`, `eslint.config.*`). (3) Prettier configuration files (`.prettierrc.*`, `prettier.config.*`). (4) Stylelint configuration files (`.stylelintrc.*`). (5) Brand asset directories (e.g., `assets/brand/`, `public/brand/`, directories containing logo files, color palette definitions). (6) Design token files (e.g., `tokens.json`, `design-tokens.*`, CSS custom property files). (7) Any `STYLE_GUIDE.md`, `BRAND.md`, `CONTRIBUTING.md` with style sections. For each discovered artifact, populate a `StyleGuideReference` object with `name`, `filePath`, `type` (one of: `coding-style`, `brand`, `design-system`, `linter`, `formatter`, `other`), and `description`. If no style guides are found, return an empty `styleGuides` array (do not generate placeholders). Verify with `npx tsc --noEmit src/agents/exploration-agent.ts`.
  > Completed: Expanded step 6 in `buildPrompt()` with detailed instructions for all 7 artifact categories. Added 10 new tests covering each artifact type, empty array behavior, and field requirements. `npx tsc --noEmit` passes, `npm test` passes (1817/1817), `npm run build` passes.

- [x] T037 [US7] Update DocumentationAgent prompt in `src/agents/documentation-agent.ts` to document style guides. Read the current `buildPrompt()` method. Add quality standard #6 instructions: (1) When `styleGuides` are present in the exploration findings for this group, generate documentation covering each guide's purpose, file location, and compliance instructions (how a developer should follow or configure it). (2) If multiple style guides are found across the codebase, consider creating a dedicated "Development Standards" section in the relevant feature or layer page. (3) For linter/formatter configs, document what rules are enforced and how to run the tools. (4) For brand assets, document where they are, what they contain, and usage guidelines if discoverable. (5) If no `styleGuides` are in the findings, omit the section entirely — do not generate placeholder content. Verify with `npx tsc --noEmit src/agents/documentation-agent.ts`.
  > Completed: Expanded quality standard #6 in `buildPrompt()` with detailed FR-012 instructions covering all 5 subtask requirements: per-guide purpose/location/compliance, "Development Standards" section for multiple guides, linter/formatter tool instructions, brand asset documentation, design system/token documentation, coding style documentation, and explicit omit-when-empty rule. Added 10 new tests covering each instruction category, FR-012 label, section ordering, and styleGuides array reference. Updated 1 existing test to match renamed label. `npm run build` passes, `npm test` passes (1827/1827).

## Completion

- [x] Verify all modified files compile with `npx tsc --noEmit`
  > Verified: `npx tsc --noEmit` completed with zero errors on 2026-02-17.
- [x] Verify `npm run build` succeeds
  > Verified: `npm run build` (tsc) completed with zero errors on 2026-02-17.
