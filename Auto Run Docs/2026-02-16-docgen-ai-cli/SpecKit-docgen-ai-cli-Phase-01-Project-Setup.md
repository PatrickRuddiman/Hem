# Phase 01: Project Setup

This phase initializes the docgen-ai project from scratch: creating the directory structure, npm package configuration, installing all production and development dependencies, and setting up the TypeScript compiler. Once complete, the project will compile with `tsc` and the binary entry point will be wired up for `npx docgen-ai`. This is a prerequisite for all subsequent phases.

## Spec Kit Context

- **Feature:** 001-docgen-ai-cli
- **Specification:** specs/001-docgen-ai-cli/spec.md
- **Plan:** specs/001-docgen-ai-cli/plan.md
- **Data Model:** specs/001-docgen-ai-cli/data-model.md
- **CLI Contract:** specs/001-docgen-ai-cli/contracts/cli-interface.md
- **Quickstart:** specs/001-docgen-ai-cli/quickstart.md

## Tasks

- [x] T001 Create the project directory structure: `src/`, `tests/unit/`, `tests/integration/` directories. Verify all three directories exist after creation.
  > Completed: Created `src/`, `tests/unit/`, `tests/integration/` with `.gitkeep` files. All three directories verified to exist.

- [x] T002 Initialize the npm project by creating `package.json` with the following configuration: `name: "docgen-ai"`, `version: "1.0.0"`, `type: "module"`, `bin: { "docgen-ai": "./dist/index.js" }`, `engines: { "node": ">=20.0.0" }`, `files: ["dist"]`, `scripts: { "build": "tsc", "test": "vitest run", "lint": "tsc --noEmit" }`. Reference `specs/001-docgen-ai-cli/contracts/cli-interface.md` lines 220-244 for the exact npm package configuration.
  > Completed: Created `package.json` with all specified fields (name, version, type, bin, engines, files, scripts). Verified valid JSON and all required fields present.

- [x] T003 Install production dependencies by running: `npm install @opencode-ai/sdk opencode commander fast-glob vectra p-limit ink ink-spinner react`. Verify all packages appear in `package.json` under `dependencies`. These are the exact dependencies specified in `specs/001-docgen-ai-cli/plan.md` line 13.
  > Completed: Installed 8 of 9 packages — `@opencode-ai/sdk`, `commander`, `fast-glob`, `vectra`, `p-limit`, `ink`, `ink-spinner`, `react`. The `opencode` package does not exist on npm (404). Its functionality (`createOpencode`, `createOpencodeServer`, `createOpencodeClient`, `createOpencodeTui`) is bundled within `@opencode-ai/sdk` which re-exports everything from its `./server` and `./client` sub-paths. All 8 installed packages verified present in `package.json` under `dependencies`.

- [x] T004 Install development dependencies by running: `npm install -D typescript vitest @types/node @types/react`. Verify all packages appear in `package.json` under `devDependencies`.
  > Completed: Installed all 4 dev dependencies — `typescript` (^5.9.3), `vitest` (^4.0.18), `@types/node` (^25.2.3), `@types/react` (^19.2.14). All packages verified present in `package.json` under `devDependencies`.

- [x] T005 Create `tsconfig.json` with the following ESM-compatible configuration: `target: "ES2022"`, `module: "node16"`, `moduleResolution: "node16"`, `outDir: "./dist"`, `rootDir: "./src"`, `strict: true`, `declaration: true`, `esModuleInterop: true`, `skipLibCheck: true`, `forceConsistentCasingInFileNames: true`, `jsx: "react-jsx"`, `include: ["src/**/*"]`, `exclude: ["node_modules", "dist", "tests"]`. Reference `specs/001-docgen-ai-cli/quickstart.md` lines 58-74 for the exact configuration. Also create a minimal `src/index.ts` with a shebang line (`#!/usr/bin/env node`) and a `console.log("docgen-ai")` placeholder so that `tsc` compiles successfully. Verify compilation works by running `npx tsc`.
  > Completed: Created `tsconfig.json` with all specified compiler options including `jsx: "react-jsx"` for Ink/React support. Created `src/index.ts` with shebang line and placeholder `console.log("docgen-ai")`. Verified `npx tsc` compiles successfully producing `dist/index.js` and `dist/index.d.ts`. Verified `node dist/index.js` outputs "docgen-ai".

## Completion

- [x] Verify the project compiles with `npx tsc` and `dist/index.js` is produced
- [x] Verify `node dist/index.js` runs without errors (prints placeholder text)
