# Shared Types: FileInfo and FileGroup

## What it does

The `FileInfo` and `FileGroup` interfaces defined in `src/types.ts` are the
core data structures that flow through Hem's file discovery and grouping
pipeline. Every module in the pipeline -- from discovery through grouping into
documentation generation -- operates on these types.

## Why it exists

Separating type definitions into a shared module (`src/types.ts`) ensures that:

- All modules agree on the shape of the data they exchange.
- Changes to the data model are made in one place and propagate everywhere.
- The interfaces serve as documentation of the data contracts between modules.

These interfaces mirror the data model defined in the project specification
at `specs/001-hem-cli/data-model.md`.

## FileInfo

Represents a single discovered source file.

```typescript
interface FileInfo {
    path: string;         // Relative path from source root (e.g., "user/controller.ts")
    absolutePath: string; // Absolute filesystem path
    extension: string;    // File extension including dot (e.g., ".ts")
    size: number;         // File size in bytes
    isBinary: boolean;    // Whether the file was detected as binary
}
```

### Field Semantics

| Field | Source | Notes |
|-------|--------|-------|
| `path` | `path.relative(sourcePath, absolutePath)` | Always uses forward slashes. Used as the primary identifier for file matching. |
| `absolutePath` | `path.resolve()` on fast-glob results | Used for reading file contents. Does not resolve symlinks. |
| `extension` | `path.extname()` | Includes the leading dot. Empty string for extensionless files. |
| `size` | `fs.stat().size` | In bytes. Used for display and prompt size estimation. |
| `isBinary` | Binary detection heuristic | `true` for known binary extensions or files with null bytes in first 512 bytes. |

### How FileInfo Flows Through the Pipeline

