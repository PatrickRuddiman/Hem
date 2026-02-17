# Tasks: Documentation Quality Standards & Agent Prompt System

**Input**: Design documents from `/specs/002-doc-quality-standards/`
**Prerequisites**: plan.md (required), spec.md (required), research.md, data-model.md, contracts/

**Tests**: Not requested in the feature specification. Test tasks are omitted.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (e.g., US1, US2, US3)
- Include exact file paths in descriptions

## Path Conventions

- **Single project**: `src/`, `tests/` at repository root

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Project initialization and type system foundation shared by all user stories

- [ ] T001 Add new type interfaces to `src/types.ts`: `ExplorationFindings`, `CodeQuestion`, `IntegrationDiscovery`, `ComplexitySignal`, `StyleGuideReference`, `MergeDecision`, `AgentPermissionConfig`, `TSGPage` as defined in data-model.md
- [ ] T002 Modify existing type interfaces in `src/types.ts`: add `tsgTopics` and `explorationRequired` to `DocumentationPlan`, add `"tsg"` to `PlannedTopic.level` union and `tsgSymptoms` optional field, add `explorationFindings`, `groupFindings`, and `existingDocs` to `GenerationContext`, add `"exploration"` and `"merge"` to `ProgressState.phase` union plus `explorationStatuses` and `mergeResult` fields
- [ ] T003 Modify `PageTemplateData` in `src/types.ts`: remove `examples` and `explanation` fields, update `overview` semantics to WHAT/WHY, add `architectureDesign`, `keyConcepts`, `integrationDetails`, `diagrams`, and `tsgLinks` fields. Add `TSGTemplateData` interface as defined in page-template contract

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core infrastructure that MUST be complete before ANY user story can be implemented

**CRITICAL**: No user story work can begin until this phase is complete

- [ ] T004 Add `agent?: string` option to `SessionClient.sendPrompt()` in `src/session.ts`: extend the method signature from `(sessionId, prompt)` to `(sessionId, prompt, options?)` where options includes `{ agent?: string }`, and pass `agent` to the SDK `session.prompt()` body
- [ ] T005 Define the `READ_ONLY_BASH` permission constant in `src/orchestrator.ts`: create the bash allowlist object (`cat *`, `head *`, `tail *`, `grep *`, `find *`, `ls *`, `wc *`, `file *`, `tree *`, `du *` → allow, `*` → deny) as a module-level constant for reuse by all agent permission configs

**Checkpoint**: Foundation ready — user story implementation can now begin in parallel

---

## Phase 3: User Story 8 — Tool-Based Exploration (Priority: P1) MVP

**Goal**: Agent prompts use tools efficiently without passing entire file bodies. Introduces per-agent permissions, agent selection, ExplorationAgent, and two-phase pipeline.

**Independent Test**: Inspect agent prompt code to verify prompts instruct the agent to use tools rather than embedding file contents. Verify ExplorationAgent launches in plan mode (read-only). Verify per-agent permission configs in orchestrator.

### Implementation for User Story 8

- [ ] T006 [P] [US8] Create `src/agents/exploration-agent.ts`: implement `ExplorationAgent` class following the established pattern (constructor takes `SessionClient`, static `buildPrompt()` pure function, `run()` creates session → sends prompt with `agent: "hemline-explore"` → parses JSON response to `ExplorationFindings`). Prompt must follow the exploration-agent-prompt contract
- [ ] T007 [P] [US8] Configure per-agent permission profiles in `src/orchestrator.ts`: replace the global `permission` object in `createOpencode()` config with per-agent `agent` configs for all 6 agents (`hemline-explore`, `hemline-doc`, `hemline-arch`, `hemline-group`, `hemline-dedup`, `hemline-merge`) using the permission matrix from research.md (exploration/doc/arch get bash allowlist + webfetch allow; group gets bash allowlist + webfetch deny; dedup gets bash deny + webfetch deny; merge gets bash allowlist + webfetch deny)
- [ ] T008 [US8] Refactor `src/orchestrator.ts` to implement two-phase pipeline: split the current single-phase generation into Phase A (all ExplorationAgents in parallel via `Promise.allSettled` + `p-limit`) and Phase B (all DocumentationAgents in parallel), passing all collected `ExplorationFindings[]` from Phase A as context to Phase B. Architecture agent runs after Phase B using all findings
- [ ] T009 [US8] Update `src/agents/documentation-agent.ts` to remove file content embedding: remove the lines that embed full file contents in the prompt (current lines ~204-207), replace with file path list only, and add instructions for the agent to use tools to read files on demand. Update `buildPrompt()` to accept `ExplorationFindings` context and pass `agent: "hemline-doc"` in `run()`
- [ ] T010 [US8] Update `src/agents/architecture-agent.ts` to use tool-based exploration: modify `buildPrompt()` to accept `ExplorationFindings[]` as input, remove any file content embedding, add instructions to use tools, and pass `agent: "hemline-arch"` in `run()`
- [ ] T011 [P] [US8] Update `src/agents/grouping-agent.ts` to use per-agent permission: modify `run()` to pass `agent: "hemline-group"` in `sendPrompt()` call
- [ ] T012 [P] [US8] Update `src/agents/deduplication-agent.ts` to use per-agent permission: modify `run()` to pass `agent: "hemline-dedup"` in `sendPrompt()` call

