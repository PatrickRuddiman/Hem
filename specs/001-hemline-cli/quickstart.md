# Quickstart: hemline CLI

**Branch**: `001-hemline-cli` | **Date**: 2026-02-16

## Prerequisites

- Node.js 20+

No other tools need to be installed. OpenCode is bundled as an npm dependency and authentication is handled interactively on first run.

## Development Setup

```bash
# Clone the repo
git clone <repo-url>
cd hemline

# Install dependencies
npm install

# Build
npm run build

# Run locally
node dist/index.js -s ./example-project/src -d ./example-project/docs
```

## Project Initialization

```bash
# Initialize the project
npm init -y

# Install production dependencies
npm install @opencode-ai/sdk opencode commander fast-glob vectra p-limit ink ink-spinner react

# Install dev dependencies
npm install -D typescript vitest @types/node @types/react
```

## Key Files to Create

1. **`src/types.ts`** — Shared type definitions (CLIOptions, AuthState, UserPreferences, etc.)
2. **`src/auth.ts`** — Auth detection, first-run prompt, OAuth/API-key flows, free model selection, preferences I/O
3. **`src/index.ts`** — CLI entry point with Commander.js (main command + auth subcommands)
4. **`src/discovery.ts`** — File scanning with fast-glob
5. **`src/grouping.ts`** — File grouping logic
6. **`src/planner.ts`** — Documentation plan generation
7. **`src/orchestrator.ts`** — OpenCode server + parallel sessions
8. **`src/session.ts`** — Individual session prompt construction
9. **`src/dedup.ts`** — Vectra embedding index + dedup logic
10. **`src/output.ts`** — TOC, index, architecture overview generation
11. **`src/progress.ts`** — Ink React components for terminal UI (dashboard, auth prompts, phase display)
12. **`src/templates.ts`** — Doc page templates

## TypeScript Configuration

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "node16",
    "moduleResolution": "node16",
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": true,
    "declaration": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist", "tests"]
}
```

## Smoke Test

```bash
# After building, test against any Node.js project:
npx hemline -s ./src -d ./test-docs -f "**/*.ts"

# First run will prompt for auth setup (no pre-configuration needed).
# Choose "Use free models" for quick testing without an API key.

# Verify output:
ls ./test-docs/
# Should see: index.md, architecture.md, and feature/layer docs

# Verify safety (no source modifications):
git diff
# Should show no changes outside ./test-docs/

# Test auth commands:
npx hemline auth list
npx hemline auth login
```

## Implementation Order

1. **Types** (`types.ts`) — define all interfaces first (including auth types)
2. **Auth** (`auth.ts`) — auth detection, first-run prompt, free model fetch, preferences I/O
3. **CLI** (`index.ts`) — argument parsing, auth subcommands, main wiring
4. **Discovery** (`discovery.ts`) — file scanning
5. **Grouping** (`grouping.ts`) — file relationship analysis
6. **Planner** (`planner.ts`) — doc plan structure
7. **Progress** (`progress.ts`) — terminal output
8. **Templates** (`templates.ts`) — doc page format
9. **Session** (`session.ts`) — single session prompt
10. **Orchestrator** (`orchestrator.ts`) — parallel session management
11. **Dedup** (`dedup.ts`) — embedding + cross-reference
12. **Output** (`output.ts`) — final assembly
13. **Integration tests** — end-to-end CLI test including auth flows