1. **Created by**: [`discoverFiles()`](./file-discovery.md) in `src/discovery.ts`
2. **Filtered by**: [`groupFiles()`](./heuristic-grouping.md) and [`GroupingAgent.run()`](./llm-grouping-agent.md) (binary files excluded)
3. **Scoped by**: [`scopeToChangedFiles()`](../incremental-generation/diff-scoping.md) during [incremental runs](../incremental-generation/overview.md) (changed files only)
4. **Read by**: `GroupingAgent.readFiles()` (uses `absolutePath` for fs.readFile)
5. **Referenced by**: [`FileGroup.files`](#filegroup) array
6. **Passed to**: [Documentation agent](../exploration-and-documentation/documentation-agent.md) prompts (uses `path` for display)

## FileGroup

Represents a cluster of related source files that will be documented together
as a single documentation page.

```typescript
interface FileGroup {
    id: string;                        // Unique group identifier (e.g., "user-feature")
    label: string;                     // Human-readable name (e.g., "User Feature")
    type: "vertical" | "horizontal";   // Feature slice or architectural layer
    files: FileInfo[];                 // The files in this group (2-5 typically)
    directory: string;                 // Common parent directory
}
```

### Field Semantics

| Field | Source | Notes |
|-------|--------|-------|
| `id` | kebab-case identifier | Used as the group reference in `GenerationResult.groupId` and `GroupStatus.groupId`. Format: `{name}-feature` or `{name}-layer` for heuristic groups; LLM groups use their own IDs. |
| `label` | Human-readable display name | Shown in the terminal dashboard and used as the group heading in documentation prompts. |
| `type` | `"vertical"` or `"horizontal"` | `"vertical"` = feature slice (files grouped by domain feature). `"horizontal"` = architectural layer (files grouped by technical role). Downstream agents use this to adjust documentation framing. |
| `files` | Sorted `FileInfo[]` | Always sorted by `path` for deterministic ordering. Typically 2-5 files; the LLM prompt requests 2-6. |
| `directory` | Common parent directory | Computed by `commonDirectory()` from `src/grouping.ts`. Returns `"."` for files spanning the root. |

### How FileGroup Flows Through the Pipeline

1. **Created by**: [`groupFiles()`](./heuristic-grouping.md) in `src/grouping.ts` or [`GroupingAgent.mapToFileGroups()`](./llm-grouping-agent.md#step-6-map-to-filegroups-hallucination-guard) in `src/agents/grouping-agent.ts`
2. **Consumed by**: Pipeline orchestration in `src/index.ts` ([progress tracking](../terminal-ui-and-progress/progress-dashboard.md), session scheduling)
3. **Passed to**: [Exploration agent](../exploration-and-documentation/exploration-agent.md) (for code analysis) and [documentation agent](../exploration-and-documentation/documentation-agent.md) (for page generation)
4. **Reorganized by**: [Organization agent](../inter-agent-communication/organization-agent.md) during post-processing (deduplication, restructuring)
5. **Referenced by**: `GenerationResult.groupId`, [`GroupStatus.groupId`](../terminal-ui-and-progress/shared-types.md#groupstatus-generationsession-and-generationresult), `ExplorationFindings.groupId`

### Vertical vs. Horizontal Types

| Type | Meaning | Example | Documentation Style |
|------|---------|---------|-------------------|
| `"vertical"` | Feature slice grouping | User auth files, order processing files | Focuses on the feature's purpose, API, and workflow |
| `"horizontal"` | Architectural layer grouping | All controllers, all services | Focuses on the layer's conventions and patterns |

The `type` field affects how the [documentation agent](../exploration-and-documentation/documentation-agent.md) frames the generated
content. Vertical groups get documentation that explains "what this feature
does and why", while horizontal groups get documentation that explains "what
this layer does and how it's used across features" (see
`src/agents/documentation-agent.ts:310`).

## Other Related Types

The `src/types.ts` file also defines types consumed by the discovery and
grouping pipeline but owned by other modules:

- **`CLIOptions`**: Contains the `source`, `destination`, `files` (glob pattern),
  and `name` fields that drive discovery behavior.
- **`ProgressState`**: Contains `totalFiles`, `binaryFilesSkipped`,
  `totalGroups`, `featureGroups`, and `layerGroups` fields populated from
  discovery and grouping results. See [Terminal UI Shared Types](../terminal-ui-and-progress/shared-types.md#progressstate-reference) for full details.
- **`GenerationContext`**: Contains `allGroups` field that carries group
  summaries to the [documentation agent](../exploration-and-documentation/documentation-agent.md#cross-group-context).

### Grouping agent internal types

The following types are defined in `src/agents/grouping-agent.ts` rather than
`src/types.ts`, because they are internal to the grouping pipeline:

- **`GroupingResult`**: The raw LLM output schema (`id`, `label`, `type`,
  `files: string[]`, `rationale`). This is the shape validated by
  `parseResponse()` before file paths are resolved against the known file set.
  Exported at `src/agents/grouping-agent.ts:32-38`.
- **`GroupingCache`**: The on-disk cache schema (`version: 1`, `filesHash`,
  `results: GroupingResult[]`). Written to `grouping-cache.json` in the
  `.hem/` directory. See [LLM Grouping Agent -- Grouping result cache](./llm-grouping-agent.md#grouping-result-cache)
  for cache mechanics.

The `GroupingResult` type differs from `FileGroup` in two ways:
1. `files` is `string[]` (raw paths from LLM) rather than `FileInfo[]`
   (resolved objects).
2. It includes `rationale` (LLM's reasoning), which is not carried into
   `FileGroup` since it is not needed by downstream agents.

## Related documentation

- [Pipeline overview](./overview.md) -- How these types flow through the pipeline
- [File discovery](./file-discovery.md) -- Module that creates `FileInfo` objects
- [Heuristic grouping](./heuristic-grouping.md) -- Module that creates `FileGroup` objects
- [LLM grouping agent](./llm-grouping-agent.md) -- Alternative module that creates `FileGroup` objects
- [Terminal UI Shared Types](../terminal-ui-and-progress/shared-types.md) -- `ProgressState`, `GroupStatus`, `ExplorationFindings`, and other types from `src/types.ts`
- [Exploration Agent](../exploration-and-documentation/exploration-agent.md) -- Produces `ExplorationFindings` that reference these types
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- Post-processing agent that reorganizes `FileGroup` output
- [Incremental Generation](../incremental-generation/overview.md) -- How diff-scoping filters `FileInfo[]` before grouping
- [Diff Scoping](../incremental-generation/diff-scoping.md) -- `scopeToChangedFiles()` filters `FileInfo[]` to changed files
- [Output Management](../terminal-ui-and-progress/output-management.md) -- Destination directory management for documentation produced from `FileGroup` data
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- How `FileInfo[]` and `FileGroup[]` flow through the numbered pipeline steps
- [Cross-Reference Linking](../cross-references/overview.md) -- Post-processing phase that operates on documentation produced from `FileGroup` data
