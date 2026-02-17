# Tasks: hemline CLI - AI-Powered Codebase Documentation Generator

**Input**: Design documents from `/specs/001-hemline-cli/`
**Prerequisites**: plan.md (required), spec.md (required), data-model.md, contracts/cli-interface.md, quickstart.md

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (e.g., US1, US2, US3)
- Include exact file paths in descriptions

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Project initialization, dependency installation, TypeScript configuration

- [ ] T001 Create project structure: `src/`, `tests/unit/`, `tests/integration/` directories
- [ ] T002 Initialize npm project with `package.json` (name: `hemline`, type: `module`, bin field, engines: node >=20, files: dist) per `contracts/cli-interface.md`
- [ ] T003 Install production dependencies: `@opencode-ai/sdk`, `opencode`, `commander`, `fast-glob`, `vectra`, `p-limit`, `ink`, `ink-spinner`, `react`
- [ ] T004 Install dev dependencies: `typescript`, `vitest`, `@types/node`, `@types/react`
- [ ] T005 Create `tsconfig.json` with ESM config (target: ES2022, module: node16, jsx: react-jsx) per `quickstart.md`

**Checkpoint**: Project compiles with `tsc` and `npx hemline --help` shows help text (after T010)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared type definitions and documentation page templates that ALL user stories depend on

**CRITICAL**: No user story work can begin until this phase is complete

- [ ] T006 [P] Define all TypeScript interfaces in `src/types.ts`: CLIOptions (including `apiKey` field), AuthState, ConnectedProvider, ModelSelection, UserPreferences, FreeModelInfo, FileInfo, FileGroup, DocumentationPlan, PlannedTopic, HierarchyNode, DocumentationPage, PageSection, CrossReference, GenerationSession, GenerationContext, ProgressState, GroupStatus — per `data-model.md`
- [ ] T007 [P] Implement documentation page templates in `src/templates.ts`: page template string with Title, Overview, Related Files, Detailed Explanation, Usage Examples, Cross-References sections — per FR-016 and `contracts/cli-interface.md`

**Checkpoint**: Foundation ready — all types importable, template function returns valid markdown

---

## Phase 3: User Story 3 - Smart Authentication with Zero-Friction Onboarding (Priority: P1) 🎯 MVP

**Goal**: Users can authenticate via OAuth, API key (including `--api-key` flag), or free models on first run. Auth subcommands (`login`, `list`, `logout`) work standalone. Preferences persist across runs.

**Independent Test**: Run `npx hemline` with no credentials → interactive prompt appears. Run with `--model provider/model --api-key sk-xxx` → skips prompts and injects key. Run `npx hemline auth list` → shows providers.

### Implementation for User Story 3

- [ ] T008 [US3] Implement preferences I/O in `src/auth.ts`: `loadPreferences()` reads from `~/.config/hemline/preferences.json` (auto-creates dir), `savePreferences()` writes UserPreferences — per FR-023
- [ ] T009 [US3] Implement auth detection in `src/auth.ts`: `detectAuthState()` starts OpenCode server via `createOpencode()`, calls `client.config.providers()`, returns AuthState — per FR-020
- [ ] T010 [US3] Implement CLI entry point in `src/index.ts`: Commander.js setup with all flags (`-s`, `-d`, `-f`, `-c`, `-m`, `-k`), `auth` subcommand with `login|list|logout` actions, `--api-key` without `--model` validation — per FR-001, FR-022a
- [ ] T011 [US3] Implement `--api-key` injection in `src/auth.ts`: parse `provider/model` from `--model` flag, extract provider ID, call `client.auth.set()` to inject key, skip interactive prompts — per FR-022a
- [ ] T012 [US3] Implement Ink auth prompt components in `src/progress.ts`: `<AuthPrompt>` (4-option select: OAuth, API key, free models, exit), `<ApiKeyInput>` (provider select + key entry), `<FreeModelPicker>` (model list with data security annotations) — per plan.md Terminal UI Architecture
- [ ] T013 [US3] Implement first-run flow in `src/auth.ts`: orchestrate auth detection → prompt rendering → OAuth flow / API key injection / free model selection → preferences save — per FR-018, FR-020
- [ ] T014 [US3] Implement dynamic free model fetching in `src/auth.ts`: fetch from `https://opencode.ai/zen/v1/models`, filter by price=0, classify data retention (zero-retention vs may-train vs unknown) — per FR-024, FR-025
- [ ] T015 [US3] Implement OAuth flow in `src/auth.ts`: provider selection, call `/provider/{id}/oauth/authorize`, handle callback, store credentials — per FR-018
- [ ] T016 [US3] Implement auth subcommands in `src/auth.ts`: `handleAuthLogin()` (interactive), `handleAuthList()` (display providers), `handleAuthLogout(target?)` (remove credentials) — per FR-021
- [ ] T017 [US3] Wire auth flow into main pipeline in `src/index.ts`: startup sequence (parse args → validate --api-key → load prefs → --model override → start server → inject key → detect auth → first-run prompt → proceed) — per plan.md Startup Sequence

