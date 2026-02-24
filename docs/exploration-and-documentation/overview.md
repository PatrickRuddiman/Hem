# Exploration & Documentation Pipeline

## What it is

The exploration-and-documentation pipeline is Hem's two-phase LLM-driven system
for generating documentation that answers the questions code asks. Phase 1
(exploration) uses a read-only agent to discover questions, integrations,
complexity signals, and cross-group dependencies. Phase 2 (documentation) uses a
writing agent to produce Markdown files that answer every discovered question.
Both phases share a common session management layer that handles async prompting,
completion tracking, and response extraction.

## Source files

- `src/session.ts` -- Session management, tracking, and response extraction
- `src/agents/exploration-agent.ts` -- ExplorationAgent class
- `src/agents/documentation-agent.ts` -- DocumentationAgent class
- `src/types.ts` -- Shared type definitions (ExplorationFindings, GenerationContext, etc.)
- `src/orchestrator.ts` -- OpenCode server lifecycle and agent permission configuration

## How the pipeline works end to end

The pipeline executes in two sequential phases within a single OpenCode server process:

1. **Exploration phase**: For each file group, the orchestrator creates an `ExplorationAgent` instance and calls `run()`. The agent creates an OpenCode session, sends a structured prompt via the `hem-explore` agent, and parses the JSON response into `ExplorationFindings`.

2. **Documentation phase**: After all explorations complete, the orchestrator creates a `DocumentationAgent` instance for each group. Each agent receives a `GenerationContext` containing its own group's findings plus cross-group context from all other groups. The agent writes Markdown files directly to disk using the edit tool.

3. **File discovery**: The pipeline does not receive a manifest of written files. Instead, it scans the destination directory after all doc agents complete to discover what was produced.

```mermaid
sequenceDiagram
    participant Orch as Orchestrator
    participant OC as OpenCode Server
    participant EA as ExplorationAgent
    participant DA as DocumentationAgent
    participant Disk as Destination Directory

    Note over Orch: Phase 1 — Exploration
    loop For each FileGroup (parallel)
        Orch->>EA: run(group, sourceRoot, allGroups)
        EA->>OC: session.create()
        OC-->>EA: sessionId
        EA->>OC: promptAsync(sessionId, prompt, agent="hem-explore")
        EA->>OC: tracker.track(sessionId)
        Note over OC: Agent reads source files,<br/>discovers questions & integrations
        OC-->>EA: session complete (absent from status map)
        EA->>OC: session.messages(sessionId)
        OC-->>EA: response parts (JSON)
        EA->>EA: parseResponse() — validate JSON structure
        EA-->>Orch: ExplorationFindings
    end

    Note over Orch: Phase 2 — Documentation
    loop For each FileGroup (parallel, gated by dependencies)
        Orch->>DA: run(group, context)
        DA->>OC: session.create()
        OC-->>DA: sessionId
        DA->>OC: promptAsync(sessionId, prompt, agent="hem-doc")
        DA->>OC: tracker.track(sessionId)
        Note over OC: Agent reads source files,<br/>fetches official docs,<br/>writes Markdown files
        OC-->>DA: session complete
        DA-->>Orch: void (files written to disk)
    end

    Note over Orch: Phase 3 — Discovery
    Orch->>Disk: scanExistingDocs()
    Disk-->>Orch: list of generated .md files
```

## Cross-group context

Each documentation agent receives context about all other groups, not just those with declared cross-dependencies. This design decision is intentional:

- `DocumentationAgent.summarizeCrossGroupFindings()` filters only by `currentGroupId`, including every other group's summary, integrations, and dependencies in the prompt.
- This gives the doc agent maximum awareness for cross-referencing, even when the exploration phase did not explicitly detect a dependency.
- The cross-group context is a summarized view (group ID, summary paragraph, integration names, declared dependencies) rather than full findings, keeping prompt size manageable.