**Checkpoint**: At this point, US8 should be fully functional — agents use tools for exploration, per-agent permissions are enforced, and the two-phase pipeline is operational

---

## Phase 4: User Story 1 — Answer the Questions Code Asks (Priority: P1)

**Goal**: Agent prompts instruct the LLM to go beyond surface-level descriptions and answer the operational and conceptual questions that integrations, services, and dependencies naturally raise.

**Independent Test**: Run hemline against a project with known integrations (e.g., a project that uses a secrets manager and a telemetry service) and verify the output documentation addresses operational questions beyond basic "this is configured here."

### Implementation for User Story 1

- [ ] T013 [US1] Embed quality standard #1 (answer the questions code asks) in ExplorationAgent prompt in `src/agents/exploration-agent.ts`: ensure the prompt instructs the agent to identify at least 2 operational questions per integration discovered, categorize questions as operational/conceptual/architectural/troubleshooting, and suggest sources for answers — per exploration-agent-prompt contract
- [ ] T014 [US1] Embed quality standard #1 in DocumentationAgent prompt in `src/agents/documentation-agent.ts`: ensure the prompt instructs the agent to answer every question from the exploration findings, research answers via webfetch to official docs, and address HOW to access/query/monitor/troubleshoot each integration — per documentation-agent-prompt contract section on "Answer every question"
- [ ] T015 [US1] Embed quality standard #1 in ArchitectureAgent prompt in `src/agents/architecture-agent.ts`: ensure the prompt instructs the agent to synthesize operational questions across groups into the architecture overview, linking to feature pages for detailed answers — per architecture-agent-prompt contract

**Checkpoint**: US1 operational — documentation now answers questions beyond "this is configured"

---

## Phase 5: User Story 3 — No Verbatim Source Code (Priority: P1)

**Goal**: Documentation never contains verbatim copies of project source code. References use file paths. TSGs may include operational commands.

**Independent Test**: Scan hemline's output for fenced code blocks and verify none contain verbatim copies of project source files. TSG pages may contain command/query code blocks.

### Implementation for User Story 3

- [ ] T016 [US3] Update page template in `src/templates.ts`: replace `getPageTemplate()` to use the new WHAT/WHY/HOW structure from page-template contract, removing the "Usage Examples" section with its TypeScript code block. Update `formatPageFromTemplate()` to accept the revised `PageTemplateData` interface (no `examples` field, no `explanation` field, new `architectureDesign`, `keyConcepts`, `integrationDetails`, `diagrams`, `tsgLinks` fields)
- [ ] T017 [US3] Embed FR-006/FR-007 prohibition in DocumentationAgent prompt in `src/agents/documentation-agent.ts`: add explicit instructions that the agent MUST NOT embed verbatim project source code, MUST reference source files by path link only, and MAY include operational commands/queries/scripts only in TSG pages
- [ ] T018 [P] [US3] Embed FR-006 prohibition in ArchitectureAgent prompt in `src/agents/architecture-agent.ts`: add explicit instruction that the agent MUST NOT include verbatim project source code, MUST reference source files by path only
- [ ] T019 [P] [US3] Embed FR-006 prohibition in ExplorationAgent prompt in `src/agents/exploration-agent.ts`: ensure exploration findings reference code by file path + line number, not by embedding code snippets

**Checkpoint**: US3 operational — no verbatim source code appears in feature documentation

---

## Phase 6: User Story 2 — Structured Documentation Hierarchy (Priority: P1)

**Goal**: Hemline produces documentation with a WHAT/WHY/HOW hierarchy, a general overview page, organized sub-sections, and a dedicated TSG folder with bidirectional links.

**Independent Test**: Run hemline on any project and verify the output contains an overview page, organized sub-folders, and a TSGs folder with bidirectional links.

### Implementation for User Story 2