**Checkpoint**: `npx hemline` shows first-run prompt when no creds exist. `--model x/y --api-key sk-z` injects key and skips prompts. `auth list/login/logout` work standalone.

---

## Phase 4: User Story 1 - Generate Documentation for a Codebase (Priority: P1)

**Goal**: Running `npx hemline` scans source files, groups them, generates documentation pages via OpenCode sessions, and writes output to the destination directory.

**Independent Test**: Run against a sample project with 10+ TS files → docs/ contains feature and layer pages, each with all template sections filled.

### Implementation for User Story 1

- [ ] T018 [P] [US1] Implement file discovery in `src/discovery.ts`: scan source dir with fast-glob using `--files` pattern, detect binary files (via file extension + magic bytes), skip binaries with warning, exclude destination dir — per FR-002, FR-014, FR-015
- [ ] T019 [P] [US1] Implement file grouping in `src/grouping.ts`: analyze file paths/names/directory structure, group by feature vertical (User, Order, Product) and architectural layer (controllers, services, models), assign labels and IDs — per FR-003
- [ ] T020 [US1] Implement documentation plan generation in `src/planner.ts`: map FileGroups to PlannedTopics, build HierarchyNode tree, determine output paths (features/, layers/ subdirs), set generation order — per FR-004
- [ ] T021 [US1] Implement session prompt construction in `src/session.ts`: build prompt with file group contents, template, generation context (other groups for cross-ref awareness), use `client.session.create()` + `client.session.prompt()` — per FR-008
- [ ] T022 [US1] Implement orchestrator in `src/orchestrator.ts`: start OpenCode server via `createOpencode()` with permission config (deny all edits except destination), manage server lifecycle (start/shutdown) — per FR-005, FR-007
- [ ] T023 [US1] Implement serial documentation generation in `src/orchestrator.ts`: iterate through planned topics, call session for each group, write output files to destination, track GenerationSession status — per FR-005 (parallel comes in US4)
- [ ] T024 [US1] Implement Ink progress dashboard in `src/progress.ts`: `<App>`, `<Header>`, `<PhaseRow>`, `<GenerationDashboard>`, `<GroupRow>`, `<Summary>` components showing phase status and per-group status during generation — per FR-012, plan.md Terminal UI Architecture
- [ ] T025 [US1] Wire the full pipeline in `src/index.ts`: auth → discovery → grouping → planning → generation → summary, with progress state updates flowing to Ink components — per plan.md Pipeline Phases
- [ ] T026 [US1] Implement error handling and reporting in `src/orchestrator.ts`: retry failed sessions once, track failures, report summary with warnings, set exit codes (0/1/2) — per FR-013, contracts/cli-interface.md Exit Codes

**Checkpoint**: `npx hemline -s ./sample-project/src -d ./sample-project/docs` generates documentation pages with real-time dashboard.

---

## Phase 5: User Story 2 - Safe, Non-Destructive Operation (Priority: P1)

**Goal**: The tool never modifies source files. All writes are confined to the destination directory. Verified by `git diff`.

**Independent Test**: Run against a git-tracked project → `git diff` shows zero changes outside destination dir.

### Implementation for User Story 2

- [ ] T027 [US2] Implement permission configuration in `src/orchestrator.ts`: configure `createOpencode()` with `permission.edit` set to deny all except `${destination}/**` — per FR-007, plan.md Permission Configuration
- [ ] T028 [US2] Implement destination directory management in `src/output.ts`: auto-create destination dir if missing, create subdirectories (features/, layers/) as needed — per spec.md US2 scenario 2
- [ ] T029 [US2] Implement destination exclusion in `src/discovery.ts`: when destination path is within or overlaps source path, exclude destination files from scan — per FR-015

**Checkpoint**: Run on git-tracked project → `git status` shows only destination dir changes. Destination inside source path doesn't cause recursion.

---

## Phase 6: User Story 4 - Parallel Documentation Generation (Priority: P2)

**Goal**: File groups are processed in parallel using p-limit with configurable concurrency. Multiple groups show as active simultaneously in the dashboard.

**Independent Test**: Run with `--concurrency 3` on a project with 6+ groups → observe 3 concurrent spinners in the dashboard, wall-clock time is noticeably faster than serial.

