# Data Pipeline & Architecture

This page describes the data flow through the exploration-to-documentation
pipeline, including diagrams for the key complexity signals identified during
code exploration.

## Exploration-to-documentation data flow

The exploration agent produces structured `ExplorationFindings` JSON, which
flows through several transformation steps before reaching the documentation
agent's prompt.

```mermaid
sequenceDiagram
    participant O as Orchestrator
    participant EA as ExplorationAgent
    participant LLM1 as OpenCode (hem-explore)
    participant DA as DocumentationAgent
    participant LLM2 as OpenCode (hem-doc)
    participant Disk as Destination Directory

    O->>EA: run(group, sourceRoot, allGroups)
    EA->>EA: buildPrompt(group, sourceRoot, allGroups)
    EA->>LLM1: promptAndWait(prompt, agent="hem-explore")
    Note over LLM1: LLM reads files via tools,<br/>explores imports, patterns
    LLM1-->>EA: JSON response (ExplorationFindings)
    EA->>EA: parseResponse(response, groupId)
    EA-->>O: ExplorationFindings

    O->>O: allFindings.push(findings)
    O->>O: resolve group gate (streaming)

    O->>DA: run(group, context)
    DA->>DA: buildPrompt(group, context)
    Note over DA: formatFindings(groupFindings)<br/>summarizeCrossGroupFindings(allFindings)
    DA->>LLM2: promptAndWait(prompt, agent="hem-doc")
    Note over LLM2: LLM reads source files,<br/>writes docs via edit tool
    LLM2->>Disk: Write .md files
    LLM2-->>DA: MessagePart[] (ignored)
    DA-->>O: void

    O->>Disk: Scan for written files
```

### Data transformations

1. **ExplorationAgent.buildPrompt()** (`exploration-agent.ts:148-427`):
   Constructs the exploration prompt from file paths, quality standards, and
   cross-group awareness summaries.

2. **ExplorationAgent.parseResponse()** (`exploration-agent.ts:439-537`):
   Extracts JSON from the LLM response using `extractJSON()`, then validates
   every field and type. Returns `ExplorationFindings` or `null`.

3. **DocumentationAgent.formatFindings()** (`documentation-agent.ts:113-175`):
   Converts the structured `ExplorationFindings` into human-readable Markdown
   text. Formats questions with categories, integrations with operational
   questions, complexity signals with diagram suggestions, and style guides.

4. **DocumentationAgent.summarizeCrossGroupFindings()**
   (`documentation-agent.ts:181-202`):
   Filters out the current group, then summarizes each other group's findings
   (summary, integration names, dependency IDs) into a compact text block.

5. **DocumentationAgent.buildPrompt()** (`documentation-agent.ts:217-422`):
   Assembles the final prompt from all pieces: system instructions, destination
   path, quality standards, exploration findings, cross-group context, existing
   docs, and working instructions.

## Streaming pipeline: overlapping exploration and documentation

The orchestrator implements a streaming pipeline where documentation generation
for each group starts as soon as its exploration finishes, rather than waiting
for all explorations to complete.

```mermaid
sequenceDiagram
    participant O as Orchestrator
    participant E1 as Explore Group A
    participant E2 as Explore Group B
    participant E3 as Explore Group C
    participant D1 as Doc Group A
    participant D2 as Doc Group B
    participant D3 as Doc Group C

    Note over O: Launch exploration + existingDocs scan in parallel

    par Explore all groups
        O->>E1: runExploration (Group A)
        O->>E2: runExploration (Group B)
        O->>E3: runExploration (Group C)
    end

    E1-->>O: findings A (gate resolved)
    O->>D1: launch doc agent (has findings A)

    E2-->>O: findings B (gate resolved)
    O->>D2: launch doc agent (has findings A + B)

    Note over D1: Already writing docs...

    E3-->>O: findings C (gate resolved)
    O->>D3: launch doc agent (has findings A + B + C)

    D1-->>O: complete
    D2-->>O: complete
    D3-->>O: complete
```

Key properties:

- **Per-group gates**: Each group has a promise (gate) that resolves when its
    exploration finishes. The doc agent awaits this gate before starting.
