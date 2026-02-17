# Implementation Plan: hemline CLI

**Branch**: `001-hemline-cli` | **Date**: 2026-02-16 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/001-hemline-cli/spec.md`

## Summary

Build a Node.js CLI tool (`npx hemline`) that generates comprehensive documentation for codebases by orchestrating parallel OpenCode SDK sessions. The tool discovers source files, groups them by feature/layer, creates concurrent documentation sessions with safety-constrained write permissions, and performs embedding-based deduplication via Vectra before outputting a cross-referenced documentation tree.

## Technical Context

**Language/Version**: TypeScript 5.x, compiled to ESM, targeting Node.js 20+
**Primary Dependencies**: `@opencode-ai/sdk` (AI backbone), `opencode` (server runtime, bundled as npm dependency), `commander` (CLI), `ink` + `ink-spinner` + `react` (terminal UI — interactive prompts, real-time multi-line dashboard), `vectra` (local vector store), `fast-glob` (file discovery), `p-limit` (concurrency control)
**Storage**: Local filesystem (documentation output) + Vectra folder-based vector index (embedding store, ephemeral per run) + `~/.config/hemline/preferences.json` (user preferences)
**Testing**: Vitest (unit + integration)
**Target Platform**: Node.js 20+ (Linux, macOS, Windows via WSL)
**Project Type**: Single CLI application published to npm
**Performance Goals**: 50-file codebase documented in <10 minutes; parallel generation achieves ≥2x speedup over serial for 4+ groups
**Constraints**: Zero source file modifications; all writes confined to destination directory; requires internet connectivity for LLM access; OpenCode runtime is bundled — users do NOT need to install it separately
**Scale/Scope**: Codebases of 10–500+ files; default concurrency of 5 parallel sessions; single CLI user

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

The project constitution is not yet configured (template placeholders only). No gates to evaluate. Proceeding with standard engineering best practices:

- **Simplicity**: Single project, flat module structure, no unnecessary abstractions
- **Safety**: OpenCode permission system enforces write-only-to-destination constraint
- **Testability**: Core logic (file discovery, grouping, plan generation) is pure and testable independent of OpenCode sessions
- **Observability**: Real-time CLI progress output via Ink v6 React-based terminal UI with multi-line dashboard showing per-group status

**Post-Phase 1 re-check**: No violations introduced. The design remains a single project with direct dependencies, no repository pattern, no ORM, no framework overhead.

## Project Structure

### Documentation (this feature)

```text
specs/001-hemline-cli/
├── plan.md              # This file
├── research.md          # Phase 0 output
├── data-model.md        # Phase 1 output
├── quickstart.md        # Phase 1 output
├── contracts/           # Phase 1 output
│   └── cli-interface.md
└── tasks.md             # Phase 2 output (/speckit.tasks command)
```

### Source Code (repository root)

```text
src/
├── index.ts             # CLI entry point (Commander.js setup, argument parsing, auth subcommands)
├── auth.ts              # Auth detection, first-run prompt, OAuth/API-key flows, free model selection, preferences I/O
├── discovery.ts         # File scanning via fast-glob, binary detection, exclusion logic
├── grouping.ts          # Heuristic file grouping by feature vertical and architectural layer (fallback)
├── agents/
│   └── grouping-agent.ts # LLM-assisted file grouping via OpenCode session
├── planner.ts           # Documentation plan generation (hierarchy, topic mapping)
├── orchestrator.ts      # OpenCode server lifecycle, parallel session management
├── session.ts           # Single session prompt construction and execution
├── dedup.ts             # Vectra-based embedding index, similarity detection, cross-referencing
├── output.ts            # Final doc assembly: TOC, index, architecture overview
├── progress.ts          # Ink React components for terminal UI (dashboard, phase display, per-group status)
├── templates.ts         # Documentation page templates and formatting
└── types.ts             # Shared TypeScript type definitions

