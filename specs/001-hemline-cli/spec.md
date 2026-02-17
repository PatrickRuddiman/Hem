# Feature Specification: hemline CLI - AI-Powered Codebase Documentation Generator

**Feature Branch**: `001-hemline-cli`  
**Created**: 2026-02-16  
**Status**: Draft  
**Input**: User description: "Build a Node.js CLI application called hemline runnable via npx hemline that generates comprehensive documentation for codebases using OpenCode SDK as its AI backbone, with parallel session-based generation, embedding-based deduplication, and safety-constrained output."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Generate Documentation for a Codebase (Priority: P1)

A developer navigates to their project root and runs `npx hemline` (or `npx hemline -s ./src -d ./docs`). The tool scans their source directory, identifies file groups by feature and architectural layer, and generates a complete set of documentation pages in the output directory. Each page covers related files with explanations, usage examples, and cross-references. The developer ends up with a navigable documentation site they can browse locally.

**Why this priority**: This is the core value proposition - generating useful documentation from code with zero manual effort. Without this, the tool has no purpose.

**Independent Test**: Can be fully tested by running the CLI against a sample Node.js project with multiple modules (e.g., controllers, services, models) and verifying that documentation files are created in the destination directory covering all source files.

**Acceptance Scenarios**:

1. **Given** a project with a `./src` directory containing 10+ TypeScript files organized into feature verticals (User, Order, Product) and architectural layers (controller, service, repository, model), **When** the user runs `npx hemline`, **Then** documentation is generated in `./docs` with pages covering each feature vertical and architectural layer, an architecture overview, a table of contents, and cross-references between related docs.
2. **Given** a project with source files, **When** the user runs `npx hemline -s ./lib -d ./documentation -f "**/*.ts"`, **Then** only TypeScript files under `./lib` are documented, and output is written to `./documentation`.
3. **Given** a project with no source files matching the glob pattern, **When** the user runs `npx hemline -f "**/*.xyz"`, **Then** the tool reports that no files were found and exits gracefully with a clear message.
4. **Given** the tool is running, **When** documentation generation is in progress, **Then** the user sees real-time progress output in the terminal showing which phase is active and how many files/groups have been processed.

---

### User Story 2 - Safe, Non-Destructive Operation (Priority: P1)

A developer runs hemline on a production codebase. The tool reads source files but never modifies them. All writes are strictly confined to the specified destination directory. If the tool encounters an error, no partial or corrupt files are left in the source tree.

**Why this priority**: Safety is non-negotiable. A documentation tool that could accidentally modify source code would be unusable in production environments. This is tied with P1 because without this guarantee, the core feature is not shippable.

**Independent Test**: Can be tested by running the tool against a git-tracked codebase, then running `git status` afterward to confirm zero modifications to tracked files outside the destination directory.

**Acceptance Scenarios**:

1. **Given** a git-tracked project, **When** the user runs `npx hemline -d ./docs`, **Then** after completion, `git diff` shows zero changes to any file outside `./docs`.
2. **Given** the destination directory does not exist, **When** the user runs `npx hemline -d ./new-docs`, **Then** the directory is created automatically and documentation is written there.
3. **Given** the destination directory already contains files, **When** the user runs `npx hemline -d ./docs`, **Then** existing documentation is overwritten/updated but no files outside `./docs` are modified.

---

### User Story 3 - Smart Authentication with Zero-Friction Onboarding (Priority: P1)

A developer runs `npx hemline` for the first time without any prior setup. The tool detects that no LLM credentials exist and presents an interactive prompt offering multiple paths: log in via OAuth (recommended), enter an API key, use free models, or exit to set up later. If the user chooses free models, the tool dynamically fetches available free models from OpenCode Zen's model catalog and displays data security information for each (e.g., zero-retention vs. data-may-be-used-for-training). The user's choice is persisted so they are not prompted again on subsequent runs. Advanced users can override the model via `--model`.

**Why this priority**: Zero-friction onboarding is essential for adoption. Users should never need to install or configure external tools before running `npx hemline`. The tool must handle auth end-to-end, including a viable free path for users without existing LLM subscriptions.

**Independent Test**: Can be tested by running `npx hemline` on a clean machine with no OpenCode credentials and verifying the interactive prompt appears with all options. Can also be tested by running `hemline auth list` and `hemline auth login` as standalone commands.

**Acceptance Scenarios**:

