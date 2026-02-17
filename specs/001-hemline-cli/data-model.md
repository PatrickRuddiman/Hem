# Data Model: hemline CLI

**Branch**: `001-hemline-cli` | **Date**: 2026-02-16
**Prerequisites**: [plan.md](./plan.md), [research.md](./research.md)

## Entities

### AuthState

Represents the current authentication state detected at startup.

| Field | Type | Description |
|-------|------|-------------|
| `hasCredentials` | `boolean` | Whether any LLM provider credentials exist |
| `connectedProviders` | `ConnectedProvider[]` | List of providers with active credentials |
| `activeModel` | `ModelSelection \| undefined` | Currently resolved model (from --model flag, preferences, or default) |
| `isFirstRun` | `boolean` | True if no preferences file exists and no credentials detected |

---

### ConnectedProvider

A provider with active credentials.

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Provider identifier (e.g., `anthropic`, `opencode`, `github-copilot`) |
| `name` | `string` | Display name (e.g., "Anthropic", "OpenCode Zen") |
| `authMethod` | `"oauth" \| "api-key" \| "env-var"` | How the provider was authenticated |

---

### ModelSelection

The resolved model to use for documentation generation.

| Field | Type | Description |
|-------|------|-------------|
| `providerID` | `string` | Provider identifier (e.g., `opencode`, `anthropic`) |
| `modelID` | `string` | Model identifier (e.g., `gpt-5-nano`, `claude-sonnet-4`) |

---

### UserPreferences

Persisted user preferences stored in `~/.config/hemline/preferences.json`.

| Field | Type | Description |
|-------|------|-------------|
| `model` | `ModelSelection \| undefined` | Preferred model selection |
| `agreedToFreeModelTerms` | `boolean` | Whether user acknowledged data security warnings for free models |
| `lastUsedAt` | `string \| undefined` | ISO 8601 timestamp of last successful run |

**Storage**: `~/.config/hemline/preferences.json`. Created on first successful auth. Directory created automatically if missing.

---

### FreeModelInfo

A free model fetched from the OpenCode Zen catalog.

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Model identifier in Zen (e.g., `gpt-5-nano`) |
| `name` | `string` | Display name (e.g., "GPT-5 Nano") |
| `providerID` | `string` | Always `"opencode"` for Zen models |
| `dataRetention` | `"zero-retention" \| "may-train" \| "unknown"` | Data security classification |
| `retentionNote` | `string` | Human-readable data security note |

**Note**: Free models are NOT hardcoded. They are fetched at runtime from `https://opencode.ai/zen/v1/models` and filtered by price = 0. Data retention classification is derived from the model's privacy metadata when available, with a fallback to `"unknown"` (displayed with a warning).

---

### FileInfo

Represents a single discovered source file.

| Field | Type | Description |
|-------|------|-------------|
| `path` | `string` | Relative path from source root (e.g., `user/controller.ts`) |
| `absolutePath` | `string` | Absolute filesystem path |
| `extension` | `string` | File extension including dot (e.g., `.ts`) |
| `size` | `number` | File size in bytes |
| `isBinary` | `boolean` | Whether the file was detected as binary |

**Validation**:
- `path` must be non-empty and relative (no leading `/`)
- `extension` extracted from `path`, empty string if no extension
- `isBinary` files are excluded from grouping and generation

---

### FileGroup

A collection of related source files to be documented together.

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Unique group identifier (e.g., `user-feature`, `controllers-layer`) |
| `label` | `string` | Human-readable group name (e.g., "User Feature", "Controllers") |
| `type` | `"vertical" \| "horizontal"` | Whether grouped by feature slice or architectural layer |
| `files` | `FileInfo[]` | The files in this group (2-5 files typically) |
| `directory` | `string` | Common parent directory of the grouped files |

**Validation**:
- `files` must contain at least 1 file
- `id` is derived from `label` (kebab-cased)
- A file may appear in multiple groups (for cohesive cross-referenced docs; dedup handles overlap)

---

### DocumentationPlan

The hierarchical plan mapping file groups to documentation topics.

| Field | Type | Description |
|-------|------|-------------|
| `title` | `string` | Project documentation title |
| `groups` | `PlannedTopic[]` | Ordered list of documentation topics to generate |
| `hierarchy` | `HierarchyNode` | Tree structure for TOC generation |
| `totalFiles` | `number` | Total number of source files covered |

---

### PlannedTopic

A single topic within the documentation plan.

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Unique topic identifier |
| `title` | `string` | Documentation page title |
| `group` | `FileGroup` | The file group this topic documents |
| `outputPath` | `string` | Relative path for the output file within destination |
| `level` | `"overview" \| "module" \| "component"` | Hierarchy level |
| `dependsOn` | `string[]` | IDs of topics that should be generated first (for context) |

---

### HierarchyNode

Tree node for the documentation hierarchy.

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Node identifier (matches `PlannedTopic.id` for leaf nodes) |
| `label` | `string` | Display label |
| `children` | `HierarchyNode[]` | Child nodes |
| `outputPath` | `string \| null` | Output path if this node has a corresponding doc page |

---

### DocumentationPage

A generated documentation page.

| Field | Type | Description |
|-------|------|-------------|
| `topicId` | `string` | References `PlannedTopic.id` |
| `title` | `string` | Page title |
| `content` | `string` | Full Markdown content |
| `outputPath` | `string` | Relative output path within destination |
| `sections` | `PageSection[]` | Parsed sections for dedup analysis |
| `relatedFiles` | `string[]` | Source file paths this page documents |
| `crossReferences` | `CrossReference[]` | Links to other doc pages |
| `status` | `"pending" \| "generated" \| "deduped" \| "failed"` | Current status |
| `error` | `string \| undefined` | Error message if generation failed |