- [ ] T020 [US2] Add TSG template to `src/templates.ts`: implement `getTSGTemplate()` and `formatTSGFromTemplate()` using the TSG template and `TSGTemplateData` interface from the page-template contract (Symptoms → Diagnosis → Resolution → Prevention → Related Documentation)
- [ ] T021 [US2] Update `src/planner.ts` to support TSG planning: add logic to plan TSG topics based on exploration findings (integrations with troubleshooting questions, complexity signals). Add `"tsg"` level entries to `DocumentationPlan.tsgTopics`. TSG topics should be named after problem domains, not features (per output-structure contract naming convention)
- [ ] T022 [US2] Update `src/output.ts` to create TSG folder and generate revised index files: add `tsgs/` folder creation in the output directory, update `index.md` generation to include "Troubleshooting Guides" section linking to TSG pages, update `topic-index.md` generation to include TSG entries in the alphabetical index — per output-structure contract
- [ ] T023 [US2] Implement bidirectional TSG linking in `src/agents/documentation-agent.ts`: update the prompt to instruct the agent to include a "Troubleshooting" section in feature/layer pages linking to relevant TSGs, and a "Related Documentation" section in TSG pages linking back to feature/layer pages — per output-structure contract FR-005
- [ ] T024 [US2] Update `src/output.ts` to handle TSG output paths: ensure DocumentationPages with `level: "tsg"` are written to `tsgs/` subdirectory using the kebab-case naming convention from output-structure contract

**Checkpoint**: US2 operational — documentation has structured hierarchy with overview, features, layers, TSGs, and bidirectional links

---

## Phase 7: User Story 5 — Google Documentation Style Guide (Priority: P2)

**Goal**: All generated documentation follows the Google Markdown style guide rules.

**Independent Test**: Lint hemline's output against Google style guide core rules (ATX headings, single H1, informative links, no HTML, proper list nesting).

### Implementation for User Story 5