tests/
├── unit/
│   ├── auth.test.ts
│   ├── discovery.test.ts
│   ├── grouping.test.ts
│   ├── planner.test.ts
│   ├── dedup.test.ts
│   └── output.test.ts
└── integration/
    └── cli.test.ts
```

**Structure Decision**: Single project layout. This is a CLI tool with a linear pipeline (auth → discover → group → plan → generate → dedup → output). All modules live in `src/` with a flat structure. No need for packages, workspaces, or layered architecture—each module corresponds to one pipeline phase and has clear input/output boundaries.

## Complexity Tracking

No constitution violations to justify. The design intentionally avoids:
- No class hierarchies—plain functions and TypeScript interfaces
- No database or ORM—Vectra is used as an ephemeral in-memory index
- No web framework—CLI-only with Commander.js for arg parsing, Ink v6 for terminal UI
- No custom LLM integration—OpenCode SDK handles all AI communication
- No global install requirement—`opencode` is bundled as an npm dependency
- No hardcoded model lists—free models are fetched dynamically from the Zen catalog

## Architecture Overview

### Pipeline Phases

The CLI executes a sequential pipeline where each phase feeds the next:

```
Phase 1: Discovery
  fast-glob scans --source with --files pattern
  → filters binary files, excludes --destination
  → produces: FileInfo[]

Phase 2: Start Generation Server
  Starts OpenCode server via createOrchestrator()
  Configures model and safety permissions

Phase 3: Grouping (LLM-assisted with heuristic fallback)
  Primary: GroupingAgent sends file summaries + import graph to LLM session
  LLM returns strongly-typed JSON grouping (files may overlap between groups)
  Fallback: heuristic grouping by directory structure + naming conventions
  → produces: FileGroup[]

Phase 4: Planning
  Maps file groups to documentation topics
  Builds hierarchical doc structure
  Determines generation order and dependencies
  → produces: DocumentationPlan

Phase 5: Generation (parallel)
  Creates N concurrent sessions (default: 5)
  Each session receives: file group + template + existing doc context
  Permission config restricts writes to destination only
  → produces: DocumentationPage[] (written to destination)

Phase 5: Deduplication & Cross-Referencing
  Embeds all generated pages into Vectra index
  Detects high-similarity sections across pages
  Consolidates duplicates, inserts cross-reference links
  Uses an OpenCode session to rewrite affected pages
  → produces: updated DocumentationPage[]

Phase 6: Index Generation
  Generates table of contents
  Generates architecture overview
  Generates topic index with navigation
  → produces: index.md, architecture.md, topic-index.md
```

### Authentication & Onboarding Flow

Before the pipeline starts, the tool must ensure valid LLM credentials exist. This is handled by the auth module (`src/auth.ts`) which runs at startup:

```
Startup Sequence:
  1. Parse CLI args (Commander.js)
  2. If subcommand is `auth login|list|logout`, handle and exit
  3. If --api-key provided without --model, exit with error
  4. Load user preferences from ~/.config/hemline/preferences.json
  5. If --model flag provided (with or without --api-key), use it (skip auth detection)
  6. Start OpenCode server via createOpencode()
  7. If --api-key provided, inject it via client.auth.set() for the provider from --model
  8. Call client.config.providers() to check connected providers
  9. If credentials exist → proceed to Phase 1
  10. If NO credentials → run first-run prompt
```

#### First-Run Interactive Prompt

When no credentials are detected, the tool presents an interactive menu rendered via Ink React components:

```
hemline v1.0.0

  No LLM provider configured. Choose how to get started:

  ❯ Log in with a provider (recommended)
      Opens your browser to authenticate with Claude, GitHub Copilot, OpenAI, etc.

    Enter an API key
      Manually paste an API key for any supported provider.

    Use free models
      Try free models from OpenCode Zen. No account required to start.

    Exit
      Set up later and come back.
