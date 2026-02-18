# Phase 04: User Story 1 — Answer the Questions Code Asks

This phase embeds quality standard #1 into all three agent prompts that produce content: ExplorationAgent, DocumentationAgent, and ArchitectureAgent. After this phase, hemline documentation will go beyond surface-level descriptions to answer the operational, conceptual, architectural, and troubleshooting questions that integrations, services, and dependencies naturally raise.

## Spec Kit Context

- **Feature:** 002-doc-quality-standards
- **Specification:** specs/002-doc-quality-standards/spec.md (User Story 1)
- **Plan:** specs/002-doc-quality-standards/plan.md
- **Contracts:** specs/002-doc-quality-standards/contracts/exploration-agent-prompt.md, specs/002-doc-quality-standards/contracts/documentation-agent-prompt.md, specs/002-doc-quality-standards/contracts/architecture-agent-prompt.md

## Tasks

- [x] T013 [US1] Embed quality standard #1 (answer the questions code asks) in ExplorationAgent prompt in `src/agents/exploration-agent.ts`. Read the current `buildPrompt()` method. Add or update the prompt instructions to ensure the agent: (1) identifies at least 2 operational questions per integration discovered (e.g., "Where is telemetry data stored?", "How do I access the dashboard?", "How do I rotate secrets?"), (2) categorizes each question as `operational`, `conceptual`, `architectural`, or `troubleshooting` using the `CodeQuestion.category` field, (3) suggests sources where answers might be found (e.g., "Azure Application Insights docs", "AWS Secrets Manager console"), (4) populates the `operationalQuestions` array in each `IntegrationDiscovery`. Reference the exploration-agent-prompt contract at `specs/002-doc-quality-standards/contracts/exploration-agent-prompt.md` for exact prompt language. Verify with `npx tsc --noEmit src/agents/exploration-agent.ts`.
  > **Completed**: Added "Quality Standard: Answer the Questions Code Asks" section to `buildPrompt()` with explicit instructions for all 4 requirements. Enhanced "How to explore" step 3 with category definitions and source suggestions. Added step 4 with integration-specific operational question examples (database, monitoring, secrets, messaging). Strengthened "Output format" key rules. Added 6 new unit tests covering the new prompt content. All 1447 tests pass. No new TypeScript errors introduced (pre-existing errors in auth.ts/index.ts/planner.ts remain).

- [ ] T014 [US1] Embed quality standard #1 in DocumentationAgent prompt in `src/agents/documentation-agent.ts`. Read the current `buildPrompt()` method. Add or update the prompt instructions to ensure the agent: (1) answers EVERY question from the exploration findings passed in as context — do not leave questions unanswered, (2) uses `webfetch` to research answers from official documentation URLs provided in `IntegrationDiscovery.officialDocsUrl`, (3) addresses HOW to access, query, monitor, and troubleshoot each integration — not just "this is configured here", (4) for database integrations: covers access methods, backup procedures, connectivity troubleshooting, (5) for monitoring integrations: covers dashboard access, useful queries specific to the application, data retention. Reference the documentation-agent-prompt contract at `specs/002-doc-quality-standards/contracts/documentation-agent-prompt.md` section on "Answer every question". Verify with `npx tsc --noEmit src/agents/documentation-agent.ts`.

- [ ] T015 [US1] Embed quality standard #1 in ArchitectureAgent prompt in `src/agents/architecture-agent.ts`. Read the current `buildPrompt()` method. Add or update the prompt instructions to ensure the agent: (1) synthesizes operational questions across all groups into the architecture overview, identifying system-wide patterns (e.g., all services use the same monitoring platform), (2) links to specific feature pages for detailed answers rather than duplicating content, (3) addresses cross-cutting concerns raised by exploration findings (e.g., "How does the system handle secrets rotation across all services?"). Reference the architecture-agent-prompt contract at `specs/002-doc-quality-standards/contracts/architecture-agent-prompt.md`. Verify with `npx tsc --noEmit src/agents/architecture-agent.ts`.

## Completion

- [ ] Verify all three modified files compile with `npx tsc --noEmit`
- [ ] Verify `npm run build` succeeds
