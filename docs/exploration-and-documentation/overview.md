# Exploration & Documentation Pipeline

## What it is

The exploration-and-documentation pipeline is Hem's two-phase LLM-driven system
for generating documentation that answers the questions code asks. Phase 1
(exploration) uses a read-only agent to discover questions, integrations,
complexity signals, and cross-group dependencies. Phase 2 (documentation) uses a
writing agent to produce Markdown files that answer every discovered question.

Both phases delegate prompt delivery and session lifecycle to the
[Provider abstraction](../providers/overview.md). The Provider
interface (`src/providers/types.ts:78`) exposes `createSession()` and
`prompt(sessionId, text, options)`, which internally handle session creation,
prompt dispatch, completion tracking, and response extraction. Agents never
interact with the OpenCode SDK or session tracking directly.

## Source files

- `src/agents/exploration-agent.ts` -- ExplorationAgent class
- `src/agents/documentation-agent.ts` -- DocumentationAgent class
- `src/agents/base-agent.ts` -- Abstract base class (shared session creation with auth-error handling)
- `src/merge-utils.ts` -- Merge helper for combining parallel exploration findings
- `src/session.ts` -- Session management infrastructure (SessionClient, SessionTracker, promptAndWait)
- `src/providers/types.ts` -- Provider interface definition
- `src/types.ts` -- Shared type definitions (ExplorationFindings, GenerationContext, etc.)
- `src/orchestrator.ts` -- OpenCode server lifecycle, agent permission configuration, and its own merge function

## How the pipeline works end to end

The pipeline executes in two sequential phases within a single OpenCode server process:

1. **Exploration phase**: For each file group, the orchestrator creates an `ExplorationAgent` instance and calls `run()`. The agent creates an OpenCode session via `this.provider.createSession()`, sends a structured prompt via `this.provider.prompt()` with `agent: "hem-explore"`, and receives the response as raw natural-language text. The return value is `{ groupId, text: response }` conforming to the `ExplorationFindings` type -- no JSON parsing is involved.

2. **Documentation phase**: After all explorations complete, the orchestrator creates a `DocumentationAgent` instance for each group. Each agent receives a `GenerationContext` containing its own group's findings plus cross-group context from all other groups. The agent writes Markdown files directly to disk using the edit tool during the session.

3. **File discovery**: The pipeline does not receive a manifest of written files. Instead, it scans the destination directory after all doc agents complete to discover what was produced.

```mermaid
sequenceDiagram
    participant Orch as Orchestrator
    participant EA as ExplorationAgent
    participant Prov as Provider
    participant OC as OpenCode Server
    participant DA as DocumentationAgent
    participant Disk as Destination Directory

    Note over Orch: Phase 1 — Exploration
    loop For each FileGroup (parallel)
        Orch->>EA: run(group, sourceRoot, allGroups)
        EA->>Prov: createSession()
        Prov->>OC: session.create()
        OC-->>Prov: sessionId
        Prov-->>EA: sessionId
        EA->>Prov: prompt(sessionId, prompt, {agent: "hem-explore"})
        Note over Prov: Provider internally handles<br/>promptAsync → track → readMessages
        Note over OC: Agent reads source files,<br/>discovers questions & integrations
        Prov-->>EA: response text (natural language)
        EA-->>Orch: ExplorationFindings {groupId, text}
    end

    Note over Orch: Merge (if parallel sub-agents)
    Note over Orch: orchestrator.mergeExplorationFindings()

    Note over Orch: Phase 2 — Documentation
    loop For each FileGroup (parallel, gated by dependencies)
        Orch->>DA: run(group, context)
        DA->>Prov: createSession()
        Prov-->>DA: sessionId
        DA->>Prov: prompt(sessionId, prompt, {agent: "hem-doc"})
        Note over OC: Agent reads source files,<br/>fetches official docs,<br/>writes Markdown files
        Prov-->>DA: response (discarded)
        DA-->>Orch: void (files written to disk)
    end

    Note over Orch: Phase 3 — Discovery
    Orch->>Disk: scanExistingDocs()
    Disk-->>Orch: list of generated .md files
```

## Cross-group context

Each documentation agent receives context about all other groups, not just those with declared cross-dependencies. This design decision is intentional:

- `DocumentationAgent.summarizeCrossGroupFindings()` filters only by `currentGroupId`, including every other group's summary text in the prompt.
- This gives the doc agent maximum awareness for cross-referencing, even when the exploration phase did not explicitly detect a dependency.
- The cross-group context is built from each group's `ExplorationFindings.text` (the full natural-language report), prefixed with the group ID as a heading.

