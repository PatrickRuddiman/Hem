# Shared Type Definitions

The types module (`src/types.ts`) defines the shared data model that underpins
the entire Hem pipeline. Every module in the codebase imports from this file —
it serves as the central type contract for authentication state, file discovery,
grouping, generation, progress tracking, exploration findings, and agent
permissions. The [Provider Contract](../agent-base-and-lifecycle/provider-contract.md) and [Per-Agent Permission Matrix](../providers/permission-matrix.md) both reference types defined here.

## Why it exists

Hem is a multi-phase pipeline (see [Pipeline Overview](../exploration-and-documentation/overview.md)) where data flows from discovery through grouping,
exploration, generation, and post-processing. Each phase produces output that
the next phase consumes. Without a shared type definition:

- Each module would define its own incompatible representations of the same
  concepts.
- Refactoring a data shape would require hunting through every file.
- The dashboard would not know how to render pipeline state.

The types module prevents this by providing a single source of truth.

## Type categories

The types are organized into these logical sections:

| Section | Types | Used by |
|---|---|---|
| Auth | `AuthState`, `ConnectedProvider`, `ModelSelection`, `UserPreferences`, `FreeModelInfo` | `auth.ts`, `progress.tsx`, `index.ts` |
| Discovery | `FileInfo` | [`discovery.ts`](../discovery-and-grouping/file-discovery.md), [`grouping.ts`](../discovery-and-grouping/heuristic-grouping.md) |
| Grouping | `FileGroup` | [`grouping.ts`](../discovery-and-grouping/heuristic-grouping.md), `orchestrator.ts`, [`session.ts`](../exploration-and-documentation/session-management.md) |
| Generation | `GenerationResult`, `GenerationSession`, `GenerationContext` | `orchestrator.ts`, [`session.ts`](../exploration-and-documentation/session-management.md), agents |
| Progress/UI | `ProgressState`, `GroupStatus` | [`progress.tsx`](./progress-dashboard.md), `orchestrator.ts` |
| CLI | `CLIOptions` | `index.ts` |
| Exploration | `CodeQuestion`, `IntegrationDiscovery`, `ComplexitySignal`, `StyleGuideReference`, `ExplorationFindings` | [Exploration agent](../exploration-and-documentation/exploration-agent.md), [documentation agent](../exploration-and-documentation/documentation-agent.md), [`session.ts`](../exploration-and-documentation/session-management.md) |
| Permissions | `AgentPermissionConfig` | `orchestrator.ts` |

`FileInfo` represents a single discovered source file (path, size, binary flag).
`FileGroup` clusters related files into a unit documented as one page (ID, label, vertical/horizontal type, file list).
For detailed field-by-field documentation of `FileInfo` and `FileGroup`, see [Shared Types (Discovery)](../discovery-and-grouping/shared-types.md).

## Key type relationships

### GroupStatus, GenerationSession, and GenerationResult

These three types track different aspects of group processing at different
stages:

```mermaid
flowchart LR
    subgraph Lifecycle["Group processing lifecycle"]
        direction TB
        GS["GroupStatus<br/>(UI display state)"]
        GSESS["GenerationSession<br/>(runtime tracking)"]
        GR["GenerationResult<br/>(final outcome)"]
    end

    ORCH["orchestrator.ts"] -->|creates & updates| GS
    ORCH -->|creates & monitors| GSESS
    ORCH -->|produces| GR

    GS -->|"rendered by"| DASH["progress.tsx<br/>dashboard"]
    GSESS -->|"tracked during"| RUN["active pipeline run"]
    GR -->|"collected after"| DONE["pipeline completion"]
```

| Type | When used | Purpose | Statuses |
|---|---|---|---|
| `GroupStatus` | During pipeline execution | Drives dashboard rendering | `queued`, `generating`, `completed`, `failed` |
| `GenerationSession` | During active generation | Tracks OpenCode session details (ID, timing, retries) | `pending`, `active`, `completed`, `failed`, `retrying` |
| `GenerationResult` | After generation completes | Records final outcome per group | `generated`, `failed` |

