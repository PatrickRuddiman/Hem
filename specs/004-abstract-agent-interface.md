# Abstract away agent interface (#4)

> Extract a shared base agent interface/class that encapsulates the common session lifecycle (create, prompt, wait, error handling) used by all agents in `src/agents/`, then refactor every agent to use it — eliminating duplicated boilerplate and establishing a consistent contract for future agents.

## Context

Hem is a TypeScript 5.x ESM project (Node.js 20+) that uses the `@opencode-ai/sdk` to orchestrate multiple LLM-powered agents for documentation generation. The agents live under `src/agents/` and currently include eight classes:

- **ExplorationAgent** (`exploration-agent.ts`) — reads source code, returns structured `ExplorationFindings` JSON
- **GroupingAgent** (`grouping-agent.ts`) — groups files into documentation topics, returns `FileGroup[]` or `null`
- **DocumentationAgent** (`documentation-agent.ts`) — generates doc files via the edit tool, returns void
- **ArchitectureAgent** (`architecture-agent.ts`) — generates `architecture.md`, returns void
- **IndexAgent** (`index-agent.ts`) — generates `index.md`, returns void
- **OrganizationAgent** (`organization-agent.ts`) — organizes/deduplicates docs, returns void (supports parallel workers)
- **CrossRefAgent** (`crossref-agent.ts`) — adds cross-reference links, returns void
- **ArbiterAgent** (`arbiter-agent.ts`) — coordinates parallel org workers, returns `{ sessionId }` (fire-and-forget initial prompt, separate `wrapUp()` call)

All agents share a common infrastructure defined in `src/session.ts`:

- `SessionClient` — minimal interface for OpenCode session operations (create, promptAsync, status, messages, abort, delete, event.subscribe)
- `SessionTracker` — centralized session completion tracker with subagent awareness
- `promptAndWait()` — shared helper that fires a prompt asynchronously, tracks completion, and reads response messages
- `extractJSON()`, `extractMarkdown()` — response parsing helpers

The orchestrator (`src/orchestrator.ts`) creates agents by passing `client` and `tracker`, and the main pipeline (`src/index.ts`) instantiates agents with `new AgentClass(orchestrator.client as any, tracker)`.

Each agent's `run()` method currently duplicates a significant amount of boilerplate:

1. Build prompt (via a static `buildPrompt()` method)
2. Create a new OpenCode session (`client.session.create()`)
3. Handle auth errors on session creation (with `isAuthExpired` / `AuthExpiredError`)
4. Validate the creation result (check for error, missing data)
5. Call `promptAndWait()` with the session ID, prompt parts, agent name, tracker, and label
6. Optionally extract and parse the response (for agents that return structured data)

Steps 2-5 are nearly identical across all agents (the `ExplorationAgent`, `DocumentationAgent`, `ArchitectureAgent`, `IndexAgent`, `CrossRefAgent`, and `OrganizationAgent.runSingle` all follow this exact pattern). The only variations are:

- The OpenCode agent name string (e.g., `"hem-explore"`, `"hem-doc"`, `"hem-arch"`)
- The session title (e.g., `"Hem: explore — <label>"`)
- Whether response parts are returned or discarded
- The `ArbiterAgent` uses `promptAsync` (fire-and-forget) instead of `promptAndWait` for its initial prompt

Tests for all agents live under `tests/unit/agents/` and follow a consistent pattern: mock `promptAndWait` at module level, create a mock `SessionClient`, and test both the static methods (pure functions) and the `run()` method.

## Why

The current agent code has significant duplication. Every agent repeats the same ~25-30 lines for session creation, error handling, and prompt dispatch. This creates several problems:

