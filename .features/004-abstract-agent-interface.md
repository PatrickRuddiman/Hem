# Abstract away agent interface (#4)

> Introduce a shared abstract base class for all agents in `src/agents/`, eliminating ~20 lines of duplicated session-creation and auth-error-handling boilerplate from each agent while establishing a consistent, extensible contract for current and future agents.

## Context

Hem is a TypeScript CLI tool (ESM, Node 20+, strict mode) that orchestrates multiple LLM-powered agents via the `@opencode-ai/sdk`. There are eight agent classes in `src/agents/`:

| Agent class | File | Key trait |
|---|---|---|
| `ExplorationAgent` | `exploration-agent.ts` | Returns parsed JSON (`ExplorationFindings`) |
| `GroupingAgent` | `grouping-agent.ts` | Extra constructor param (`projectName`); returns parsed JSON (`FileGroup[] \| null`) |
| `DocumentationAgent` | `documentation-agent.ts` | Writes files via edit tool; returns `void` |
| `OrganizationAgent` | `organization-agent.ts` | Has `runSingle()` / `runParallel()` dispatch; returns `void` |
| `ArbiterAgent` | `arbiter-agent.ts` | Two-phase lifecycle: `run()` returns `{ sessionId }`, `wrapUp()` sends final prompt |
| `CrossRefAgent` | `crossref-agent.ts` | Simple single-prompt; returns `void` |
| `ArchitectureAgent` | `architecture-agent.ts` | Simple single-prompt; returns `void` |
| `IndexAgent` | `index-agent.ts` | Simple single-prompt; returns `void` |

All agents share these dependencies:
- `SessionClient` and `SessionTracker` interfaces from `src/session.ts`
- `promptAndWait` function from `src/session.ts`
- `isAuthExpired` and `AuthExpiredError` from `src/auth.ts`

Every agent test file (7 files in `tests/unit/agents/`) mocks `promptAndWait` at module level and constructs a mock `SessionClient`. Tests cover `buildPrompt()` static methods, `run()` lifecycle, and auth error propagation.

The orchestrator (`src/orchestrator.ts`) instantiates agents by passing `(client, tracker)` and calls their `run()` methods with varying signatures. `OrganizationAgent.runParallel()` internally creates an `ArbiterAgent`.

## Why

Every agent contains a near-identical ~20-line block for session creation with auth-error handling (try/catch on `create`, check `createResult.error`, check `createResult.data`, throw `AuthExpiredError` on auth issues). This block is copy-pasted verbatim across all eight agents, differing only in the session title string and the error message label. This violates DRY, makes auth-handling changes require touching every agent file, and increases the risk of inconsistency.

Abstracting this into a base class will:
1. **Reduce duplication** — remove ~150 lines of identical boilerplate across 8 files.
2. **Centralize auth-error handling** — a single place to update if the auth-detection logic changes.
3. **Establish a consistent contract** — new agents automatically get correct session lifecycle management.
4. **Improve testability** — the base class can be tested once for session-creation and auth-error behavior, reducing redundancy in per-agent tests.

## Approach

Create an **abstract base class** `BaseAgent` in a new file `src/agents/base-agent.ts`. The class encapsulates the shared session-creation and auth-error-handling logic as a `protected` helper method. It stores `client: SessionClient` and `tracker: SessionTracker` as protected instance properties.

**Design decisions:**

1. **Abstract class, not interface** — the value here is shared *implementation* (the session-creation boilerplate), not just a type contract. An abstract class provides both.

2. **Do NOT enforce a common `run()` signature** — the agents' `run()` methods have intentionally different parameter lists and return types (`void`, `ExplorationFindings`, `FileGroup[] | null`, `{ sessionId: string }`). Forcing a single generic signature would add complexity without benefit. The base class provides infrastructure; each subclass defines its own `run()`.

3. **Protected helper method for session creation** — extract the session-creation + auth-error block into a method like `protected async createSession(title: string): Promise<string>` that returns the `sessionId`. This is the single largest source of duplication.

4. **Keep `GroupingAgent`'s extra constructor param** — `GroupingAgent` takes an additional `projectName` in its constructor. The base class constructor accepts `(client, tracker)`. `GroupingAgent` calls `super(client, tracker)` and stores `projectName` itself.

5. **Keep static methods on subclasses** — `buildPrompt()`, `parseResponse()`, and other static helpers are agent-specific and do not benefit from inheritance. They remain as static methods on each concrete class.

6. **Preserve existing public APIs** — all agent classes keep their current constructor signatures and `run()` / `wrapUp()` method signatures. The refactoring is internal only; no changes to how the orchestrator or tests instantiate and call agents.