1. **Given** the user has existing OpenCode credentials (from any supported provider), **When** they run `npx hemline`, **Then** the tool starts an OpenCode server via the SDK, connects using existing auth, and generates documentation without any interactive prompts.
2. **Given** the user has NO credentials, **When** they run `npx hemline`, **Then** the tool presents an interactive first-run prompt with options: (a) Log in via OAuth (recommended), (b) Enter an API key manually, (c) Use free models, (d) Exit.
3. **Given** the user selects "Log in via OAuth" from the first-run prompt, **When** the OAuth flow completes, **Then** the credentials are stored in OpenCode's auth system and documentation generation proceeds automatically.
4. **Given** the user selects "Use free models" from the first-run prompt, **When** the tool attempts to use free models, **Then** it first tries without explicit auth; if that fails, it guides the user to create a free OpenCode Zen account and provides a URL. Each free model is shown with a data security note (e.g., "zero-retention" or "data may be used for training during free period").
5. **Given** the user has previously chosen a model/provider, **When** they run `npx hemline` again, **Then** the tool loads their preference from `~/.config/hemline/preferences.json` and uses it without prompting.
6. **Given** the user runs `npx hemline --model opencode/gpt-5-nano`, **When** documentation generation starts, **Then** the specified model is used regardless of stored preferences.
7. **Given** the user runs `npx hemline --model anthropic/claude-sonnet-4 --api-key sk-ant-xxx`, **When** the tool starts, **Then** the API key is injected for the `anthropic` provider, no interactive prompts are shown, and documentation generation proceeds using the specified model.
8. **Given** the user runs `npx hemline --api-key sk-ant-xxx` without `--model`, **When** the tool starts, **Then** it exits with an error message explaining that `--api-key` requires `--model`.
9. **Given** the user runs `hemline auth login`, **When** the command executes, **Then** an interactive provider/method selection is shown, and credentials are stored via the OpenCode SDK's auth system.
10. **Given** the user runs `hemline auth list`, **When** the command executes, **Then** a list of connected providers and their auth status is displayed.
11. **Given** the user runs `hemline auth logout`, **When** the command executes, **Then** stored credentials are removed.
12. **Given** the free model catalog changes over time (models added/removed, pricing changes), **When** hemline fetches the model list, **Then** it always reflects the current state from the OpenCode Zen API rather than hardcoded values.

---

### User Story 4 - Parallel Documentation Generation (Priority: P2)

For large codebases, the tool processes file groups in parallel using multiple OpenCode sessions. This significantly reduces total generation time compared to serial processing. The user can observe multiple groups being documented simultaneously.

**Why this priority**: Performance is important for adoption but the tool is still functional without parallelism. Users with large codebases (100+ files) would find serial processing unacceptably slow.

**Independent Test**: Can be tested by running the tool on a medium-sized project and comparing wall-clock time with a single-session baseline, and verifying that multiple groups appear in progress simultaneously.

**Acceptance Scenarios**:

1. **Given** a project with 6 file groups identified, **When** the user runs `npx hemline`, **Then** multiple groups are processed concurrently (observable via progress output showing multiple active sessions).
2. **Given** a project with many file groups, **When** one session fails or times out, **Then** the other sessions continue processing, and the tool reports which groups failed while still outputting successful results.

---

### User Story 5 - Cross-Referenced, Deduplicated Documentation (Priority: P2)

When the tool documents a codebase, concepts that appear across multiple files are documented once in a canonical location, with cross-reference links from other relevant pages. There are no duplicated explanations of the same concept across different documentation pages.

**Why this priority**: Deduplication and cross-referencing elevate documentation quality from "auto-generated dump" to "useful reference." However, the tool delivers value even without perfect deduplication.

**Independent Test**: Can be tested by generating documentation for a project where the same entity (e.g., a User model) is referenced by multiple layers, then verifying that the User concept is explained in one canonical doc page with links from the controller doc and service doc.

**Acceptance Scenarios**:

1. **Given** a User model used by UserService, UserController, and UserRepository, **When** documentation is generated, **Then** the User model concept is fully explained in one page, and the service/controller/repository pages link to it rather than re-explaining it.
2. **Given** all documentation has been generated, **When** the cross-reference phase completes, **Then** every doc page that mentions a concept documented elsewhere contains a working relative link to that concept's canonical page.

---

### User Story 6 - Hierarchical Documentation Structure (Priority: P3)

The generated documentation follows a clear hierarchy: Architecture Overview at the top, then module/layer-level docs, then component-level docs. A generated table of contents and topic index provide navigation across all documentation pages.

**Why this priority**: Navigation structure improves usability but documentation is still valuable without it. This builds on top of the core generation capability.

**Independent Test**: Can be tested by verifying that the output directory contains an index/table of contents file that links to all generated doc pages in a logical hierarchy.

**Acceptance Scenarios**:

1. **Given** documentation has been generated for a full codebase, **When** the index generation phase completes, **Then** a table of contents file exists at the root of the destination directory with links to all documentation pages organized hierarchically.
2. **Given** the generated documentation, **When** a user browses the table of contents, **Then** they can navigate from the architecture overview down to specific component documentation following a logical hierarchy.