```

**Option: Log in with a provider** — Calls the SDK's `/provider/{id}/oauth/authorize` endpoint to trigger an OAuth browser flow. The user selects from available OAuth providers (Anthropic, OpenAI, GitHub Copilot, etc.) via `client.provider.auth()`.

**Option: Enter an API key** — Prompts for provider selection, then API key entry. Calls `client.auth.set({ path: { id: providerID }, body: { type: "api", key } })`.

**Option: Use free models** — Fetches the model catalog from OpenCode Zen (`https://opencode.ai/zen/v1/models` or equivalent SDK method), filters for free models (price = 0), and presents them with data security annotations:

```
  Available free models:

  ❯ GPT-5 Nano            Free · Zero data retention ✓
    Kimi K2.5 Free         Free · Data may be used for training ⚠
    MiniMax M2.5 Free      Free · Data may be used for training ⚠
    Big Pickle             Free · Data may be used for training ⚠

  ⚠ Models marked with ⚠ may use your code for model training
    during their free period. For proprietary code, choose a
    zero-retention model or log in with a paid provider.
```

The tool first attempts to use the selected free model without any auth. If that fails (e.g., Zen requires an API key even for free models), it guides the user to create a free account at `https://opencode.ai/auth` and paste the API key.

**Preferences persistence**: After successful auth, the user's chosen model/provider is saved to `~/.config/hemline/preferences.json`:

```json
{
  "model": { "providerID": "opencode", "modelID": "gpt-5-nano" },
  "agreedToFreeModelTerms": true,
  "lastUsedAt": "2026-02-16T12:00:00Z"
}
```

#### Auth Subcommands

`hemline auth login|list|logout` commands provide standalone credential management:

- **`hemline auth login`**: Same interactive flow as the first-run prompt (OAuth or API key), but runs standalone without triggering documentation generation.
- **`hemline auth list`**: Calls `client.config.providers()` and displays connected providers with their status.
- **`hemline auth logout [provider]`**: Removes credentials. If no provider specified, removes all.

#### Dynamic Free Model Discovery

Free models are NOT hardcoded. The auth module fetches the current model catalog at runtime:

```typescript
// Fetch available models from Zen catalog
const response = await fetch("https://opencode.ai/zen/v1/models")
const models = await response.json()

// Filter for free models and extract data security info
const freeModels = models.filter(m => m.pricing?.input === 0 && m.pricing?.output === 0)

// Data security classification:
// - Models with "zero-retention" in their privacy policy → safe for proprietary code
// - Models with "data may be used for training" → show warning
// - Unknown → show warning as a precaution
```

This ensures hemline automatically picks up new free models or removes deprecated ones without code changes.

### OpenCode SDK Integration

The SDK is used in four distinct ways:

1. **Server lifecycle**: `createOpencode()` starts a headless server with permission config that denies edits everywhere except `<destination>/**`. Since `opencode` is bundled as an npm dependency, users don't need to install it globally — the SDK resolves the binary from `node_modules`.

2. **Authentication management**: The SDK's auth APIs (`client.config.providers()`, `client.auth.set()`, `/provider/{id}/oauth/authorize`, `/provider/{id}/oauth/callback`) handle credential detection, OAuth flows, and API key injection. Credentials are stored in OpenCode's standard auth storage (`~/.local/share/opencode/auth.json`), shared across all OpenCode instances.

3. **Parallel documentation sessions**: Each `session.create()` + `session.prompt()` call processes one file group. The prompt includes the file contents, the documentation template, and context about what other groups are being documented (to avoid duplication at generation time).

4. **Dedup/cross-reference pass**: A final session analyzes the generated docs, identifies duplicated concepts via Vectra similarity scores, and rewrites pages to consolidate explanations and insert relative links.

### Permission Configuration

