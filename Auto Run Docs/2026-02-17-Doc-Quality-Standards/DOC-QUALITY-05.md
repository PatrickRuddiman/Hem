# Phase 05: User Story 3 — No Verbatim Source Code

This phase ensures that generated documentation never contains verbatim copies of project source code. The page template is revised to use a WHAT/WHY/HOW structure (removing the "Usage Examples" code block section), and all content-producing agent prompts are updated with explicit prohibitions against embedding source code. References use file path links only. The one exception: TSG pages may include operational commands, queries, and diagnostic scripts.

## Spec Kit Context

- **Feature:** 002-doc-quality-standards
- **Specification:** specs/002-doc-quality-standards/spec.md (User Story 3, FR-006, FR-007)
- **Plan:** specs/002-doc-quality-standards/plan.md (Page Template Changes)
- **Contracts:** specs/002-doc-quality-standards/contracts/page-template.md, specs/002-doc-quality-standards/contracts/documentation-agent-prompt.md

## Tasks

- [x] T016 [US3] Update page template in `src/templates.ts`. Read the current file and the page-template contract at `specs/002-doc-quality-standards/contracts/page-template.md`. (1) Replace `getPageTemplate()` to use the new WHAT/WHY/HOW structure: `Title → Overview (WHAT/WHY) → Source Files → Architecture & Design (HOW) → Key Concepts → Integration Details → Troubleshooting Links → Related Documentation`. Remove the "Usage Examples" section that contained TypeScript code blocks. (2) Update `formatPageFromTemplate()` to accept the revised `PageTemplateData` interface: remove handling of `examples` and `explanation` fields, add handling for new fields `architectureDesign`, `keyConcepts`, `integrationDetails` (optional), `diagrams` (optional), and `tsgLinks` (array of `{ title, path }`). The TSG links section should render as a bullet list of Markdown links. Verify with `npx tsc --noEmit src/templates.ts`.
  <!-- COMPLETED: Rewrote getPageTemplate() with WHAT/WHY/HOW structure (Overview, Source Files, Architecture and Design, Key Concepts, conditional Integration Details, conditional Troubleshooting, Related Documentation). Removed old PageTemplateData interface from templates.ts — now imported from types.ts. Rewrote formatPageFromTemplate() to handle architectureDesign, keyConcepts, integrationDetails (conditional), diagrams (conditional), tsgLinks (rendered as bullet list of Markdown links), crossReferences (renamed section to Related Documentation). Also updated parseRelatedFiles() and parseCrossReferences() in session.ts for backward compatibility with both old and new heading names. All 1483 tests pass, tsc --noEmit clean, build succeeds. -->

- [x] T017 [US3] Embed FR-006/FR-007 prohibition in DocumentationAgent prompt in `src/agents/documentation-agent.ts`. Read the current `buildPrompt()` method. Add explicit instructions that: (1) The agent MUST NOT embed verbatim project source code (no copying from `src/` or equivalent directories into fenced code blocks), (2) The agent MUST reference source files by path link only (e.g., `See [src/orchestrator.ts](src/orchestrator.ts)` or `Defined in src/orchestrator.ts:42`), (3) The agent MAY include operational commands, queries, and diagnostic scripts ONLY in TSG pages (pages with `level: "tsg"`), (4) If the agent needs to illustrate a concept, it should describe the pattern in prose rather than copying code. Verify with `npx tsc --noEmit src/agents/documentation-agent.ts`.
  <!-- COMPLETED: Expanded principle 3 in buildPrompt() from a brief "No verbatim source code" mention to a detailed FR-006/FR-007 prohibition section with four explicit rules: (1) MUST NOT embed verbatim source code / no copying from src/, (2) MUST reference by path link only with example formats, (3) MAY include operational code ONLY in TSG pages, (4) must describe patterns in prose instead of copying code. Added 5 new test cases covering each prohibition rule. All 1488 tests pass, tsc --noEmit clean, lint passes. -->

- [ ] T018 [P] [US3] Embed FR-006 prohibition in ArchitectureAgent prompt in `src/agents/architecture-agent.ts`. Read the current `buildPrompt()` method. Add explicit instruction that the agent MUST NOT include verbatim project source code in the architecture overview. All source references must be file path links (e.g., "The orchestration logic lives in `src/orchestrator.ts`"). Mermaid diagrams are permitted (they are generated, not copied from source). Verify with `npx tsc --noEmit src/agents/architecture-agent.ts`.

- [ ] T019 [P] [US3] Embed FR-006 prohibition in ExplorationAgent prompt in `src/agents/exploration-agent.ts`. Read the current `buildPrompt()` method. Add explicit instruction that exploration findings must reference code by file path + line number (e.g., `"context": "Call to AddApplicationInsights() in startup.ts:42"`), NOT by embedding code snippets. The `CodeQuestion.context` and `IntegrationDiscovery.sourceLocations` fields should contain path references, not code excerpts. Verify with `npx tsc --noEmit src/agents/exploration-agent.ts`.

## Completion

- [ ] Verify all modified files compile with `npx tsc --noEmit`
- [ ] Verify `npm run build` succeeds