**`GroupStatus`** (`src/types.ts:208-215`) is the lightweight UI-facing type.
It carries only a `groupId`, `label`, and `status` — the minimum needed for
the dashboard to render a [`GroupRow`](./progress-dashboard.md#grouprow). The orchestrator creates `GroupStatus`
entries for all groups at the start of each phase (exploration and generation)
and updates their `status` field as sessions progress.

**`GenerationSession`** (`src/types.ts:118-133`) is the operational tracking
type. It extends the concept with the OpenCode `sessionId` (see [session lifecycle](../exploration-and-documentation/session-management.md#sessiontracker)), start/completion
timestamps, retry count (max 1), and error messages. The orchestrator uses this
to manage session lifecycle, detect completion, and decide whether to retry.

**`GenerationResult`** (`src/types.ts:105-112`) is the final outcome record. It
strips away runtime details and records only the group ID and whether generation
succeeded or failed. This is what the pipeline returns to the CLI entry point.

### ExplorationFindings and its consumers

The `ExplorationFindings` interface (`src/types.ts:337-352`) is the output of
the exploration phase and a key input to the generation phase:

```mermaid
flowchart LR
    EA["ExplorationAgent<br/>(per group)"] -->|produces| EF["ExplorationFindings"]
    EF -->|stored in| GC["GenerationContext<br/>.explorationFindings[]"]
    EF -->|stored in| GC2["GenerationContext<br/>.groupFindings"]
    GC -->|consumed by| DA["DocumentationAgent"]
    GC2 -->|consumed by| DA
    EF -->|consumed by| AA["ArchitectureAgent"]
```

Each `ExplorationFindings` object contains (produced by the [exploration agent](../exploration-and-documentation/exploration-agent.md) and consumed by the [documentation agent](../exploration-and-documentation/documentation-agent.md)):

| Field | Type | Purpose |
|---|---|---|
| `groupId` | `string` | Links findings to their source `FileGroup` |
| `questions` | `CodeQuestion[]` | Questions the code raises that docs should answer |
| `integrations` | `IntegrationDiscovery[]` | External services and libraries found |
| `complexitySignals` | `ComplexitySignal[]` | Indicators that diagrams are warranted |
| `crossGroupDependencies` | `string[]` | IDs of related file groups |
| `styleGuides` | `StyleGuideReference[]` | Style/lint/brand artifacts found |
| `summary` | `string` | One-paragraph summary of the group |

The [`GenerationContext`](../exploration-and-documentation/documentation-agent.md) (`src/types.ts:136-157`) passes these findings into
each documentation session:

- `explorationFindings`: Array of **all** groups' findings (for cross-reference
  awareness).
- `groupFindings`: The specific group's findings (for focused documentation).

This two-level access lets the documentation agent write about its own group
in detail while being aware of related groups for cross-linking.

### Exploration type hierarchy

The exploration types form a hierarchy of discovered information:

**`CodeQuestion`** (`src/types.ts:253-266`): A question the code raises.
Categories:
- `operational` — How to run, configure, or monitor something
- `conceptual` — Why something works the way it does
- `architectural` — How components relate to each other

**`IntegrationDiscovery`** (`src/types.ts:271-289`): An external dependency.
Types:
- `cloud-service`, `database`, `messaging`, `auth`, `monitoring`, `storage`,
  `other`

**`ComplexitySignal`** (`src/types.ts:295-309`): An indicator that a section of
code warrants a diagram. Types:
- `multi-service`, `database-schema`, `data-flow`, `infrastructure`,
  `state-machine`

Diagram type suggestions:
- `flowchart`, `sequence`, `er`, `c4`, `state`

**`StyleGuideReference`** (`src/types.ts:315-330`): A style or design artifact.
Types:
- `coding-style`, `brand`, `design-system`, `linter`, `formatter`, `other`

## ProgressState reference

The [`ProgressState`](./progress-dashboard.md#pipeline-phase-state-machine) interface (`src/types.ts:162-205`) is the central state
object for the terminal dashboard. Every field maps to a visual element:

| Field | Type | Dashboard element |
|---|---|---|
| `phase` | Phase enum | Which phases show as done/active/pending |
| `modelLabel` | `string` | Header display |
| `totalFiles` | `number` | Discovery phase description |
| `binaryFilesSkipped` | `number` | Discovery phase description (parenthetical) |
| `totalGroups` | `number` | Grouping phase description |
| `featureGroups` | `number` | Grouping phase description |
| `layerGroups` | `number` | Grouping phase description |
| `totalPages` | `number` | Generation phase description, Summary |
| `groupStatuses` | `GroupStatus[]` | GenerationDashboard rows |
| `explorationStatuses` | `GroupStatus[]` | ExplorationDashboard rows |
| `indexFiles` | `string[]` | Indexing phase description |
| `completedSessions` | `number` | Generation phase counter |
| `failedSessions` | `number` | Summary failure count |
| `startedAt` | `number` | Summary elapsed time |
| `completedAt` | `number \| undefined` | Summary elapsed time |
| `warnings` | `string[]` | Summary warning list |

The `phase` field accepts these values:
`"discovery"` | `"grouping"` | `"exploration"` | `"generation"` |
`"organization"` | `"crossref"` | `"architecture"` | `"indexing"` |
`"complete"` | `"error"`

See [Progress Dashboard](./progress-dashboard.md) for how these fields drive
conditional rendering.

## Auth types

### AuthState

Represents the authentication state detected at startup (see [Authentication Overview](../authentication/overview.md) for the full detection flow and [Model Resolution](../authentication/model-resolution.md) for how `activeModel` is determined):

| Field | Type | Meaning |
|---|---|---|
| `hasCredentials` | `boolean` | Whether any LLM provider credentials exist |
| `connectedProviders` | `ConnectedProvider[]` | Providers with active credentials |
| `activeModel` | `ModelSelection \| undefined` | Resolved model from flag, preferences, or default |
| `isFirstRun` | `boolean` | No preferences file and no credentials detected |

### FreeModelInfo

Represents a free model from the OpenCode catalog:

| Field | Type | Meaning |
|---|---|---|
| `id` | `string` | Model identifier (e.g., `gpt-5-nano`) |
| `name` | `string` | Display name (e.g., "GPT-5 Nano") |
| `providerID` | `string` | Always `"opencode"` for Zen models |
| `dataRetention` | `"zero-retention" \| "may-train" \| "unknown"` | Data security classification |
| `retentionNote` | `string` | Human-readable security note |

The `dataRetention` field is consumed by the `retentionAnnotation()` helper in
`src/progress.tsx:362-378` to render color-coded labels in the
[FreeModelPicker](./progress-dashboard.md#freemodelpicker) component.

## CLIOptions

Parsed command-line arguments from Commander.js:

| Field | Type | Default | Description |
|---|---|---|---|
| `source` | `string` | `"./src"` | Source directory path |
| `destination` | `string` | `"./docs"` | Destination directory path |
| `files` | `string` | `"**/*"` | Glob pattern for file matching |
| `concurrency` | `number` | `5` | Max parallel sessions |
| `model` | `string \| undefined` | — | Model override |
| `apiKey` | `string \| undefined` | — | API key (requires `model`) |
| `name` | `string \| undefined` | — | Project name override |
| `command` | `"generate" \| "auth"` | `"generate"` | Subcommand |
| `authAction` | `string \| undefined` | — | Auth subcommand action |
| `authTarget` | `string \| undefined` | — | Provider ID for `auth logout` |
| `verbose` | `boolean` | `false` | Enable verbose logging |

## Agent permissions

The `AgentPermissionConfig` interface (`src/types.ts:362-371`) defines the
security boundary for each agent class:

| Field | Type | Description |
|---|---|---|
| `agentName` | `string` | OpenCode agent name (e.g., `"hem-explore"`) |
| `edit` | `"allow" \| "deny"` | Whether the agent can edit files |
| `bash` | Object or `"allow" \| "deny"` | Bash command allowlist |
| `webfetch` | `"allow" \| "deny"` | Whether the agent can fetch URLs |

The orchestrator uses these configurations to set up the OpenCode server's
permission model (see [Pipeline Overview](../exploration-and-documentation/overview.md#opencode-server-integration) and [Per-Agent Permission Matrix](../providers/permission-matrix.md)), ensuring [exploration agents](../exploration-and-documentation/exploration-agent.md) can read but not write, while
[documentation agents](../exploration-and-documentation/documentation-agent.md) can write only within the destination directory.

## Removed types

Several types were removed in the v2 architecture:

| Removed type | Reason |
|---|---|
| `DocumentationPlan` | Pipeline passes `FileGroup[]` directly — no plan layer |
| `PlannedTopic` | Same as above |
| `HierarchyNode` | Same as above |
| `PageSection` | Dedup handled by post-processing agents |
| `CrossReference` | Cross-refs handled by post-processing agents |
| `MergeDecision` | Merge handled inline by doc agent |
| `TSGPage` | TSGs written directly by doc agent |

## Related documentation

- [Overview](./overview.md) -- Layer architecture and module summary
- [Progress Dashboard](./progress-dashboard.md) -- Components that consume
  `ProgressState` and `GroupStatus`
- [Output Management](./output-management.md) -- Functions that consume
  `FileGroup` and path-related types
- [Exploration Agent](../exploration-and-documentation/exploration-agent.md) --
  Agent that produces `ExplorationFindings`
- [Documentation Agent](../exploration-and-documentation/documentation-agent.md) --
  Agent that consumes `ExplorationFindings` and `GenerationContext`
- [Session Management](../exploration-and-documentation/session-management.md) --
  Module that uses `MessagePart`, `GenerationSession`, and `SessionClient` types
- [File Discovery](../discovery-and-grouping/file-discovery.md) -- Module that
  produces `FileInfo` arrays
- [Discovery Shared Types](../discovery-and-grouping/shared-types.md) -- `FileInfo`
  and `FileGroup` type definitions (subset of `src/types.ts` focused on discovery)
- [Provider Contract](../agent-base-and-lifecycle/provider-contract.md) --
  The `Provider` interface that consumes `ProviderConfig` and `AgentPermissionConfig`
- [Model Resolution](../authentication/model-resolution.md) -- How `ModelSelection`
  is resolved from CLI flags, config, and preferences
- [Organization Agent](../inter-agent-communication/organization-agent.md) --
  Agent that consumes documentation files and uses `AgentPermissionConfig`
- [Arbiter Agent](../inter-agent-communication/arbiter-agent.md) --
  Coordinator that issues DECISION directives parsed from broadcast messages
- [Integration Reference](./integration-reference.md) -- External library
  details for Ink, React, fast-glob, and Node.js fs used alongside these types
- [Incremental Generation](../incremental-generation/overview.md) -- How
  diff-scoping uses `FileInfo` and `FileGroup` to filter changed files
- [Changelog Management](../incremental-generation/changelog-management.md) --
  How `detectChangedDocs()` uses destination directory state tracked by these types
