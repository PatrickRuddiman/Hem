# Hem Development Guidelines

Auto-generated from all feature plans. Last updated: 2026-02-16

## Active Technologies
- TypeScript 5.x, compiled to ESM, targeting Node.js 20+ + `@opencode-ai/sdk` (AI backbone), `opencode` (bundled runtime), `commander` (CLI), `ink` + `ink-spinner` + `react` (terminal UI), `better-sqlite3` (local search index via FTS5), `fast-glob` (file discovery), `p-limit` (concurrency control), `zod` (MCP server schema validation)
- Local filesystem (documentation output) + SQLite FTS5 search index (`.hem/index.sqlite`, ephemeral per run) + `~/.config/hem/preferences.json` (user preferences) + `.hem/config.json` (per-project model selection)

## Project Structure

```text
src/
  index.ts                # CLI entry point + auth/config/generate subcommands
  auth.ts                 # Auth detection, first-run prompt, free-model fetch, preferences
  discovery.ts            # File scanning
  grouping.ts             # File grouping (group sizing + folder priors merged here)
  diff-scope.ts           # Incremental scoping via git diff + import graph
  import-graph.ts         # Build the project import graph for diff scoping
  changelog.ts            # Per-run changelog writer (records last SHA + changed docs)
  orchestrator.ts         # Pipeline orchestration: explore → doc → arch → org → xref
  session.ts              # Single-session prompt construction + SSE event types
  output.ts               # Table-of-contents + index + architecture overview writers
  progress.tsx            # Ink/React terminal UI (dashboard, prompts, phase display)
  decision-queue.ts       # Sequences MERGE/DELETE arbiter decisions to avoid races
  broadcast-mcp.ts        # MCP server exposing the worker-broadcast tool
  search-mcp.ts           # MCP server exposing the search-index tool to agents
  search-index.ts         # SQLite FTS5 search index (replaces vectra)
  resources.ts            # System resource probing (cpus, mem) → concurrency caps
  server-utils.ts         # OpenCode server lifecycle + retry helpers
  worktree.ts             # Isolated git-worktree pipeline (`--worktree` flag)
  types.ts                # Shared type definitions (CLIOptions discriminated union, etc.)
  agents/
    base-agent.ts         # Shared lifecycle for all agents
    base-arbiter.ts       # Shared lifecycle for arbiter agents
    parallel-coordinator.ts  # killSession + buildRecallPrompt shared by parallel agents
    exploration-agent.ts  # Phase 1: per-group code exploration
    documentation-agent.ts# Phase 2: per-group documentation writer
    architecture-agent.ts # Phase 3: project-level architecture overview
    organization-agent.ts # Phase 4: parallel organize/dedupe + arbiter
    arbiter-agent.ts      # Arbiter for the organize phase
    crossref-agent.ts     # Phase 5: parallel cross-reference linking + arbiter
    crossref-arbiter-agent.ts # Arbiter for the crossref phase
    index-agent.ts        # Phase 6: index file writer
  providers/
    types.ts              # Provider interface + ProviderConfig + SseEvent types
    index.ts              # Barrel + PROVIDER_REGISTRY + createProviderFromConfig
    opencode.ts           # OpenCode provider (default fallback)
    copilot.ts            # GitHub Copilot provider (alias-routed via registry)
  helpers/
    format.ts             # Output-formatting helpers
    parsing.ts            # Markdown / link parsing helpers
    paths.ts              # Path-manipulation helpers
    strings.ts            # String-manipulation helpers
    index.ts              # Barrel re-export
tests/
```

## Commands

npm test && npm run lint

## Code Style

TypeScript 5.x, compiled to ESM, targeting Node.js 20+: Follow standard conventions

## Key Design Decisions

- OpenCode is bundled as an npm dependency — users do NOT need to install it globally
- Free models are fetched dynamically from the OpenCode catalog, never hardcoded
- Auth is handled end-to-end by Hem (first-run prompt, OAuth, API keys, free models)
- All writes confined to destination directory via OpenCode permission system
- User preferences persisted in `~/.config/hem/preferences.json`
- Provider selection routes through `PROVIDER_REGISTRY` in `src/providers/index.ts` —
  to add a new provider, register a factory there; call sites never branch on provider IDs
- The retry policy used by the orchestrator is centralized in `runWithRetry`
  (exported from `src/orchestrator.ts`); per-agent code should use it rather than open-coding loops
- Parallel-worker agents (organization, crossref) share `killSession` and
  `buildRecallPrompt` from `src/agents/parallel-coordinator.ts`; the SSE event-loop
  itself stays inline in each agent due to closure-over-state (see vibe-clean audit §2.4)

## Recent Changes
- Replaced the planned Vectra embedding store with a SQLite FTS5 search index (`src/search-index.ts`); removed the `vectra` dependency.
- 001-hem-cli: Auth architecture — first-run prompt, `hem auth` subcommands, dynamic free model discovery, `--model` flag, preferences persistence.
- vibe-clean: Extracted `BaseArbiter`, `parallel-coordinator`, `runWithRetry`, and `PROVIDER_REGISTRY`; merged `grouping-priors` into `grouping`; split `CLIOptions` into a discriminated union.

<!-- MANUAL ADDITIONS START -->
<!-- MANUAL ADDITIONS END -->