---

### Edge Cases

- What happens when the source directory contains thousands of files? The tool should handle large codebases by batching groups and limiting concurrency to a reasonable default (e.g., 5 concurrent sessions).
- How does the system handle binary files (images, compiled assets) in the source directory? Binary files should be skipped with a warning logged to the terminal.
- What happens when the OpenCode server fails to start? A clear error message should explain the failure and suggest troubleshooting steps (e.g., check Node.js version, check network connectivity).
- What happens when a single documentation session produces invalid or empty output? The group should be retried once, and if it still fails, skipped with a warning in the final report.
- What happens when the destination path is inside the source path? The tool should exclude destination directory files from the source scan to prevent infinite recursion.
- What happens when the user's disk runs out of space during generation? The tool should handle write failures gracefully and report which docs were successfully written vs. which failed.
- What happens when the user has no internet connection? The tool should fail fast with a clear message since LLM access requires connectivity.
- What happens when the OpenCode Zen model catalog is unreachable during the free model flow? The tool should display a fallback message explaining that free models require connectivity and suggest logging in with an existing provider instead.
- What happens when the user's stored preferences reference a model that no longer exists? The tool should detect this, warn the user, and fall back to the first-run prompt.
- What happens when the user's OAuth token has expired? The tool should detect the auth failure, inform the user, and offer to re-authenticate.
- What happens when `~/.config/hemline/` directory doesn't exist? The tool should create it automatically when saving preferences.
- What happens when `--api-key` is provided without `--model`? The tool should exit with a clear error explaining that `--api-key` requires `--model` to identify which provider to inject the key for.
- What happens when `--api-key` is provided with an invalid key? The tool should attempt to use it and report the auth failure from the provider, suggesting the user verify their key.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST provide a CLI executable via `npx hemline` with parameters `-s/--source <path>` (default: `./src`), `-d/--destination <path>` (default: `./docs`), `-f/--files <glob>` (default: `**/*`), `-c/--concurrency <n>` (default: `5`), `-m/--model <provider/model>` (optional override), and `-k/--api-key <key>` (optional, bypasses OAuth when used with `--model`).
- **FR-002**: System MUST scan the source directory recursively using the provided glob pattern to discover all matching files, skipping binary files.
- **FR-003**: System MUST analyze discovered files to identify related file groups using LLM-assisted semantic analysis (via an OpenCode session with file summaries and import dependency graph), with heuristic fallback based on naming conventions and directory structure. Groups are organized both vertically (feature slices) and horizontally (architectural layers). Files may appear in multiple groups for documentation cohesion; deduplication handles overlap.
- **FR-004**: System MUST create a documentation plan that maps file groups to documentation topics in a hierarchical structure before generating any content.
- **FR-005**: System MUST start an OpenCode server via `createOpencode()` from `@opencode-ai/sdk` and use it for all AI-powered analysis and generation tasks.
- **FR-006**: System MUST create parallel OpenCode sessions to generate documentation for multiple file groups concurrently, with a configurable concurrency limit.
- **FR-007**: System MUST configure OpenCode sessions with write permissions restricted exclusively to the destination directory path. No writes to source files or any other project files may be permitted.
- **FR-008**: System MUST provide each documentation generation session with: the assigned file group contents (2-3 related files), context about existing documentation (from the embedding index), and the documentation standard template to follow.
- **FR-009**: System MUST perform a cross-reference and deduplication pass after initial documentation generation to consolidate duplicated concepts and insert cross-reference links between related pages.
- **FR-010**: System MUST generate a table of contents, topic index, and navigation structure as the final output step.
- **FR-011**: System MUST use a local vector store for embedding-based semantic similarity search to detect duplicate concepts across generated documentation pages.
- **FR-012**: System MUST display a real-time multi-line dashboard in the terminal (via Ink v6 React components) showing the current phase (discovery, grouping, planning, generation, dedup, indexing), and during the generation phase, each file group as a row with live status (spinner while generating, checkmark on success, cross on failure, dot while queued).
- **FR-013**: System MUST handle errors gracefully - failed sessions should not prevent other sessions from completing, and a summary of successes and failures must be reported at completion.
- **FR-014**: System MUST skip binary files during source scanning with appropriate warnings displayed to the user.
- **FR-015**: System MUST exclude the destination directory from source scanning when the destination path is within or overlaps with the source path.
- **FR-016**: Each generated documentation page MUST include: Title, Overview, Related Files, Detailed Explanation, Usage Examples, and Cross-References sections.
- **FR-017**: System MUST generate an Architecture Overview document as the top-level entry point of the documentation hierarchy.
- **FR-018**: System MUST authenticate via the OpenCode SDK's auth system, supporting OAuth browser flows, manual API key entry, and free model fallback — with no requirement for users to install or configure external tools.
- **FR-019**: System MUST bundle `opencode` as an npm dependency so that `npx hemline` works without requiring a separate global OpenCode CLI installation.
- **FR-020**: System MUST detect auth state on startup (via `client.config.providers()`) and present an interactive first-run prompt if no credentials exist, offering: (a) OAuth login (recommended), (b) API key entry, (c) free models, (d) exit.
- **FR-021**: System MUST provide `hemline auth login|list|logout` subcommands that manage credentials through the OpenCode SDK's auth APIs.
- **FR-022**: System MUST support a `--model <provider/model>` CLI flag that overrides stored preferences and the first-run prompt.
- **FR-022a**: System MUST support a `--api-key <key>` CLI flag that, when used together with `--model`, injects the API key for the specified provider via the OpenCode SDK's `client.auth.set()` API, bypassing OAuth and all interactive prompts. If `--api-key` is provided without `--model`, the system MUST exit with an error.
- **FR-023**: System MUST persist user preferences (chosen model, provider, free model consent) in `~/.config/hemline/preferences.json`.
- **FR-024**: System MUST dynamically fetch available free models from the OpenCode Zen model catalog (e.g., `https://opencode.ai/zen/v1/models`) rather than hardcoding model IDs, and display each model's data security status (zero-retention vs. data-may-be-used-for-training).
- **FR-025**: System MUST attempt to use free models without explicit authentication first; if that fails, guide the user through creating a free OpenCode Zen account.

