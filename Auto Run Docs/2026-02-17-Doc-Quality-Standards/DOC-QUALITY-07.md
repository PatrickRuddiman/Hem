# Phase 07: User Story 5 — Google Documentation Style Guide

This phase embeds the Google Markdown style guide rules into all four content-producing agent prompts. After this phase, all generated documentation will follow consistent formatting: ATX-style headings, a single H1 per page, informative link titles, 4-space list nesting, Markdown over HTML, and proper document layout. All four tasks in this phase are parallelizable since each modifies a different agent file.

## Spec Kit Context

- **Feature:** 002-doc-quality-standards
- **Specification:** specs/002-doc-quality-standards/spec.md (User Story 5, FR-010)
- **Plan:** specs/002-doc-quality-standards/plan.md (Google Style Guide Enforcement)
- **Contracts:** specs/002-doc-quality-standards/contracts/documentation-agent-prompt.md, specs/002-doc-quality-standards/contracts/architecture-agent-prompt.md, specs/002-doc-quality-standards/contracts/exploration-agent-prompt.md, specs/002-doc-quality-standards/contracts/merge-agent-prompt.md

## Tasks

- [x] T025 [P] [US5] Embed Google style guide rules in ExplorationAgent prompt in `src/agents/exploration-agent.ts`. Read the current `buildPrompt()` method. Add a "Style Guide Reference" section to the prompt's output instructions with the following rules: (1) Use ATX-style headings (`#` syntax), never Setext. (2) Single H1 per document (the document title). (3) Use informative link titles (never "click here" or "link"). (4) 4-space indent for nested lists. (5) Prefer Markdown over HTML (no `<br>`, `<b>`, `<table>` etc.). (6) Keep documents short and focused. These rules should be in the section that instructs the agent about output format, so the exploration findings `summary` field follows these conventions. Verify with `npx tsc --noEmit src/agents/exploration-agent.ts`.
  > **Completed**: Added "## Style Guide Reference" section with all 6 rules to `buildPrompt()`, placed immediately before the "## Output format" section. Added 8 new tests covering each rule and section ordering. All 1627 tests pass. `npx tsc --noEmit` clean for exploration-agent.ts.

- [x] T026 [P] [US5] Embed Google style guide rules in DocumentationAgent prompt in `src/agents/documentation-agent.ts`. Read the current `buildPrompt()` method. Add the full style guide reference section as quality standard #4 with rules: (1) ATX-style headings only. (2) Single H1 per page (the document title). (3) Informative link titles (e.g., `[Database configuration](features/database.md)` not `[click here](features/database.md)`). (4) 4-space indent for nested lists. (5) Markdown over HTML — no HTML tags where Markdown suffices. (6) Document layout: title → introduction → body. Add TOC for documents with 4+ sections. (7) Prefer short, focused documents over monolithic pages. (8) Add blank line before and after headings, lists, and code blocks. Reference `specs/002-doc-quality-standards/contracts/documentation-agent-prompt.md` for exact placement. Verify with `npx tsc --noEmit src/agents/documentation-agent.ts`.
  > **Completed**: Updated quality standard #4 in `buildPrompt()` to include all 8 Google Markdown style guide rules. Added informative link title example, document layout with TOC rule, and blank lines rule. Added 10 new tests covering each individual rule and section ordering. All 1637 tests pass. `npx tsc --noEmit` and `npm run build` both clean.

- [ ] T027 [P] [US5] Embed Google style guide rules in ArchitectureAgent prompt in `src/agents/architecture-agent.ts`. Read the current `buildPrompt()` method. Add the style guide reference section with the same rules as T026 (ATX headings, single H1, informative links, 4-space nesting, Markdown over HTML, proper layout, short focused sections). The architecture overview is a longer document, so also include the rule about adding a table of contents when the document has 4+ sections. Reference `specs/002-doc-quality-standards/contracts/architecture-agent-prompt.md`. Verify with `npx tsc --noEmit src/agents/architecture-agent.ts`.

- [ ] T028 [P] [US5] Embed Google style guide rules in MergeAgent prompt in `src/agents/merge-agent.ts`. Note: The MergeAgent file may not exist yet — if it doesn't exist, create a placeholder comment in this task and note that T032 (Phase 09) creates the full MergeAgent. If the file does exist (created ahead of schedule), read it and add the instruction that merged content must be reformatted to follow the Google style guide if existing content uses different formatting. Specifically: (1) Convert any Setext headings to ATX. (2) Ensure single H1. (3) Replace "click here" links with informative titles. (4) Normalize list indentation to 4-space. (5) Replace HTML with Markdown equivalents. Reference `specs/002-doc-quality-standards/contracts/merge-agent-prompt.md` merge principle #4. If the file doesn't exist, create a stub file `src/agents/merge-agent.ts` with a TODO comment and a minimal exported class skeleton that the full implementation in T032 will replace. Verify with `npx tsc --noEmit`.

## Completion

- [ ] Verify all modified agent files compile with `npx tsc --noEmit`
- [ ] Verify `npm run build` succeeds