- **Accumulated findings**: Doc agents launched later have more cross-group
    findings available, since `allFindings` grows as explorations complete.
- **Failed exploration graceful handling**: If exploration fails for a group,
    the gate resolves with `undefined` and the doc agent proceeds without
    findings.
- **AuthExpiredError propagation**: If an auth failure occurs during
    exploration, all remaining gates are rejected, aborting doc agents.

## SessionTracker state machine

The SessionTracker manages session completion detection using a poll-based
approach. Sessions transition through the following states:

```mermaid
stateDiagram-v2
    [*] --> Untracked: session created
    Untracked --> Tracked: track(sessionId)
    
    state "Poll Loop" as PollLoop {
        Tracked --> CheckDeadline: pollOnce()
        CheckDeadline --> TimedOut: now >= deadline
        CheckDeadline --> CheckStatusMap: within deadline
        CheckStatusMap --> Completed: absent from status map
        CheckStatusMap --> StillBusy: present as busy/retry
        StillBusy --> CheckDeadline: next interval (1s)
    }
    
    Completed --> [*]: resolve("done")
    TimedOut --> [*]: resolve("timeout")
    
    Tracked --> AllRejected: auth expiry in poll
    AllRejected --> [*]: reject(AuthExpiredError) for ALL sessions
    
    Tracked --> ForceTimeout: stop() called
    ForceTimeout --> [*]: resolve("timeout")
    
    state "Poll Loop Lifecycle" as LoopLC {
        Idle --> Running: first track() call
        Running --> Idle: tracked.size === 0
        Running --> Idle: stopLoop()
        Idle --> Running: next track() call
    }
```

### Poll loop lifecycle details

| Event | Action | Effect |
|-------|--------|--------|
| First `track()` call | `startLoop()` | Sets 1-second interval |
| `pollOnce()` with empty tracked set | `stopLoop()` | Clears interval |
| `track()` while loop running | No-op | Interval already active |
| `stop()` called | `stopLoop()` + resolve all as timeout | Cleans up everything |
| Auth error in poll | Reject all + `stopLoop()` | Propagates auth failure |
| Transient error in poll | Skip cycle, log warning | Loop continues |

## Error handling across the pipeline

| Error type | Where detected | Effect |
|------------|---------------|--------|
| AuthExpiredError | Session creation, promptAsync, status poll | Propagates immediately; aborts entire pipeline |
| Transient status poll error | `pollOnce()` in SessionTracker | Skipped — logs warning, retries next cycle |
| Session creation failure | `ExplorationAgent.run()` / `DocumentationAgent.run()` | Throws; orchestrator marks group as failed |
| JSON parse failure | `ExplorationAgent.parseResponse()` | Throws; group exploration failed, doc proceeds without findings |
| Session timeout | SessionTracker deadline check | Resolves as "timeout"; partial results returned |
| Server crash | Connection errors in poll/prompt | Treated as transient until timeout |

## Cross-group dependencies

This group interacts with the following other groups:

| Dependency | Direction | Interface |
|-----------|-----------|-----------|
| CLI Entry & Pipeline Orchestration (`src/index.ts`, `src/orchestrator.ts`) | Consumed by | Orchestrator calls `runExploration()` and `generateDocumentation()` |
| [Authentication & Preferences](../authentication-and-preferences/) | Uses | `isAuthExpired()` and `AuthExpiredError` from `auth.ts` |
| [File Discovery & Grouping](../file-discovery-and-grouping.md) | Receives from | `FileGroup[]` produced by discovery/grouping |
| [Session Infrastructure](./session-infrastructure.md) and [Shared Types](../shared-types.md) | Shares | `session.ts` and `types.ts` are in both groups |
| Post-Processing Agents | Feeds into | Post-processing runs after doc generation completes |
| [Parallel Worker Coordination](../parallel-coordination/) | Interacts with | SSE events and broadcast MCP for org workers |

## Related pages

- [Overview](./overview.md)
- [Exploration Agent](./exploration-agent.md)
- [Documentation Agent](./documentation-agent.md)
- [Session Infrastructure](./session-infrastructure.md)