- [ ] T025 [P] [US5] Embed Google style guide rules in ExplorationAgent prompt in `src/agents/exploration-agent.ts`: add the style guide reference section (ATX headings, single H1, informative links, 4-space nesting, Markdown over HTML, short focused documents) to the prompt output instructions
- [ ] T026 [P] [US5] Embed Google style guide rules in DocumentationAgent prompt in `src/agents/documentation-agent.ts`: add the full style guide reference section from the documentation-agent-prompt contract (quality standard #4) to the prompt
- [ ] T027 [P] [US5] Embed Google style guide rules in ArchitectureAgent prompt in `src/agents/architecture-agent.ts`: add the style guide reference section to the prompt per the architecture-agent-prompt contract
- [ ] T028 [P] [US5] Embed Google style guide rules in MergeAgent prompt in `src/agents/merge-agent.ts`: add instruction that merged content must be reformatted to follow Google style guide if existing content uses different formatting — per merge-agent-prompt contract merge principle #4

**Checkpoint**: US5 operational — all agent prompts enforce Google Markdown style guide

---

## Phase 8: User Story 6 — Rich Diagrams for Complex Relationships (Priority: P2)

**Goal**: Documentation includes Mermaid diagrams for complex relationships, accompanied by prose descriptions.

**Independent Test**: Run hemline against a project with database models and multi-service architecture, verify output contains Mermaid diagrams with descriptions.

### Implementation for User Story 6

- [ ] T029 [US6] Update ArchitectureAgent prompt in `src/agents/architecture-agent.ts` to generate Mermaid diagrams: embed the diagram generation instructions from the architecture-agent-prompt contract — always generate system topology diagram, generate additional diagrams per complexity signal (ER diagrams for 5+ tables, sequence diagrams for 3+ interacting services, flowcharts for data flows), every diagram must have prose description
- [ ] T030 [US6] Update DocumentationAgent prompt in `src/agents/documentation-agent.ts` to generate Mermaid diagrams: embed quality standard #5 — include diagrams only when complexity warrants (using `ComplexitySignal.diagramType` from exploration findings), always accompany with prose description, place in "Architecture and Design" section of the page template
- [ ] T031 [US6] Update `src/templates.ts` to support diagram rendering: ensure `formatPageFromTemplate()` handles the optional `diagrams` field in `PageTemplateData`, inserting Mermaid code blocks in the "Architecture and Design" section with proper blank lines before/after per Google style guide

**Checkpoint**: US6 operational — complex systems produce Mermaid diagrams with prose descriptions

---

## Phase 9: User Story 4 — Merge with Existing Documentation (Priority: P2)

**Goal**: When documentation already exists in the destination, hemline reads, assesses, and merges rather than overwriting.

**Independent Test**: Run hemline against a project with pre-existing documentation and verify accurate existing content is preserved, stale content is updated, and new sections are added without duplication.

### Implementation for User Story 4

- [ ] T032 [US4] Create `src/agents/merge-agent.ts`: implement `MergeAgent` class following the established pattern (constructor takes `SessionClient`, static `buildPrompt()` pure function, `run()` creates session → sends prompt with `agent: "hemline-merge"` → parses JSON response to `MergeDecision`). Prompt must follow the merge-agent-prompt contract including the 5 merge principles and decision matrix
- [ ] T033 [US4] Add existing docs detection to `src/orchestrator.ts`: before the merge phase, scan the destination directory for existing `.md` files, read their contents, and build the `existingDocs` array for `GenerationContext`
- [ ] T034 [US4] Implement merge phase in `src/orchestrator.ts`: add Phase 6 (merge with existing docs) that runs conditionally when existing docs are detected. For each generated page with a corresponding existing file, create a MergeAgent session. Apply merge decisions: `use-generated` writes generated content, `preserve-existing` keeps existing, `merge` writes `mergedContent`, `mark-deprecated` adds deprecation notice, `remove` deletes the file
- [ ] T035 [US4] Update `src/progress.ts` to display merge phase: add merge phase status to the Ink dashboard showing preserved/updated/added counts from `ProgressState.mergeResult`

**Checkpoint**: US4 operational — hemline merges with existing docs instead of overwriting

---

## Phase 10: User Story 7 — Style/Brand Guidelines Documentation (Priority: P3)

**Goal**: When the codebase contains style guides, brand guidelines, or design system artifacts, hemline documents them.

**Independent Test**: Run hemline against a project with `.editorconfig`, linter configs, brand assets, or design tokens and verify the output documents their existence and purpose.

### Implementation for User Story 7

- [ ] T036 [US7] Update ExplorationAgent prompt in `src/agents/exploration-agent.ts` to discover style guides: ensure the prompt's exploration step #5 (find style guides) instructs the agent to look for `.editorconfig`, ESLint/Prettier/Stylelint configs, brand asset directories, design token files, and similar artifacts, populating `StyleGuideReference[]` in the findings
- [ ] T037 [US7] Update DocumentationAgent prompt in `src/agents/documentation-agent.ts` to document style guides: embed quality standard #6 — when `styleGuides` are present in exploration findings, generate documentation covering each guide's purpose, location, and compliance instructions. Place in relevant feature pages or a dedicated page if multiple guides are found

**Checkpoint**: US7 operational — style and brand guidelines are surfaced in documentation

---

## Phase 11: Polish & Cross-Cutting Concerns

**Purpose**: Improvements that affect multiple user stories and final integration

- [ ] T038 Update `src/progress.ts` to display exploration phase: add exploration phase status to the Ink dashboard showing per-group exploration progress from `ProgressState.explorationStatuses`
- [ ] T039 Verify end-to-end pipeline integration in `src/orchestrator.ts`: ensure the full pipeline runs correctly — discovery → grouping → planning → exploration (Phase A) → generation (Phase B) → architecture → merge (conditional) → dedup → indexing. Verify `Promise.allSettled` error handling for failed explorations
- [ ] T040 Run `npm run build` and fix any TypeScript compilation errors across all modified files
- [ ] T041 Run `npm test` and fix any test failures caused by changed interfaces or agent signatures
- [ ] T042 Run quickstart.md smoke test: execute `npx hemline -s ./src -d ./test-docs` and verify output structure contains `index.md`, `architecture.md`, `topic-index.md`, `features/`, `layers/`, `tsgs/` with bidirectional links and Mermaid diagrams

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies — can start immediately
- **Foundational (Phase 2)**: Depends on Phase 1 completion — BLOCKS all user stories
- **US8 (Phase 3)**: Depends on Phase 2 — provides per-agent permissions and two-phase pipeline that all other stories build upon
- **US1, US3 (Phases 4-5)**: Depend on Phase 3 (US8) — they extend the agent prompts created in US8
- **US2 (Phase 6)**: Depends on Phase 5 (US3) — page template from US3 is prerequisite for TSG template work
- **US5 (Phase 7)**: Depends on Phase 3 (US8) — embeds style guide rules into all prompts created in US8
- **US6 (Phase 8)**: Depends on Phase 4 (US1) and Phase 5 (US3) — diagram support builds on exploration findings and template
- **US4 (Phase 9)**: Depends on Phase 3 (US8) — merge phase integrates into the pipeline established in US8
- **US7 (Phase 10)**: Depends on Phase 4 (US1) — style guide discovery builds on exploration agent
- **Polish (Phase 11)**: Depends on all desired user stories being complete

### User Story Dependencies

- **US8 (P1)**: Can start after Foundational (Phase 2) — **All other stories depend on US8**
- **US1 (P1)**: Depends on US8 — extends exploration and documentation prompts
- **US3 (P1)**: Depends on US8 — modifies templates and prompts created in US8
- **US2 (P1)**: Depends on US3 — TSG template work requires the revised page template
- **US5 (P2)**: Depends on US8 — can run in parallel with US1/US3 since it only adds style rules to prompts
- **US6 (P2)**: Depends on US1 + US3 — diagrams need exploration findings and revised template
- **US4 (P2)**: Depends on US8 — MergeAgent is independent of other stories
- **US7 (P3)**: Depends on US1 — style guide discovery builds on ExplorationAgent

### Within Each User Story

- Prompts and templates before orchestrator integration
- Core implementation before integration with other components
- Story complete before moving to next priority

### Parallel Opportunities

- T001, T002, T003 can be combined into a single types.ts editing session
- T006, T007, T011, T012 are marked [P] — different files, no dependencies
- T018, T019 are marked [P] — different files within US3
- T025, T026, T027, T028 are ALL marked [P] — each modifies a different agent file
- US1 (Phase 4) and US5 (Phase 7) can run in parallel after US8 completes — US1 adds question-answering instructions, US5 adds style rules, to different sections of the same prompts
- US4 (Phase 9) can run in parallel with US6 (Phase 8) after their respective prerequisites complete

---

## Parallel Example: User Story 8

```bash
# Launch these in parallel (different files, no dependencies):
Task: "Create ExplorationAgent in src/agents/exploration-agent.ts"           # T006
Task: "Configure per-agent permissions in src/orchestrator.ts"               # T007
Task: "Update grouping-agent.ts to use per-agent permission"                 # T011
Task: "Update deduplication-agent.ts to use per-agent permission"            # T012

# Then sequentially (depends on T006, T007):
Task: "Refactor orchestrator for two-phase pipeline"                         # T008
Task: "Update documentation-agent.ts to remove file content embedding"       # T009
Task: "Update architecture-agent.ts to use tool-based exploration"           # T010
```

## Parallel Example: User Story 5 (Google Style Guide)

```bash
# ALL four can run in parallel (each modifies a different agent file):
Task: "Embed Google style rules in exploration-agent.ts"                     # T025
Task: "Embed Google style rules in documentation-agent.ts"                   # T026
Task: "Embed Google style rules in architecture-agent.ts"                    # T027
Task: "Embed Google style rules in merge-agent.ts"                           # T028
```

---

## Implementation Strategy

### MVP First (User Story 8 Only)

1. Complete Phase 1: Setup (types)
2. Complete Phase 2: Foundational (session.ts + permission constant)
3. Complete Phase 3: User Story 8 (per-agent permissions, ExplorationAgent, two-phase pipeline)
4. **STOP and VALIDATE**: Verify agents use tools, permissions are enforced, pipeline runs
5. Deploy/demo if ready

### Incremental Delivery

1. Complete Setup + Foundational → Types and infrastructure ready
2. Add US8 → Two-phase pipeline operational (MVP!)
3. Add US1 → Documentation answers questions code asks
4. Add US3 → No verbatim source code, revised template
5. Add US2 → TSG folder, structured hierarchy, bidirectional links
6. Add US5 → Google style guide enforced across all prompts
7. Add US6 → Mermaid diagrams for complex relationships
8. Add US4 → Merge with existing documentation
9. Add US7 → Style/brand guideline discovery and documentation
10. Polish → End-to-end verification, build, tests

### Parallel Team Strategy

With multiple developers:

1. Team completes Setup + Foundational together
2. Single developer completes US8 (all stories depend on it)
3. Once US8 is done:
    - Developer A: US1 (answer questions) + US7 (style guides)
    - Developer B: US3 (no source code) → US2 (hierarchy/TSGs)
    - Developer C: US5 (Google style guide) + US4 (merge)
4. Once US1 + US3 are done:
    - Developer D: US6 (Mermaid diagrams)
5. Polish phase after all stories complete

---

## Notes

- [P] tasks = different files, no dependencies
- [Story] label maps task to specific user story for traceability
- Each user story should be independently completable and testable
- US8 is the foundational user story — all other stories build on the per-agent permissions and two-phase pipeline it establishes
- Commit after each task or logical group
- Stop at any checkpoint to validate story independently
- Avoid: vague tasks, same file conflicts, cross-story dependencies that break independence