7. **Test the base class independently** — add a unit test for `BaseAgent` that verifies session creation, auth-error propagation, and error formatting. Simplify per-agent tests by removing redundant auth/session-creation tests where they now just delegate to the base class.

## Integration Points

- **`src/session.ts`** — `SessionClient` and `SessionTracker` interfaces are the constructor dependencies. `promptAndWait` is still called directly by each subclass (it is not part of the base class since some agents call `promptAsync` instead).
- **`src/auth.ts`** — `isAuthExpired` and `AuthExpiredError` are used in the base class's session-creation helper.
- **`src/orchestrator.ts`** — instantiates `ExplorationAgent` and `DocumentationAgent`. No changes needed since constructor signatures are preserved.
- **`src/agents/organization-agent.ts`** — internally instantiates `ArbiterAgent`. No changes needed since constructor signatures are preserved.
- **`tests/unit/agents/*.test.ts`** — all 7 test files mock `SessionClient` and `promptAndWait`. After refactoring, per-agent auth/session-creation error tests can be simplified or removed since that behavior is now tested once on the base class.
- **`tsconfig.json`** — already targets ES2022 with strict mode; abstract classes are fully supported.
- **`vitest`** — the project's test runner. New base-agent tests should follow the same patterns (mock `promptAndWait` at module level, construct mock `SessionClient`).

## Tasks

- [x] Create `src/agents/base-agent.ts` with an abstract `BaseAgent` class — define `protected client: SessionClient` and `protected tracker: SessionTracker` as constructor parameters, and implement a `protected async createSession(title: string): Promise<string>` method that encapsulates the session-creation + auth-error-handling boilerplate currently duplicated across all agents. The method should create a session via `this.client.session.create()`, handle auth-expired errors (both thrown and in `createResult.error`), handle null data, and return the session ID.

- [x] Refactor `CrossRefAgent` to extend `BaseAgent` — remove the duplicated constructor and session-creation block from `run()`, replacing them with `super(client, tracker)` and `this.createSession("Hem: cross-references")`. This is the simplest agent and serves as the template for all other refactors.

- [x] Refactor `ArchitectureAgent` to extend `BaseAgent` — same pattern as CrossRefAgent. Remove duplicated session-creation boilerplate from `run()`.

- [x] Refactor `IndexAgent` to extend `BaseAgent` — same pattern as CrossRefAgent. Remove duplicated session-creation boilerplate from `run()`.

- [x] Refactor `DocumentationAgent` to extend `BaseAgent` — same pattern. Remove duplicated session-creation boilerplate from `run()`.

- [x] Refactor `ExplorationAgent` to extend `BaseAgent` — same pattern. Note this agent's `run()` returns `ExplorationFindings` and has post-processing after `promptAndWait`, but the session-creation portion is identical.

- [ ] Refactor `GroupingAgent` to extend `BaseAgent` — call `super(client, tracker)` in the constructor and keep `projectName` as an additional private property. Remove the duplicated session-creation block from `run()`.

- [ ] Refactor `OrganizationAgent` to extend `BaseAgent` — the session-creation boilerplate appears in both `runSingle()` and `runParallel()` (and `runRecalledWorker()`). Replace all instances with `this.createSession(title)`. The `ArbiterAgent` dependency is unchanged.

- [ ] Refactor `ArbiterAgent` to extend `BaseAgent` — replace the session-creation block in `run()` with `this.createSession("Hem: arbiter")`. The `wrapUp()` method and the fire-and-forget `promptAsync` call remain in the subclass since they are unique to this agent.

- [ ] Add unit tests for `BaseAgent` in `tests/unit/agents/base-agent.test.ts` — test that `createSession()` returns a session ID on success, throws `AuthExpiredError` when `session.create()` throws an auth error, throws `AuthExpiredError` when `createResult.error` indicates auth expiry, and throws a generic error when `createResult.data` is null.

- [ ] Update existing agent tests to remove redundant session-creation/auth-error tests — since these are now centrally tested on `BaseAgent`, per-agent tests that only verify the session-creation error path can be simplified or removed. Keep tests that verify agent-specific behavior (prompt construction, response parsing, unique lifecycle methods like `wrapUp()`).

- [ ] Run `npm test && npm run lint` to verify all tests pass and the codebase remains clean after refactoring.

## References

- Issue: https://github.com/PatrickRuddiman/Hem/issues/4
- `src/session.ts` — `SessionClient`, `SessionTracker`, `promptAndWait` interfaces
- `src/auth.ts` — `isAuthExpired`, `AuthExpiredError` used in the shared boilerplate
- `src/orchestrator.ts` — agent instantiation and calling patterns
