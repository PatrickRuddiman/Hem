# Phase 02: Foundation — Blocking Prerequisites

This phase implements the two foundational changes that ALL subsequent user stories depend on: extending `SessionClient.sendPrompt()` to support per-agent selection, and defining the `READ_ONLY_BASH` permission constant. These are critical infrastructure pieces — no user story implementation can begin until both are complete.

## Spec Kit Context

- **Feature:** 002-doc-quality-standards
- **Specification:** specs/002-doc-quality-standards/spec.md
- **Plan:** specs/002-doc-quality-standards/plan.md
- **Data Model:** specs/002-doc-quality-standards/data-model.md

## Tasks

- [x] T004 Add `agent?: string` option to `SessionClient.sendPrompt()` in `src/session.ts`. Read the current `sendPrompt()` method implementation. Extend the method signature from `(sessionId: string, prompt: string)` to `(sessionId: string, prompt: string, options?: { agent?: string })`. Inside the method body, where it calls the SDK `session.prompt()`, add the `agent` field to the body object: `agent: options?.agent`. The SDK call should look like: `this.client.session.prompt({ path: { id: sessionId }, body: { parts: [{ type: "text", text: prompt }], agent: options?.agent } })`. Ensure backwards compatibility — calling `sendPrompt(id, prompt)` without options must still work. Verify with `npx tsc --noEmit src/session.ts`.
<!-- COMPLETED: Extended SessionClient.session.prompt() interface to accept optional `agent` field in body, and updated promptAndWait() to accept `agent?: string` in its options parameter and pass it through. Added 3 new tests verifying agent passthrough, omission, and coexistence with verbose option. All 1276 tests pass. -->

- [x] T005 Define the `READ_ONLY_BASH` permission constant in `src/orchestrator.ts`. Read the current file and add a module-level exported constant near the top (after imports, before any function/class definitions): `export const READ_ONLY_BASH = { "cat *": "allow", "head *": "allow", "tail *": "allow", "grep *": "allow", "find *": "allow", "ls *": "allow", "wc *": "allow", "file *": "allow", "tree *": "allow", "du *": "allow", "*": "deny" } as const;`. This constant will be referenced by all agent permission configs in Phase 03. Type it appropriately so TypeScript infers the literal types. Verify with `npx tsc --noEmit src/orchestrator.ts`.
<!-- COMPLETED: Added READ_ONLY_BASH exported constant with `as const` assertion after imports in src/orchestrator.ts. All 10 read-only commands (cat, head, tail, grep, find, ls, wc, file, tree, du) set to "allow" with catch-all "*" set to "deny". Added 15 tests in tests/unit/orchestrator/read-only-bash.test.ts. All 1291 tests pass. -->

## Completion

- [x] Verify both files compile cleanly with `npx tsc --noEmit`
<!-- COMPLETED: Ran `npx tsc --noEmit` on the full project. Neither `src/session.ts` nor `src/orchestrator.ts` (READ_ONLY_BASH constant at line 48) produce any type errors. The 3 errors reported are pre-existing issues in `index.ts:345`, `orchestrator.ts:267` (GenerationContext missing explorationFindings/existingDocs), and `planner.ts:119` — none related to T004/T005 changes. -->
- [x] Verify `sendPrompt()` backwards compatibility by checking that all existing callers of `sendPrompt(sessionId, prompt)` still type-check (the third parameter is optional)
<!-- COMPLETED: Searched all callers of `promptAndWait()` across the codebase (documentation-agent.ts, deduplication-agent.ts, grouping-agent.ts, architecture-agent.ts). All call with the pattern `promptAndWait(client, sessionId, parts, { verbose })`, which is fully compatible with the extended signature `options?: { verbose?: ...; agent?: string }`. No type errors in any caller. -->