For details on how cross-group context is assembled, see [Documentation Agent -- Cross-Group Context](./documentation-agent.md#cross-group-context).

## File discovery after generation

The documentation agent's `run()` method returns `void`. It does not produce a manifest or list of files it created. This is by design:

- The agent has full autonomy over file naming, directory structure, and how many files to create.
- After all doc agents complete, the orchestrator calls `scanExistingDocs()` to discover what was produced by scanning the destination directory for `.md` files.
- This scan-based approach avoids coupling the pipeline to any specific file naming convention and makes it resilient to agents that create unexpected directory structures.

## Error handling and retry semantics

The pipeline handles failures at multiple levels:

- **Session creation failure**: If `session.create()` fails or returns an error, the agent throws immediately. The orchestrator catches this and marks the group as `"failed"` in `GenerationResult`.
- **Auth expiration**: `AuthExpiredError` propagates through every API call boundary (`promptAsync`, `session.status`, `session.messages`). When detected during polling, the tracker rejects all tracked sessions. See [Session Management -- AuthExpiredError Propagation](./session-management.md#authexpirederror-propagation).
- **Prompt timeout**: If a session exceeds `MAX_PROMPT_TIMEOUT_MS` (30 minutes), the tracker resolves with `"timeout"`. The agent returns whatever partial response exists.
- **Parse failure (exploration only)**: If `parseResponse()` returns `null`, the exploration agent throws with a descriptive error. The entire group's exploration fails.
- **Doc agent retry**: The orchestrator provides one automatic retry for doc agent failures. On the second failure, the group is marked as permanently failed.
- **Transient poll errors**: Non-auth status poll errors are silently skipped; the next poll cycle retries automatically.

## OpenCode server integration

The orchestrator starts the OpenCode server via `createOpencode()` from `@opencode-ai/sdk`. Key configuration:

- **Model**: Set to `"providerID/modelID"` from the resolved model selection. If `modelID` is `"default"`, the config is omitted so the server uses its own default.
- **Global baseline permissions**: `edit: "deny"`, `bash: "deny"`, `webfetch: "deny"` -- all tools denied by default.
- **Per-agent overrides**: Each agent type gets specific permissions. See [Exploration Agent -- Permissions](./exploration-agent.md#agent-permissions) and [Documentation Agent -- Permissions](./documentation-agent.md#agent-permissions).
- **SSE event stream**: The `SessionTracker` subscribes to `event.subscribe()` for real-time `session.created` events to detect subagent spawning. See [Session Management -- SSE Subscription](./session-management.md#sse-subscription-and-graceful-degradation). This same SSE subscription mechanism is used by the [inter-agent communication layer](../inter-agent-communication/message-routing.md#sse-event-schema) for broadcast relay.

## Streaming pipeline architecture

The documentation phase uses a streaming architecture with per-group gate promises, meaning groups can begin documentation as soon as their exploration completes rather than waiting for all explorations to finish. The orchestrator in `generateDocumentation()` coordinates this:

- Each group's exploration result is stored as it completes.
- Doc agent sessions for a group are launched as soon as that group's exploration findings are available.
- A centralized `SessionTracker` monitors all concurrent sessions via a single poll loop and SSE subscription.

## Related documentation

- [Session Management](./session-management.md) -- SessionClient interface, SessionTracker lifecycle, polling, timeouts
- [Exploration Agent](./exploration-agent.md) -- ExplorationAgent behavior, hem-explore configuration, prompt structure
- [Documentation Agent](./documentation-agent.md) -- DocumentationAgent behavior, hem-doc configuration, buildPrompt data flow
- [File Discovery & Grouping](../discovery-and-grouping/overview.md) -- How source files are discovered and grouped into `FileGroup[]`
- [Shared Types (Discovery)](../discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` interfaces
- [Shared Types (UI)](../terminal-ui-and-progress/shared-types.md) -- `ExplorationFindings`, `GenerationContext`, `GenerationResult`
- [Terminal UI & Progress Reporting](../terminal-ui-and-progress/overview.md) -- Real-time dashboard during pipeline execution
- [Inter-Agent Communication](../inter-agent-communication/overview.md) -- Post-generation organization pass that restructures documentation output
- [Incremental Generation](../incremental-generation/overview.md) -- How diff-scoping narrows the file set before exploration begins
- [Diff Scoping](../incremental-generation/diff-scoping.md) -- How `scopeToChangedFiles()` filters discovered files to only changed sources
