# Phase 08: User Story 6 — Rich Diagrams for Complex Relationships

This phase adds Mermaid diagram generation support for complex system relationships. The ArchitectureAgent always generates a system topology diagram and additional diagrams based on complexity signals. The DocumentationAgent generates per-page diagrams when warranted. The template system is updated to render diagrams properly.

## Spec Kit Context

- **Feature:** 002-doc-quality-standards
- **Specification:** specs/002-doc-quality-standards/spec.md (User Story 6, FR-011, FR-017)
- **Plan:** specs/002-doc-quality-standards/plan.md (Mermaid Diagram Policy)
- **Contracts:** specs/002-doc-quality-standards/contracts/architecture-agent-prompt.md, specs/002-doc-quality-standards/contracts/documentation-agent-prompt.md, specs/002-doc-quality-standards/contracts/page-template.md

## Tasks

- [x] T029 [US6] Update ArchitectureAgent prompt in `src/agents/architecture-agent.ts` to generate Mermaid diagrams. Read the current `buildPrompt()` method and the architecture-agent-prompt contract at `specs/002-doc-quality-standards/contracts/architecture-agent-prompt.md`. Add diagram generation instructions: (1) **Always generate** a system topology diagram showing service interactions (use Mermaid `flowchart` or `graph` syntax). (2) **Generate additional diagrams** based on complexity signals in the exploration findings: ER diagrams for 5+ database tables (use `erDiagram`), sequence diagrams for 3+ interacting services (use `sequenceDiagram`), flowcharts for data flows (use `flowchart`). (3) **Every diagram** must be accompanied by a prose description explaining what it depicts — never a bare diagram. (4) Use Mermaid syntax inside fenced code blocks with ` ```mermaid ` language tag. (5) **Never generate** forced or empty diagrams for simple systems — only when `ComplexitySignal` data supports it. Verify with `npx tsc --noEmit src/agents/architecture-agent.ts`.
  > **Completed**: Updated quality standard #3 and "How to work" step 3 in `buildPrompt()` with explicit Mermaid syntax types (`flowchart`/`graph`, `erDiagram`, `sequenceDiagram`), complexity thresholds (5+ tables, 3+ services), fenced code block syntax requirements, and prohibition against forced/empty diagrams. Added 10 new unit tests covering all 5 requirements. All 1715 tests pass, `tsc` and `npm run build` succeed.

- [x] T030 [US6] Update DocumentationAgent prompt in `src/agents/documentation-agent.ts` to generate Mermaid diagrams. Read the current `buildPrompt()` method and the documentation-agent-prompt contract at `specs/002-doc-quality-standards/contracts/documentation-agent-prompt.md`. Add quality standard #5 instructions: (1) Include diagrams ONLY when complexity warrants it — check for `ComplexitySignal.diagramType` in the exploration findings for this group. (2) When a diagram is warranted, generate it using the suggested `diagramType` from the complexity signal (flowchart, sequence, er, c4, or state). (3) Every diagram must be accompanied by a prose description explaining what it shows. (4) Place diagrams in the "Architecture and Design" section of the page template. (5) Do NOT generate diagrams for simple CRUD endpoints, single-file modules, or configuration-only files. Verify with `npx tsc --noEmit src/agents/documentation-agent.ts`.
  > **Completed**: Expanded quality standard #5 and "How to work" step 4 in `buildPrompt()` with explicit Mermaid diagram type mappings (`flowchart`/`graph`, `sequenceDiagram`, `erDiagram`, C4 extension, `stateDiagram-v2`), `ComplexitySignal.diagramType` checking, fenced code block syntax requirements, "Architecture and Design" section placement, prose description requirement, and prohibition against diagrams for simple CRUD/single-file/config-only files. Added 10 new unit tests covering all 5 requirements. All 1724 tests pass, `tsc` and `npm run build` succeed.

- [ ] T031 [US6] Update `src/templates.ts` to support diagram rendering. Read the current `formatPageFromTemplate()` function. Ensure it handles the optional `diagrams` field in `PageTemplateData`: (1) When `diagrams` is provided (non-empty string), insert the Mermaid code blocks in the "Architecture and Design" section of the rendered page. (2) Add proper blank lines before and after Mermaid code blocks per Google style guide. (3) If `diagrams` is undefined or empty, the "Architecture and Design" section should still render (with just the `architectureDesign` prose) but without any diagram blocks. (4) Ensure the Mermaid blocks are fenced with ` ```mermaid ` and ` ``` ` on their own lines. Verify with `npx tsc --noEmit src/templates.ts`.

## Completion

- [ ] Verify all modified files compile with `npx tsc --noEmit`
- [ ] Verify `npm run build` succeeds