1. **Maintenance burden**: Any change to the session lifecycle pattern (e.g., adding retry logic, changing error handling, adding telemetry) must be replicated across all 8 agent files.
2. **Inconsistency risk**: Subtle differences can creep in across agents (and already have — e.g., some agents handle `createResult.error` slightly differently).
3. **Barrier to new agents**: Adding a new agent type requires copying the boilerplate and hoping nothing is missed.
4. **Readability**: The essential logic of each agent (prompt construction and response handling) is buried in session lifecycle code.

Abstracting the common pattern into a shared interface/base class will:
- Enforce a consistent contract for all current and future agents
- Centralize session lifecycle management in one place
- Make each agent's unique logic more visible and easier to understand
- Reduce the surface area for bugs

## Approach

Define a **base abstract class** (e.g., `BaseAgent`) in a new file `src/agents/base-agent.ts` that encapsulates the shared session lifecycle. The base class should:

1. **Accept `SessionClient` and `SessionTracker` in the constructor** — matching the existing pattern all agents use.

2. **Provide a protected method** (e.g., `createSessionAndPrompt()` or `runSession()`) that handles:
   - Session creation via `client.session.create()` with a configurable title
   - Auth error handling on creation (the duplicated `isAuthExpired` / `AuthExpiredError` pattern)
   - Validation of the creation result
   - Calling `promptAndWait()` with the session ID, prompt parts, and agent-specific options (agent name, tracker, label)
   - Returning the response `MessagePart[]`