---

### PageSection

A section within a documentation page, used for dedup analysis.

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Section identifier (heading slug) |
| `heading` | `string` | Section heading text |
| `content` | `string` | Section body content |
| `concepts` | `string[]` | Key concepts/entities mentioned in this section |
| `vectorId` | `string \| undefined` | ID in the Vectra index (set after embedding) |

---

### CrossReference

A link between documentation pages.

| Field | Type | Description |
|-------|------|-------------|
| `fromPageId` | `string` | Source page topic ID |
| `toPageId` | `string` | Target page topic ID |
| `concept` | `string` | The shared concept being cross-referenced |
| `anchor` | `string` | Target section anchor (e.g., `#user-model`) |

---

### GenerationSession

Tracks the state of a single OpenCode documentation session.

| Field | Type | Description |
|-------|------|-------------|
| `sessionId` | `string` | OpenCode session ID |
| `topicId` | `string` | The `PlannedTopic.id` being documented |
| `status` | `"pending" \| "active" \| "completed" \| "failed" \| "retrying"` | Session status |
| `startedAt` | `number \| undefined` | Unix timestamp when session started |
| `completedAt` | `number \| undefined` | Unix timestamp when session completed |
| `retryCount` | `number` | Number of retry attempts (max 1) |
| `error` | `string \| undefined` | Error message if failed |

---

### GenerationContext

Shared context passed to each generation session.

| Field | Type | Description |
|-------|------|-------------|
| `projectName` | `string` | Name of the project being documented |
| `allGroups` | `{ id: string; label: string; files: string[] }[]` | Summary of all groups (for cross-reference awareness) |
| `completedPages` | `{ id: string; title: string; path: string }[]` | Already-generated pages (grows during parallel generation) |
| `template` | `string` | Documentation page template to follow |

---

### ProgressState

Terminal progress display state, used as React state in the Ink dashboard component.

| Field | Type | Description |
|-------|------|-------------|
| `phase` | `"discovery" \| "grouping" \| "planning" \| "generation" \| "dedup" \| "indexing" \| "complete" \| "error"` | Current pipeline phase |
| `modelLabel` | `string` | Display label for the active model (e.g., `anthropic/claude-sonnet-4`) |
| `totalFiles` | `number` | Total files discovered |
| `binaryFilesSkipped` | `number` | Number of binary files skipped |
| `totalGroups` | `number` | Total file groups |
| `featureGroups` | `number` | Number of feature (vertical) groups |
| `layerGroups` | `number` | Number of layer (horizontal) groups |
| `totalPages` | `number` | Total planned documentation pages |
| `groupStatuses` | `GroupStatus[]` | Per-group status for the generation dashboard |
| `dedupResult` | `{ duplicatesFound: number } \| undefined` | Dedup phase result |
| `indexFiles` | `string[]` | Files generated in the indexing phase |
| `completedSessions` | `number` | Finished sessions |
| `failedSessions` | `number` | Failed sessions |
| `startedAt` | `number` | Pipeline start timestamp |
| `completedAt` | `number \| undefined` | Pipeline completion timestamp |
| `warnings` | `string[]` | Warnings to display in the summary |

---

### GroupStatus

Per-group status for the Ink generation dashboard.

| Field | Type | Description |
|-------|------|-------------|
| `topicId` | `string` | References `PlannedTopic.id` |
| `outputPath` | `string` | Relative output file path (e.g., `features/user.md`) |
| `label` | `string` | Human-readable description of files in this group |
| `status` | `"queued" \| "generating" \| "completed" \| "failed"` | Current status |

---

### CLIOptions

Parsed command-line arguments.

| Field | Type | Description | Default |
|-------|------|-------------|---------|
| `source` | `string` | Source directory path | `"./src"` |
| `destination` | `string` | Destination directory path | `"./docs"` |
| `files` | `string` | Glob pattern for file matching | `"**/*"` |
| `concurrency` | `number` | Max parallel sessions | `5` |
| `model` | `string \| undefined` | Model override (e.g., `"opencode/gpt-5-nano"`) | `undefined` |
| `apiKey` | `string \| undefined` | API key for the provider in `model`. Requires `model` to be set. | `undefined` |
| `command` | `"generate" \| "auth"` | Which subcommand was invoked | `"generate"` |
| `authAction` | `"login" \| "list" \| "logout" \| undefined` | Auth subcommand action | `undefined` |
| `authTarget` | `string \| undefined` | Provider ID for `auth logout <id>` | `undefined` |

## State Transitions

### GenerationSession Lifecycle

```
pending → active → completed
                 → failed → retrying → completed
                                     → failed (terminal)
```

### DocumentationPage Lifecycle

```
pending → generated → deduped
                    → failed
```

### Pipeline Phase Sequence

```
discovery → grouping → planning → generation → dedup → indexing → complete
                                                                 → error (any phase)
```

## Relationships

```
CLIOptions
  ├─→ Auth Check → AuthState
  │                 ├── ConnectedProvider[]
  │                 ├── ModelSelection
  │                 └── UserPreferences (loaded from ~/.config/hemline/preferences.json)
  │                       └── FreeModelInfo[] (fetched from Zen catalog if needed)
  └─→ Discovery → FileInfo[]
                    └─→ Grouping → FileGroup[]
                                    └─→ Planning → DocumentationPlan
                                                    ├── PlannedTopic[]
                                                    └── HierarchyNode (tree)
                                                          └─→ Generation → GenerationSession[]
                                                                           └─→ DocumentationPage[]
                                                                                 ├── PageSection[]
                                                                                 └── CrossReference[]
```
