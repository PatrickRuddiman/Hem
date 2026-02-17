# Quickstart: Documentation Quality Standards & Agent Prompt System

**Branch**: `002-doc-quality-standards` | **Date**: 2026-02-17

## Prerequisites

- Node.js 20+
- Existing hemline codebase (from 001-hemline-cli)
- All 001 dependencies already installed

No new dependencies are introduced by this feature. All changes use the existing `@opencode-ai/sdk` per-agent configuration capabilities.

## Development Setup

```bash
# Switch to the feature branch
git checkout 002-doc-quality-standards

# Install dependencies (should be a no-op if 001 deps are installed)
npm install

# Build
npm run build

# Run tests
npm test
```

## Key Files to Modify

### New Files

1. **`src/agents/exploration-agent.ts`** — ExplorationAgent class following the established agent pattern (constructor + `buildPrompt()` + `run()`)
2. **`src/agents/merge-agent.ts`** — MergeAgent class following the same pattern
3. **`tests/unit/agents/exploration-agent.test.ts`** — Unit tests for ExplorationAgent
4. **`tests/unit/agents/merge-agent.test.ts`** — Unit tests for MergeAgent

### Modified Files

5. **`src/types.ts`** — Add `ExplorationFindings`, `CodeQuestion`, `IntegrationDiscovery`, `ComplexitySignal`, `StyleGuideReference`, `MergeDecision`, `TSGPage`, `AgentPermissionConfig` types. Modify `DocumentationPlan`, `PlannedTopic`, `GenerationContext`, `PageTemplateData`, `ProgressState`
6. **`src/templates.ts`** — Replace `getPageTemplate()` and `formatPageFromTemplate()` with new WHAT/WHY/HOW template. Add `getTSGTemplate()` and `formatTSGFromTemplate()`. Update `PageTemplateData` interface. Add `TSGTemplateData` interface
7. **`src/orchestrator.ts`** — Replace global permissions with per-agent permission configs. Add two-phase pipeline (exploration → generation). Add merge phase
8. **`src/session.ts`** — Add `agent?: string` option to `sendPrompt()` method
9. **`src/agents/documentation-agent.ts`** — Rewrite prompt to follow new quality standards. Remove file content embedding. Add exploration findings as input
10. **`src/agents/architecture-agent.ts`** — Rewrite prompt to generate Mermaid diagrams. Add exploration findings as input
11. **`src/agents/grouping-agent.ts`** — Update to use per-agent permission config (agent name)
12. **`src/agents/deduplication-agent.ts`** — Update to use per-agent permission config (agent name)
13. **`src/planner.ts`** — Add TSG topic planning. Update hierarchy to include `tsgs/` folder
14. **`src/output.ts`** — Add TSG folder support. Update index.md and topic-index.md generation
15. **`src/progress.ts`** — Add exploration phase and merge phase to the dashboard

## Implementation Order

1. **Types** (`types.ts`) — Add all new interfaces and modify existing ones
2. **Session** (`session.ts`) — Add `agent` option to `sendPrompt()`
3. **Templates** (`templates.ts`) — New WHAT/WHY/HOW template + TSG template
4. **ExplorationAgent** (`exploration-agent.ts`) — New agent class + tests
5. **DocumentationAgent** (`documentation-agent.ts`) — Rewrite prompt + update tests
6. **ArchitectureAgent** (`architecture-agent.ts`) — Add Mermaid diagrams + update tests
7. **MergeAgent** (`merge-agent.ts`) — New agent class + tests
8. **GroupingAgent** (`grouping-agent.ts`) — Update permission config + tests
9. **DeduplicationAgent** (`deduplication-agent.ts`) — Update permission config + tests
10. **Planner** (`planner.ts`) — Add TSG planning + update tests
11. **Output** (`output.ts`) — TSG folder support + update tests
12. **Orchestrator** (`orchestrator.ts`) — Per-agent permissions, two-phase pipeline, merge phase
13. **Progress** (`progress.ts`) — Exploration + merge phases in dashboard
14. **Integration tests** — End-to-end CLI test with new pipeline

## Smoke Test

```bash
# After building, test against any Node.js project:
npx hemline -s ./src -d ./test-docs

# Verify output structure:
ls ./test-docs/
# Should see: index.md, architecture.md, topic-index.md, features/, layers/, tsgs/

# Verify architecture.md contains Mermaid diagrams:
grep -c '```mermaid' ./test-docs/architecture.md
# Should be >= 1

# Verify no verbatim source code in feature docs:
# (Manual check: open a feature doc and confirm no TypeScript code blocks
#  from the source codebase are embedded)

# Verify TSG bidirectional links:
grep -r 'tsgs/' ./test-docs/features/
# Should show links from feature pages to TSGs
grep -r 'features/' ./test-docs/tsgs/
# Should show links from TSGs back to feature pages

# Verify safety (no source modifications):
git diff
# Should show no changes outside ./test-docs/

# Test merge behavior:
# Run hemline twice on the same project — second run should merge, not overwrite
npx hemline -s ./src -d ./test-docs
# Check that existing accurate content is preserved
```

## Testing Strategy

Each agent's `buildPrompt()` method is a pure static function — test it by verifying the prompt string contains the right instructions and data without needing an OpenCode session.

```bash
# Run all unit tests
npm test

# Run only agent tests
npx vitest run tests/unit/agents/

# Run only template tests
npx vitest run tests/unit/templates.test.ts
```
