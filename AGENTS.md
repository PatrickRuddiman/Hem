# Hem Development Guidelines

Auto-generated from all feature plans. Last updated: 2026-02-16

## Active Technologies
- TypeScript 5.x, compiled to ESM, targeting Node.js 20+ + `@opencode-ai/sdk` (AI backbone), `opencode` (bundled runtime), `commander` (CLI), `ink` + `ink-spinner` + `react` (terminal UI), `better-sqlite3` (local search index via FTS5), `fast-glob` (file discovery), `p-limit` (concurrency control), `zod` (MCP server schema validation)
- Local filesystem (documentation output) + SQLite FTS5 search index (`.hem/index.sqlite`, ephemeral per run) + `~/.config/hem/preferences.json` (user preferences) + `.hem/config.json` (per-project model selection)

## Project Structure

```text
src/
  index.ts          # CLI entry point + auth subcommands
  auth.ts           # Auth detection, first-run prompt, free model fetch, preferences
  discovery.ts      # File scanning
  grouping.ts       # File grouping
  planner.ts        # Documentation plan generation
  orchestrator.ts   # OpenCode server lifecycle + parallel sessions
  session.ts        # Single session prompt construction
  dedup.ts          # Vectra embedding index + dedup
  output.ts         # TOC, index, architecture overview
  progress.ts       # Ink React components for terminal UI (dashboard, prompts, phase display)
  templates.ts      # Doc page templates
  types.ts          # Shared type definitions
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

## Recent Changes
- Replaced the planned Vectra embedding store with a SQLite FTS5 search index (`src/search-index.ts`); removed the `vectra` dependency.
- 001-hem-cli: Auth architecture — first-run prompt, `hem auth` subcommands, dynamic free model discovery, `--model` flag, preferences persistence.

<!-- MANUAL ADDITIONS START -->
<!-- MANUAL ADDITIONS END -->
