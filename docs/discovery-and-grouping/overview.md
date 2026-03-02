# File discovery & grouping pipeline

## What it is

The file discovery and grouping pipeline is the foundational stage of Hem's
documentation generation. It answers two questions:

1. **What source files exist?** (Discovery)
2. **How should they be organized into documentation pages?** (Grouping)

Every downstream phase -- [exploration](../exploration-and-documentation/exploration-agent.md), [documentation generation](../exploration-and-documentation/documentation-agent.md), [cross-referencing](../inter-agent-communication/organization-agent.md),
and [index building](../terminal-ui-and-progress/output-management.md#table-of-contents-generation) -- depends on the [`FileInfo[]`](./shared-types.md#fileinfo) and [`FileGroup[]`](./shared-types.md#filegroup) arrays that
this pipeline produces.

## Why it exists

Hem generates documentation for entire codebases automatically. To do this well,
it must first understand what files are present and how they relate to each other.
Dumping every file into a single document would be unreadable; documenting each
file individually would produce fragmented output. The grouping step bridges this
gap by clustering related files into coherent documentation topics.

## How it works

The pipeline runs in two sequential phases controlled by `src/index.ts`:

1. **Discovery**: Scan the source directory with fast-glob, classify each file
   as text or binary, and produce a `FileInfo[]` array.
2. **Grouping**: Attempt LLM-based semantic grouping via `GroupingAgent`. If that
   fails for any reason, fall back to deterministic heuristic grouping via
   `groupFiles()`.

### Pipeline data flow

```mermaid
flowchart TD
    A["CLI invocation<br/>(src/index.ts)"] --> B["discoverFiles()<br/>(src/discovery.ts)"]
    B --> C["FileInfo[]"]
    C --> D{"Filter binary files"}
    D --> E["Text FileInfo[]"]
    E --> F["GroupingAgent.run()<br/>(src/agents/grouping-agent.ts)"]
    F -->|Success| G["FileGroup[]"]
    F -->|null / failure| H["groupFiles()<br/>(src/grouping.ts)"]
    H --> G
    G --> I["Exploration phase"]
    I --> J["Documentation generation"]
    J --> K["Post-processing agents"]
```

### Fallback strategy

The pipeline in `src/index.ts:419-425` implements a try-LLM-first, heuristic-fallback
strategy:

1. Create a `GroupingAgent` with the active OpenCode session client.
2. Call `groupingAgent.run(textFiles)`.
3. If the result is `null` (any failure -- network, auth, parse error, no valid
   groups), fall back to `groupFiles(textFiles)`.
4. The only exception is `AuthExpiredError`, which is re-thrown so the CLI can
   prompt the user to re-authenticate.

This design ensures that documentation generation never stalls due to LLM
unavailability.

## Key modules

| Module | Purpose | Source |
|--------|---------|--------|
| `discovery.ts` | File scanning, binary detection, project name detection | [File discovery](./file-discovery.md) |
| `grouping.ts` | Heuristic grouping by feature vertical or architectural layer | [Heuristic grouping](./heuristic-grouping.md) |
| `agents/grouping-agent.ts` | LLM-powered semantic grouping with hallucination guards | [LLM grouping agent](./llm-grouping-agent.md) |
| `types.ts` | Shared `FileInfo` and `FileGroup` interfaces | [Shared types](./shared-types.md) |

## Shared type definitions

The two core interfaces that flow through the entire pipeline are defined in
`src/types.ts`:

- **`FileInfo`** -- represents a single discovered source file with its path,
  size, extension, and binary classification.
- **`FileGroup`** -- represents a cluster of related files destined for a single
  documentation page, annotated with a type (`vertical` for feature slices,
  `horizontal` for architectural layers).

See [Shared types](./shared-types.md) for the full interface definitions and
field semantics.

## How group types are used downstream

The `FileGroup.type` field (`"vertical"` or `"horizontal"`) carries semantic
meaning into downstream phases:

- **Documentation agent** (`src/agents/documentation-agent.ts:310`): Uses the
   type to label each group in the documentation prompt as either "feature slice"
   or "architectural layer", which influences how the LLM structures the
   generated documentation page. See [Documentation Agent](../exploration-and-documentation/documentation-agent.md#buildprompt-data-flow) for details.
- **Progress UI** (`src/index.ts:428-429`): Counts feature (vertical) vs. layer
   (horizontal) groups for display in the [terminal dashboard](../terminal-ui-and-progress/progress-dashboard.md).
- **Pipeline summary**: The group type breakdown is logged during verbose output
  to help users understand how their codebase was partitioned.

## Integration reference

For detailed information on how this pipeline integrates with external libraries
and services, see:

- [fast-glob integration](./integration-reference.md#fast-glob)
- [OpenCode SDK integration](./integration-reference.md#opencode-sdk-session-api)
- [Node.js fs/promises integration](./integration-reference.md#nodejs-fspromises)

## Related documentation

- [File Discovery](./file-discovery.md) -- Scanning source files and binary detection
- [Heuristic Grouping](./heuristic-grouping.md) -- Deterministic fallback grouping
- [LLM Grouping Agent](./llm-grouping-agent.md) -- Semantic grouping with hallucination guards
- [Shared Types](./shared-types.md) -- `FileInfo` and `FileGroup` interface definitions
- [Integrations](./integration-reference.md) -- fast-glob, OpenCode SDK, and Node.js fs integration details
- [Exploration & Documentation Generation](../exploration-and-documentation/overview.md) --
   Consumes `FileGroup[]` to explore code and generate documentation pages
- [Terminal UI & Progress Reporting](../terminal-ui-and-progress/overview.md) --
   Displays grouping statistics and progress during the pipeline run
- [Inter-Agent Communication](../inter-agent-communication/overview.md) --
   Organizes and deduplicates the generated documentation files post-generation
- [Incremental Generation](../incremental-generation/overview.md) --
   How `scopeToChangedFiles()` narrows the `FileInfo[]` array to only changed
   files before grouping begins. See also [Diff Scoping](../incremental-generation/diff-scoping.md)