3. **Keep the design pragmatic**: The goal is to extract the _common_ boilerplate, not to force every agent into a rigid template. Agents with unique lifecycle needs (like `OrganizationAgent.runParallel` or `ArbiterAgent`'s fire-and-forget) should be able to use the shared helper selectively. The base class should provide building blocks, not dictate the entire flow.

4. **Preserve static methods**: Each agent's `buildPrompt()` and `parseResponse()` methods are pure functions used by tests. These should remain as static methods on each agent class (or be left as-is). The refactoring should focus on the instance method lifecycle, not the prompt construction.

5. **Preserve backward compatibility**: The public API of each agent (constructor signature, `run()` method signature, return types) should not change. Callers in `src/index.ts` and `src/orchestrator.ts` should not need modification beyond possibly updating import paths.

The approach should favor a **concrete base class with shared implementation** over a pure interface, since the shared code is implementation, not just a contract. TypeScript abstract classes are the right tool here.

## Integration Points

- **`src/session.ts`**: The `SessionClient`, `SessionTracker`, `promptAndWait()`, `MessagePart`, and auth-related imports are the foundation. The base agent class imports and uses these directly.

- **`src/auth.ts`**: The `isAuthExpired()` and `AuthExpiredError` utilities are used in the shared session creation pattern. These should be imported by the base class.

- **`src/index.ts`**: Instantiates all agents with `new AgentClass(orchestrator.client as any, tracker)`. The `as any` cast exists because the SDK client type is wider than `SessionClient`. The base class constructor should accept `SessionClient` to maintain this pattern.

- **`src/orchestrator.ts`**: Creates `DocumentationAgent` and `ExplorationAgent` instances and passes them to `generateDocumentation()` and `runExploration()`. These functions accept the concrete agent types, not an interface — this should remain unchanged.

- **Test files** (`tests/unit/agents/*.test.ts`): All agent tests mock `promptAndWait` at module level and create mock `SessionClient` objects. Tests for the base class should follow the same pattern. Existing agent tests should continue to pass with minimal changes (updated imports).

- **Vitest**: Test runner (`vitest run`). Tests use `vi.mock`, `vi.fn()`, `describe`/`it`/`expect` from Vitest.

- **TypeScript strict mode**: The project uses `"strict": true` in `tsconfig.json`. All new code must be fully typed.

- **ESM**: The project is `"type": "module"` with `.js` extensions in import specifiers (TypeScript's `node16` module resolution).

## Tasks

- [ ] **Create the base agent class** — define `BaseAgent` (or similar) in `src/agents/base-agent.ts` as an abstract class. It should accept `SessionClient` and `SessionTracker` in its constructor and expose a protected helper method that handles session creation, auth error handling, creation result validation, and `promptAndWait()` dispatch. The helper should accept parameters for session title, prompt text/parts, OpenCode agent name, and tracker label. It should return `MessagePart[]`. Import shared dependencies (`SessionClient`, `SessionTracker`, `promptAndWait`, `isAuthExpired`, `AuthExpiredError`) once in this module.

- [ ] **Refactor `ExplorationAgent` to extend `BaseAgent`** — replace the duplicated session creation and prompt dispatch code in `run()` with a call to the base class helper. Keep the static `buildPrompt()` and `parseResponse()` methods. The `run()` method should still build the prompt, call the base helper to get response parts, and then parse the response. Verify existing tests still pass.

- [ ] **Refactor `GroupingAgent` to extend `BaseAgent`** — note that `GroupingAgent` has a third constructor parameter (`projectName`). Extend `BaseAgent` and pass `client` and `tracker` to `super()`, keeping `projectName` as an additional instance field. Replace the session lifecycle boilerplate in `run()`. This agent also returns `null` on session creation failure instead of throwing — decide whether to preserve this behavior in the base class (e.g., via a try/catch in `run()`) or let the base throw and catch in `GroupingAgent.run()`.

- [ ] **Refactor `DocumentationAgent` to extend `BaseAgent`** — straightforward replacement of session creation + `promptAndWait` boilerplate. The `run()` method discards response parts. Keep static methods.

- [ ] **Refactor `ArchitectureAgent` to extend `BaseAgent`** — same pattern as `DocumentationAgent`. Replace boilerplate in `run()`.

- [ ] **Refactor `IndexAgent` to extend `BaseAgent`** — same pattern as `DocumentationAgent` and `ArchitectureAgent`.

- [ ] **Refactor `CrossRefAgent` to extend `BaseAgent`** — same pattern as `DocumentationAgent`.

- [ ] **Refactor `OrganizationAgent` to extend `BaseAgent`** — the `runSingle()` method follows the standard pattern and should use the base helper. The `runParallel()` method has a more complex lifecycle (multiple sessions, SSE relay, arbiter coordination) — it should use the base helper for individual session creation where appropriate, but the overall orchestration logic stays in `OrganizationAgent`. The `runRecalledWorker()` private method also follows the standard session lifecycle and should use the base helper.

- [ ] **Refactor `ArbiterAgent` to extend `BaseAgent`** — the arbiter has a unique lifecycle: it uses `promptAsync` (fire-and-forget) for the initial prompt instead of `promptAndWait`, and has a separate `wrapUp()` method that uses `promptAndWait`. The base class helper covers the `wrapUp()` case. For the initial `run()`, the arbiter may need to use `client.session.create()` directly (or the base class could expose the session creation as a separate protected method). Design the base class API to accommodate this without forcing the arbiter into an incompatible pattern.

- [ ] **Write unit tests for the base agent class** — create `tests/unit/agents/base-agent.test.ts` with tests covering: successful session creation and prompt dispatch, auth error handling on session creation, creation result validation (error response, missing data), verbose logging callbacks, and correct parameter forwarding to `promptAndWait`. Follow the existing test patterns (mock `promptAndWait`, mock `SessionClient`).

- [ ] **Verify all existing tests pass** — run `npm test` to confirm no regressions. The refactoring should be behavior-preserving; all existing agent tests should pass without modification (or with minimal import updates). Run `npm run lint` to ensure TypeScript compilation succeeds with strict mode.

## References

- Issue: https://github.com/PatrickRuddiman/Hem/issues/4
- OpenCode SDK: `@opencode-ai/sdk` — `createOpencode()`, session API
- Existing session infrastructure: `src/session.ts` — `SessionClient`, `SessionTracker`, `promptAndWait()`
- TypeScript abstract classes: https://www.typescriptlang.org/docs/handbook/2/classes.html#abstract-classes-and-members
