# hemline Development Guidelines

Auto-generated from all feature plans. Last updated: 2026-02-16

## Active Technologies
- TypeScript 5.x, compiled to ESM, targeting Node.js 20+ + `@opencode-ai/sdk` (AI backbone), `opencode` (bundled runtime), `commander` (CLI), `ink` + `ink-spinner` + `react` (terminal UI), `vectra` (local vector store), `fast-glob` (file discovery), `p-limit` (concurrency control) (002-doc-quality-standards)
- Local filesystem (documentation output) + Vectra folder-based vector index (ephemeral per run) + `~/.config/hemline/preferences.json` (user preferences) (002-doc-quality-standards)

- TypeScript 5.x, compiled to ESM, targeting Node.js 20+ + `@opencode-ai/sdk` (AI backbone), `opencode` (server runtime, bundled), `commander` (CLI), `ink` + `ink-spinner` + `react` (terminal UI — interactive prompts, real-time multi-line dashboard), `vectra` (local vector store), `fast-glob` (file discovery), `p-limit` (concurrency control) (001-hemline-cli)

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
- Free models are fetched dynamically from the OpenCode Zen catalog, never hardcoded
- Auth is handled end-to-end by hemline (first-run prompt, OAuth, API keys, free models)
- All writes confined to destination directory via OpenCode permission system
- User preferences persisted in `~/.config/hemline/preferences.json`

## Recent Changes
- 002-doc-quality-standards: Added TypeScript 5.x, compiled to ESM, targeting Node.js 20+ + `@opencode-ai/sdk` (AI backbone), `opencode` (bundled runtime), `commander` (CLI), `ink` + `ink-spinner` + `react` (terminal UI), `vectra` (local vector store), `fast-glob` (file discovery), `p-limit` (concurrency control)

- 001-hemline-cli: Added TypeScript 5.x, compiled to ESM, targeting Node.js 20+ + `@opencode-ai/sdk` (AI backbone), `opencode` (bundled runtime), `commander` (CLI), `vectra` (local vector store), `fast-glob` (file discovery), `p-limit` (concurrency control), `ink` + `ink-spinner` + `react` (terminal UI)
- 001-hemline-cli: Updated spec/plan with auth architecture: first-run prompt, `hemline auth` subcommands, dynamic free model discovery, `--model` flag, preferences persistence

<!-- MANUAL ADDITIONS START -->
<!-- MANUAL ADDITIONS END -->