For details on how cross-group context is assembled, see [Documentation Agent -- Cross-Group Context](./documentation-agent.md#cross-group-context).

## File discovery after generation

The documentation agent's `run()` method returns `void`. It does not produce a manifest or list of files it created. This is by design:

- The agent has full autonomy over file naming, directory structure, and how many files to create.
- After all doc agents complete, the orchestrator calls `scanExistingDocs()` to discover what was produced by scanning the destination directory for `.md` files.
- This scan-based approach avoids coupling the pipeline to any specific file naming convention and makes it resilient to agents that create unexpected directory structures.

## Merge strategy for parallel exploration

When a file group is explored by multiple sub-agents in parallel, their individual `ExplorationFindings` must be merged into a single combined result.

Two merge implementations exist -- see [Merge Utilities](./merge-utils.md) for a detailed analysis:

- **`src/merge-utils.ts`** exports `mergeExplorationFindings(findings, groupId)` -- parameter order is `(findings[], groupId)`.
- **`src/orchestrator.ts:142`** defines its own `mergeExplorationFindings(groupId, findingsArray)` -- parameter order is `(groupId, findings[])`.

The orchestrator's copy is the one called at runtime. The `merge-utils.ts` version is only imported by its unit test. Both implementations are functionally identical: they concatenate the `text` fields from all findings with `\n\n` separators. See [Merge Utilities](./merge-utils.md) for discussion.

## Error handling and retry semantics

The pipeline handles failures at multiple levels:

- **Session creation failure**: If `provider.createSession()` fails or throws an `AuthExpiredError`, the agent propagates the error. The orchestrator catches this and marks the group as `"failed"` in `GenerationResult`.
- **Auth expiration**: [`AuthExpiredError`](../authentication/troubleshooting.md#authexpirederror) propagates through every API call boundary. When detected during polling within the Provider layer, the tracker rejects all tracked sessions. See [Session Management -- AuthExpiredError Propagation](./session-management.md#authexpirederror-propagation).
- **Prompt timeout**: Per-agent timeout constants are defined in `session.ts`: `EXPLORATION_TIMEOUT_MS` (5 minutes, `session.ts:32`), `DOCUMENTATION_TIMEOUT_MS` (10 minutes, `session.ts:36`), and the hard ceiling `MAX_PROMPT_TIMEOUT_MS` (30 minutes, `session.ts:28`).
- **Doc agent retry**: The orchestrator provides one automatic retry for doc agent failures. On the second failure, the group is marked as permanently failed.
- **Transient poll errors**: Non-auth status poll errors are silently skipped; the next poll cycle retries automatically.

## OpenCode server integration

The orchestrator starts the OpenCode server via `createOpencode()` from `@opencode-ai/sdk`. Key configuration:

- **Model**: Set to `"providerID/modelID"` from the resolved model selection. If `modelID` is `"default"`, the config is omitted so the server uses its own default.
- **Global baseline permissions**: `edit: "deny"`, `bash: "deny"`, `webfetch: "deny"` -- all tools denied by default.
- **Per-agent overrides**: Each agent type gets specific permissions. See [Exploration Agent -- Permissions](./exploration-agent.md#agent-permissions) and [Documentation Agent -- Permissions](./documentation-agent.md#agent-permissions).
- **SSE event stream**: The `SessionTracker` (within the Provider layer) subscribes to `event.subscribe()` for real-time `session.created` events to detect subagent spawning. See [Session Management -- SSE Subscription](./session-management.md#sse-subscription-and-graceful-degradation).

## Provider abstraction layer

Agents do not interact with the OpenCode SDK directly. Instead, they use the `Provider` interface (`src/providers/types.ts:78`), which exposes:

- `createSession()` -- returns an opaque session ID
- `prompt(sessionId, text, options?)` -- sends a prompt and waits for the response text
- `cleanup()` -- tears down the provider

Concrete implementations include `OpenCodeProvider` (wraps the OpenCode SDK server) and `CopilotProvider`. The Provider internally manages session tracking, prompt dispatch, and response extraction -- the same infrastructure documented in [Session Management](./session-management.md), but encapsulated behind a clean interface.

This abstraction allows agents to be tested with mock providers and makes the pipeline independent of any specific LLM backend.

## Streaming pipeline architecture

The documentation phase uses a streaming architecture with per-group gate promises, meaning groups can begin documentation as soon as their exploration completes rather than waiting for all explorations to finish. The orchestrator in `generateDocumentation()` coordinates this:

- Each group's exploration result is stored as it completes.
- Doc agent sessions for a group are launched as soon as that group's exploration findings are available.
- The Provider layer monitors all concurrent sessions via a single poll loop and SSE subscription.

## Related documentation

- [Session Management](./session-management.md) -- SessionClient interface, SessionTracker lifecycle, polling, timeouts
- [Exploration Agent](./exploration-agent.md) -- ExplorationAgent behavior, hem-explore configuration, prompt structure
- [Documentation Agent](./documentation-agent.md) -- DocumentationAgent behavior, hem-doc configuration, buildPrompt data flow
- [Merge Utilities](./merge-utils.md) -- Merge strategy for parallel exploration findings, duplication analysis
- [File Discovery & Grouping](../discovery-and-grouping/overview.md) -- How source files are discovered and grouped into `FileGroup[]`
- [Shared Types (Discovery)](../discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` interfaces
- [Shared Types (UI)](../terminal-ui-and-progress/shared-types.md) -- `ExplorationFindings`, `GenerationContext`, `GenerationResult`
- [Terminal UI & Progress Reporting](../terminal-ui-and-progress/overview.md) -- Real-time dashboard during pipeline execution
- [Inter-Agent Communication](../inter-agent-communication/overview.md) -- Post-generation organization pass that restructures documentation output
- [Cross-Reference Linking](../cross-references/overview.md) -- Post-processing phase that adds inter-document links after organization
- [Post-Processing](../post-processing/overview.md) -- Architecture and index generation that runs after cross-references
- [Search Index](../search-index/overview.md) -- Documentation search index that agents can query during the documentation phase
- [Shared Helpers](../helpers/shared-helpers-overview.md) -- Utility functions (`extractJSON`, `toKebabCase`) used by agents in this pipeline
- [Incremental Generation](../incremental-generation/overview.md) -- How diff-scoping narrows the file set before exploration begins
- [Diff Scoping](../incremental-generation/diff-scoping.md) -- How `scopeToChangedFiles()` filters discovered files to only changed sources
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- Where exploration (step 10d) and documentation (step 10e) execute in the pipeline