### Implementation for User Story 4

- [ ] T030 [US4] Implement parallel generation in `src/orchestrator.ts`: replace serial loop with `p-limit(concurrency)` + `Promise.allSettled()`, each group gets its own OpenCode session — per FR-006, plan.md Concurrency Model
- [ ] T031 [US4] Update Ink dashboard for concurrent display in `src/progress.ts`: show multiple spinner rows simultaneously, update GroupStatus in real-time as sessions start/complete/fail — per FR-012
- [ ] T032 [US4] Implement resilient parallel execution in `src/orchestrator.ts`: failed sessions don't block others, retry once per failed group, collect results from `Promise.allSettled()` — per FR-013, spec.md US4 scenario 2

**Checkpoint**: Dashboard shows multiple active spinners. 6-group project completes faster than serial. One failed group doesn't block others.

---

## Phase 7: User Story 5 - Cross-Referenced, Deduplicated Documentation (Priority: P2)

**Goal**: After generation, a dedup pass detects duplicated concepts and consolidates them into canonical pages with cross-reference links.

**Independent Test**: Generate docs for a project where User model is referenced by controller, service, and repository → User concept explained once, other pages link to it.

### Implementation for User Story 5

- [ ] T033 [P] [US5] Implement Vectra index setup in `src/dedup.ts`: create ephemeral Vectra index, content hashing for vectors, add/query operations — per FR-011, plan.md Embedding Strategy
- [ ] T034 [US5] Implement section parsing in `src/dedup.ts`: parse generated markdown pages into PageSection[] (split by headings, extract concepts), embed sections into Vectra index — per data-model.md PageSection
- [ ] T035 [US5] Implement duplicate detection in `src/dedup.ts`: query Vectra for high-similarity sections (>0.85 cosine), identify duplicate concept clusters across pages — per FR-009
- [ ] T036 [US5] Implement cross-reference consolidation in `src/dedup.ts`: use OpenCode session to rewrite duplicate sections into canonical page + cross-reference links, update affected pages — per FR-009, plan.md Embedding Strategy step 4
- [ ] T037 [US5] Wire dedup phase into pipeline in `src/index.ts`: run dedup after generation, update progress dashboard with dedup status — per plan.md Pipeline Phases

**Checkpoint**: Generated docs have canonical concept pages. Duplicate explanations are replaced with `[See: concept](../path/to/canonical.md#section)` links.

---

## Phase 8: User Story 6 - Hierarchical Documentation Structure (Priority: P3)

**Goal**: Generated documentation includes a table of contents, architecture overview, and topic index with navigable hierarchy.

**Independent Test**: After generation, `docs/index.md` links to all pages in logical hierarchy. `docs/architecture.md` exists with system overview.

### Implementation for User Story 6

- [ ] T038 [P] [US6] Implement table of contents generation in `src/output.ts`: traverse HierarchyNode tree, generate `index.md` with nested links to all doc pages — per FR-010
- [ ] T039 [P] [US6] Implement architecture overview generation in `src/output.ts`: use OpenCode session to generate `architecture.md` as top-level entry point summarizing the entire codebase — per FR-017
- [ ] T040 [US6] Implement topic index generation in `src/output.ts`: generate alphabetical `topic-index.md` with concept-to-page mappings — per FR-010
- [ ] T041 [US6] Wire indexing phase into pipeline in `src/index.ts`: run indexing after dedup, update progress dashboard with indexing status, display generated index files — per plan.md Pipeline Phases

**Checkpoint**: `docs/` contains `index.md`, `architecture.md`, `topic-index.md`. TOC links are valid relative paths. Architecture overview covers the whole codebase.

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: Error handling edge cases, TTY fallback, final integration