### Key Entities

- **FileGroup**: A collection of related source files grouped by feature vertical (e.g., User, Order) or architectural layer (e.g., Controllers, Services). Contains file paths, detected group type (vertical/horizontal), and a descriptive label.
- **DocumentationPlan**: A hierarchical mapping of file groups to documentation topics. Contains the planned doc structure, assigned groups per topic, and dependency ordering for generation.
- **DocumentationPage**: A single generated documentation file. Contains title, overview, related file references, detailed explanation, usage examples, cross-references, and embedding vector for dedup comparison.
- **EmbeddingIndex**: A local vector store tracking the semantic content of all generated documentation pages. Used to detect conceptual overlap and prevent duplication during generation and in the post-generation dedup pass.
- **GenerationSession**: An OpenCode session assigned to document a specific file group. Contains session ID, assigned files, status (pending/active/completed/failed), and output file path.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can generate documentation for a 50-file codebase in under 10 minutes with default settings.
- **SC-002**: 100% of public-facing source files (matching the glob pattern) are covered by at least one documentation page.
- **SC-003**: Zero source files are modified during any documentation generation run (verified by `git diff` showing no changes outside the destination directory).
- **SC-004**: Duplicated concept explanations across documentation pages are reduced by at least 80% compared to naive per-file documentation (measured by cross-referencing identical concept names across pages).
- **SC-005**: Every documentation page contains working cross-reference links to related documentation (no broken links within the generated docs).
- **SC-006**: Users require zero pre-installed external tools beyond Node.js 20+ to run `npx hemline` successfully — all dependencies including the OpenCode runtime are resolved via npm.
- **SC-007**: The tool provides clear, actionable error messages for all common failure modes (missing auth, missing source dir, no matching files, session failures, connectivity issues, expired tokens).
- **SC-008**: Parallel generation achieves at least 2x speedup over serial processing for codebases with 4+ file groups.
- **SC-009**: First-time users with no LLM credentials can generate documentation within 2 minutes of running `npx hemline` via the free model onboarding flow.

## Assumptions

- Users have Node.js 20+ installed (required for npx and modern JS features).
- The OpenCode SDK (`@opencode-ai/sdk`) and the `opencode` package are available on npm. The SDK provides `createOpencode()` as documented and the `opencode` package provides the server runtime.
- Users do NOT need to pre-install OpenCode globally or authenticate before first use. The tool handles onboarding end-to-end.
- Source files are predominantly text-based (code, config, markup). Binary files are skipped automatically.
- The tool targets documentation of code semantics and architecture, not API reference generation from JSDoc/TSDoc annotations (though it may incorporate such annotations when present).
- The vector store for embedding-based deduplication runs locally and does not require any external services or databases.
- The default glob pattern `**/*` includes all files; users should narrow it (e.g., `**/*.ts`) for large repos with many non-code files.
- OpenCode sessions support configuring write permissions restricted to specific directory paths via the permission configuration system.
- The OpenCode Zen model catalog (`https://opencode.ai/zen/v1/models`) is publicly accessible and returns model metadata including pricing (free vs. paid) and data retention policies.
- Free models on OpenCode Zen may change over time (added, removed, or transition from free to paid). The tool must not hardcode model availability.