```typescript
import { createOpencode } from "@opencode-ai/sdk"

const { client } = await createOpencode({
  config: {
    // Model from --model flag, preferences, or first-run selection
    model: resolvedModel, // e.g., "opencode/gpt-5-nano"
    permission: {
      // Allow all reads (needed to read source files)
      read: "allow",
      // Restrict edits to destination directory only
      edit: {
        "*": "deny",
        [`${destinationPath}/**`]: "allow",
      },
      // Allow bash for OpenCode's internal tools
      bash: "allow",
      // Allow glob/grep for code analysis
      glob: "allow",
      grep: "allow",
    },
  },
})
```

### Embedding Strategy for Deduplication

Vectra operates as an ephemeral, per-run vector index:

1. After generation, each documentation page is split into sections
2. Each section is embedded using OpenCode (via a session prompt requesting embeddings or by hashing content for simpler similarity)
3. Sections with cosine similarity > 0.85 across different pages are flagged as duplicates
4. The dedup session consolidates: picks a canonical page, removes duplicate content from others, inserts `[See: concept-name](../path/to/canonical.md#section)` links

**Note on embeddings**: Vectra requires embedding vectors. Since OpenCode SDK doesn't expose a raw embedding API, we'll use one of two approaches:
- **Option A (preferred)**: Use OpenCode's structured output to ask the LLM to identify semantically similar sections by concept name, then use simple TF-IDF or content hashing for the vector index
- **Option B**: Use a lightweight local embedding model (e.g., via `@xenova/transformers`) to generate vectors without requiring additional API keys

Decision: **Option A** — leverage the LLM already available through OpenCode to do semantic comparison. Use Vectra with simple content hash vectors for fast lookup, and the LLM session for actual semantic dedup decisions. This avoids adding another dependency and API key requirement.

### Concurrency Model

```typescript
import pLimit from "p-limit"

const limit = pLimit(concurrency) // default: 5

const results = await Promise.allSettled(
  plan.groups.map((group) =>
    limit(() => generateDocForGroup(client, sessionId, group, context))
  )
)
```

Each call to `generateDocForGroup`:
1. Creates a new session via `client.session.create()`
2. Sends a prompt with file contents + template via `client.session.prompt()`
3. Extracts the generated documentation from the response
4. Writes the result to the destination directory
5. Reports progress back to the progress tracker

### Terminal UI Architecture (Ink v6)

The entire CLI output is rendered as an Ink (React for CLI) application. This provides:

- **Reactive rendering**: State changes in the pipeline automatically update the terminal display — no manual cursor management
- **Multi-line dashboard**: Each file group is rendered as a row with live status (spinner, checkmark, X)
- **Composable components**: Auth prompts, progress dashboard, and final summary are all React components
- **TTY detection**: Falls back to simple log output when piped or in non-TTY environments

```
hemline v1.0.0 · anthropic/claude-sonnet-4

[discovery]  Found 47 files (3 binary skipped)          ✓
[grouping]   12 groups (8 feature, 4 layer)              ✓
[planning]   14 documentation pages planned              ✓

[generation] 7/14 complete

  ✓ features/user.md           UserController, UserService, UserModel
  ✓ features/order.md          OrderController, OrderService
  ✓ features/product.md        ProductController, ProductService
  ◌ features/payment.md        PaymentController, PaymentService
  ◌ layers/controllers.md      All controllers overview
  ⠋ layers/services.md         Generating...
  ⠋ layers/repositories.md     Generating...
  · features/notification.md   Queued
  · features/analytics.md      Queued

[dedup]      Pending
[indexing]   Pending
```

**Key Ink components** (`src/progress.ts`):
- `<App>` — Root component, holds pipeline state
- `<Header>` — Version + model display
- `<PhaseRow>` — Single pipeline phase with status indicator
- `<GenerationDashboard>` — Multi-line group status during generation phase
- `<GroupRow>` — Single file group with spinner/status/label
- `<Summary>` — Final success/failure report with timing
- `<AuthPrompt>` — First-run auth selection (replaces @inquirer/prompts)
- `<FreeModelPicker>` — Free model selection with data security annotations
- `<ApiKeyInput>` — API key entry prompt
