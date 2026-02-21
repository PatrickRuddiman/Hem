# Type Reference

The `src/types.ts` module defines the shared type hierarchy consumed by the
authentication system, terminal UI, and the rest of the Hem pipeline. All
interfaces mirror the data model in the project's specification documents.

## Auth types

### AuthState

Defined at [`src/types.ts:9-18`](../../src/types.ts). Represents the
authentication state detected at startup.

| Field | Type | Description |
|---|---|---|
| `hasCredentials` | `boolean` | Whether any LLM provider credentials exist |
| `connectedProviders` | `ConnectedProvider[]` | Providers with active credentials |
| `activeModel` | `ModelSelection \| undefined` | Resolved model from preferences or `--model` flag |
| `isFirstRun` | `boolean` | True when no preferences file **and** no credentials detected |

### ConnectedProvider

Defined at [`src/types.ts:21-28`](../../src/types.ts). A provider with active
credentials.

| Field | Type | Description |
|---|---|---|
| `id` | `string` | Provider identifier (e.g., `"anthropic"`, `"opencode"`) |
| `name` | `string` | Display name (e.g., `"Anthropic"`, `"OpenCode Zen"`) |
| `authMethod` | `"oauth" \| "api-key" \| "env-var"` | How the provider was authenticated |

### ModelSelection

Defined at [`src/types.ts:31-36`](../../src/types.ts). The resolved model for
documentation generation.

| Field | Type | Description |
|---|---|---|
| `providerID` | `string` | Provider identifier (e.g., `"opencode"`, `"anthropic"`) |
| `modelID` | `string` | Model identifier (e.g., `"gpt-5-nano"`, `"claude-sonnet-4"`, or `"default"`) |

The special `modelID` value `"default"` defers to the provider's default model
and always passes validation.

### UserPreferences

Defined at [`src/types.ts:38-46`](../../src/types.ts). Persisted to
`~/.config/hem/preferences.json`.

| Field | Type | Description |
|---|---|---|
| `model` | `ModelSelection \| undefined` | Preferred model selection |
| `agreedToFreeModelTerms` | `boolean` | Whether user acknowledged data security warnings for free models |
| `lastUsedAt` | `string \| undefined` | ISO 8601 timestamp of last successful run |

**Schema migration**: There is currently no `schemaVersion` field or migration
logic in the `UserPreferences` type. If the schema changes in a future version:

- The `loadPreferences()` function's catch block will return `null` for any
  parse errors, effectively treating an incompatible file as "no preferences."
- The user will be re-prompted as if it were a near-first-run (though
  `isFirstRun` will only be `true` if credentials are also absent).
- This is a known gap. For forward compatibility, consumers should handle
  `undefined` for any new optional fields they add.

### FreeModelInfo

Defined at [`src/types.ts:49-60`](../../src/types.ts). A free model from the
OpenCode Zen catalog.

| Field | Type | Description |
|---|---|---|
| `id` | `string` | Model identifier in Zen (e.g., `"gpt-5-nano"`) |
| `name` | `string` | Display name (e.g., `"GPT-5 Nano"`) |
| `providerID` | `string` | Always `"opencode"` for Zen models |
| `dataRetention` | `"zero-retention" \| "may-train" \| "unknown"` | Data security classification |
| `retentionNote` | `string` | Human-readable data security note |

The `dataRetention` field controls:

1. **UI display**: The `FreeModelPicker` shows green/yellow/neutral annotations
   based on the classification.
2. **Consent tracking**: When a user selects a free model, `agreedToFreeModelTerms`
   is set to `true` in `UserPreferences`, indicating the user saw and accepted
   the data retention warnings.

## Relationship between auth types

```mermaid
flowchart TD
    AS[AuthState] --> CP[ConnectedProvider]
    AS --> MS[ModelSelection]
    UP[UserPreferences] --> MS
    FMI[FreeModelInfo] --> |selected model becomes| MS
    FMI --> |retention drives| UP_TERMS[agreedToFreeModelTerms]
    UP_TERMS --> UP
```