- [ ] T042 [P] Handle edge case: no files match glob pattern — clear error message and exit code 2 in `src/index.ts` per spec.md edge case
- [ ] T043 [P] Handle edge case: source directory doesn't exist — clear error message and exit code 2 in `src/index.ts`
- [ ] T044 [P] Handle edge case: OpenCode server fails to start — error message with troubleshooting suggestions in `src/orchestrator.ts` per spec.md edge case
- [ ] T045 [P] Handle edge case: stored preferences reference nonexistent model — warn and fall back to first-run prompt in `src/auth.ts` per spec.md edge case
- [ ] T046 [P] Handle edge case: OAuth token expired — detect auth failure, inform user, suggest re-auth in `src/auth.ts` per spec.md edge case
- [ ] T047 [P] Handle edge case: Zen catalog unreachable — fallback message suggesting login with existing provider in `src/auth.ts` per spec.md edge case
- [ ] T048 [P] Handle edge case: invalid `--api-key` — attempt use, report provider's auth failure, suggest verifying key in `src/auth.ts` per spec.md edge case
- [ ] T049 Implement TTY detection and log-style fallback in `src/progress.ts`: when not a TTY (piped output), fall back to simple line-by-line log output instead of Ink dashboard
- [ ] T050 Run quickstart.md smoke test: build project, run against sample codebase, verify output structure matches `contracts/cli-interface.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies — can start immediately
- **Foundational (Phase 2)**: Depends on Setup completion — BLOCKS all user stories
- **US3 Auth (Phase 3)**: Depends on Foundational — BLOCKS US1 (pipeline needs auth to start server)
- **US1 Core Generation (Phase 4)**: Depends on US3 Auth (needs working OpenCode server with auth)
- **US2 Safety (Phase 5)**: Can start after Foundational, but integrates with US1's orchestrator
- **US4 Parallel (Phase 6)**: Depends on US1 (refactors serial generation to parallel)
- **US5 Dedup (Phase 7)**: Depends on US1 (needs generated pages to dedup)
- **US6 Indexing (Phase 8)**: Depends on US1, can start after US5
- **Polish (Phase 9)**: Depends on all desired user stories being complete

### User Story Dependencies

- **US3 (Auth)**: Can start after Foundational — No dependencies on other stories. BLOCKS US1.
- **US1 (Core)**: Depends on US3 for auth. Core pipeline. BLOCKS US4, US5, US6.
- **US2 (Safety)**: Integrates with US1's orchestrator but the permission config (T027) is a single addition.
- **US4 (Parallel)**: Depends on US1 — refactors serial to parallel.
- **US5 (Dedup)**: Depends on US1 — adds post-generation dedup phase.
- **US6 (Indexing)**: Depends on US1 — adds post-dedup indexing phase.

### Within Each User Story

- Types/templates before implementation modules
- Auth before server lifecycle
- Discovery before grouping before planning before generation
- Core implementation before integration wiring

### Parallel Opportunities

Within Phase 2 (Foundational):
```
T006 (types.ts) and T007 (templates.ts) can run in parallel
```

Within Phase 4 (US1):
```
T018 (discovery.ts) and T019 (grouping.ts) can run in parallel
```

Within Phase 7 (US5):
```
T033 (Vectra setup) can start while US1 is being finalized
```

Within Phase 8 (US6):
```
T038 (TOC) and T039 (architecture overview) can run in parallel
```

Within Phase 9 (Polish):
```
T042-T048 (edge cases) can all run in parallel
```

---

## Implementation Strategy

### MVP First (US3 + US1 + US2)

1. Complete Phase 1: Setup
2. Complete Phase 2: Foundational (types + templates)
3. Complete Phase 3: US3 Auth (first-run prompt, --model/--api-key, auth subcommands)
4. Complete Phase 4: US1 Core Generation (serial, with Ink dashboard)
5. Complete Phase 5: US2 Safety (permission config, destination management)
6. **STOP and VALIDATE**: Tool generates docs for a real project, auth works, no source mods
7. Deploy/demo if ready

### Incremental Delivery

1. Setup + Foundational → Foundation ready
2. Add US3 Auth → Auth works standalone → Can test auth flows
3. Add US1 Core + US2 Safety → Full serial pipeline → **MVP!**
4. Add US4 Parallel → Faster generation → Performance milestone
5. Add US5 Dedup → Better doc quality → Quality milestone
6. Add US6 Indexing → Navigation structure → Complete feature
7. Polish → Edge cases, TTY fallback → Production ready

---

## Summary

- **Total tasks**: 50
- **Phase 1 (Setup)**: 5 tasks
- **Phase 2 (Foundational)**: 2 tasks
- **Phase 3 (US3 Auth)**: 10 tasks
- **Phase 4 (US1 Core)**: 9 tasks
- **Phase 5 (US2 Safety)**: 3 tasks
- **Phase 6 (US4 Parallel)**: 3 tasks
- **Phase 7 (US5 Dedup)**: 5 tasks
- **Phase 8 (US6 Indexing)**: 4 tasks
- **Phase 9 (Polish)**: 9 tasks
- **MVP scope**: Phases 1-5 (US3 + US1 + US2) = 29 tasks
- **Parallel opportunities**: 14 tasks marked [P]

## Notes

- [P] tasks = different files, no dependencies
- [Story] label maps task to specific user story for traceability
- Each user story should be independently completable and testable
- Commit after each task or logical group
- Stop at any checkpoint to validate story independently
- US3 (Auth) is implemented before US1 (Core) because the pipeline requires a working OpenCode server with credentials to generate docs