`AuthState` is computed at startup from SDK queries and the preferences file.
It references `ConnectedProvider[]` for detected credentials and optionally
includes a `ModelSelection` from preferences. `UserPreferences` persists the
chosen `ModelSelection` and consent state. `FreeModelInfo` is a transient type
used during onboarding that resolves into a `ModelSelection`.

## Progress types

### ProgressState

Defined at [`src/types.ts:156-199`](../../src/types.ts). Drives the terminal
dashboard display.

| Field | Type | Description |
|---|---|---|
| `phase` | enum (see below) | Current pipeline phase |
| `modelLabel` | `string` | Active model display string |
| `totalFiles` | `number` | Files discovered |
| `binaryFilesSkipped` | `number` | Binary files excluded |
| `totalGroups` | `number` | File groups created |
| `featureGroups` | `number` | Vertical (feature) groups |
| `layerGroups` | `number` | Horizontal (layer) groups |
| `totalPages` | `number` | Total pages to generate |
| `groupStatuses` | `GroupStatus[]` | Per-group generation progress |
| `explorationStatuses` | `GroupStatus[]` | Per-group exploration progress |
| `indexFiles` | `string[]` | Files generated in indexing phase |
| `completedSessions` | `number` | Finished generation sessions |
| `failedSessions` | `number` | Failed generation sessions |
| `startedAt` | `number` | Pipeline start timestamp (ms since epoch) |
| `completedAt` | `number \| undefined` | Pipeline completion timestamp |
| `warnings` | `string[]` | Summary warnings |

**Phase values**: `"discovery"` | `"grouping"` | `"exploration"` |
`"generation"` | `"organization"` | `"crossref"` | `"architecture"` |
`"indexing"` | `"complete"` | `"error"`

### GroupStatus

Defined at [`src/types.ts:202-209`](../../src/types.ts). Per-group status for
both exploration and generation dashboards.

| Field | Type | Description |
|---|---|---|
| `groupId` | `string` | References `FileGroup.id` |
| `label` | `string` | Human-readable group label |
| `status` | `"queued" \| "generating" \| "completed" \| "failed"` | Current status |

## Exploration types

### ExplorationFindings

Defined at [`src/types.ts:326-341`](../../src/types.ts). Output of the
exploration agent for a single file group.

| Field | Type | Description |
|---|---|---|
| `groupId` | `string` | The `FileGroup.id` this exploration covers |
| `questions` | `CodeQuestion[]` | Questions the code raises |
| `integrations` | `IntegrationDiscovery[]` | External services and dependencies found |
| `complexitySignals` | `ComplexitySignal[]` | Indicators warranting diagrams |
| `crossGroupDependencies` | `string[]` | IDs of related file groups |
| `styleGuides` | `StyleGuideReference[]` | Style/design system artifacts |
| `summary` | `string` | One-paragraph group summary |

### How ExplorationFindings relates to the documentation pipeline

`ExplorationFindings` is consumed through `GenerationContext` at
[`src/types.ts:135-151`](../../src/types.ts):

- `GenerationContext.explorationFindings` contains findings for **all** groups,
  enabling cross-group awareness.
- `GenerationContext.groupFindings` contains findings for the **specific** group
  being documented.
- The documentation agent uses these findings to answer the discovered
  questions rather than merely describing what the code does.

## Related pages

- [Overview](./overview.md)
- [Authentication Deep Dive](./authentication.md)
- [Terminal UI & Dashboard](./terminal-ui.md)
- [Shared Types: FileInfo & FileGroup](../shared-types.md) -- Pipeline-wide
  type definitions for discovery and grouping
- [Session Utilities](../exploration-and-documentation/session-infrastructure.md) -- Session infrastructure and
  shared utilities
