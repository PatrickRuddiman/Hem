# File Discovery and Grouping Pipeline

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
   as text or binary, and produce a `FileInfo[]` array. Also detect the project
   name from manifest files.
2. **Grouping**: Attempt LLM-based semantic grouping via `GroupingAgent`. If that
   fails for any reason (except auth expiry), fall back to deterministic
   heuristic grouping via `groupFiles()`.

### Pipeline data flow

```mermaid
flowchart TD
    A["CLI invocation<br/>(src/index.ts)"] --> B["discoverFiles()<br/>(src/discovery.ts)"]
    B --> C["FileInfo[]"]
    C --> D{"Filter binary files"}
    D --> E["Text FileInfo[]"]
    E --> F{"File count > 200?"}
    F -->|No| G["GroupingAgent single-prompt<br/>(src/agents/grouping-agent.ts)"]
    F -->|Yes| H["GroupingAgent chunked mode<br/>parallel LLM sessions"]
    G -->|Success| I["FileGroup[]"]
    G -->|null / failure| J["groupFiles()<br/>(src/grouping.ts)"]
    H -->|Success| K["Merge chunk results"]
    H -->|null / failure| J
    K --> I
    J --> I
    I --> L["Exploration phase"]
    L --> M["Documentation generation"]
    M --> N["Post-processing agents"]
```

### Two-strategy grouping with fallback

The pipeline always attempts LLM grouping first, then falls back to heuristic
grouping. This is a deliberate architectural decision: LLM grouping produces
semantically richer results (it can recognize cross-cutting concerns and
non-obvious relationships), while heuristic grouping is fast, deterministic, and
always available.

```mermaid
flowchart TD
    A["Start grouping"] --> B{"Cache hit?"}
    B -->|Yes| C["Use cached LLM results"]
    B -->|No| D["Run LLM grouping"]
    D -->|AuthExpiredError| E["Re-throw to CLI<br/>(prompt re-auth)"]
    D -->|Valid FileGroup[]| F["Save to cache"]
    D -->|null (any other failure)| G["Fall back to heuristic grouping"]
    C --> H["mapToFileGroups()"]
    F --> H
    H -->|0 valid groups| G
    H -->|Valid groups| I["Return FileGroup[]"]
    G --> I
```

The only exception is `AuthExpiredError`, which is re-thrown so the CLI can
prompt the user to re-authenticate (see [Authentication Troubleshooting](../authentication/troubleshooting.md)). All other errors (network failures, rate
limits, JSON parse errors, hallucinated file paths) cause a graceful fallback.

### Key semantic difference between strategies

The two grouping strategies produce slightly different group semantics:

| Aspect | LLM Grouping | Heuristic Grouping |
|--------|-------------|-------------------|
| Multi-group membership | Files MAY appear in multiple groups | Each file in at most one group |
| Group naming | LLM-chosen semantic IDs | `{name}-feature` or `{name}-layer` suffixes |
| Cross-cutting concerns | Can recognize shared utilities used across features | Limited to layer-based detection |
| Determinism | Non-deterministic (depends on LLM response) | Fully deterministic |
| Cost | One or more LLM calls | Zero external calls |

This difference is deliberate: heuristic grouping prioritizes simplicity and
predictability, while LLM grouping prioritizes semantic accuracy. See
[Heuristic grouping](./heuristic-grouping.md#feature-vs-layer-ambiguity) and
[LLM grouping agent](./llm-grouping-agent.md#single-prompt-vs-chunked-mode) for
detailed explanations of each strategy.

## Key modules

| Module | Purpose | Source |
|--------|---------|--------|
| `discovery.ts` | File scanning, binary detection, project name detection | [File discovery](./file-discovery.md) |
| `grouping.ts` | Heuristic grouping by feature vertical or architectural layer | [Heuristic grouping](./heuristic-grouping.md) |
| `agents/grouping-agent.ts` | LLM-powered semantic grouping with caching, chunking, and hallucination guards | [LLM grouping agent](./llm-grouping-agent.md) |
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

## Grouping cache

The `GroupingAgent` caches LLM grouping results to disk at
`.hem/grouping-cache.json`. The cache key is a SHA-256 hash of all file paths
and their sizes (sorted). A cache hit skips the LLM call entirely, making
repeated runs fast.

**Cache invalidation**: The hash uses `path:size` pairs. This means:

- Adding or removing files invalidates the cache.
- File size changes (e.g., adding new code) invalidate the cache.
- Content-only changes that do not alter file size (e.g., renaming a variable
  without changing line count) do **not** invalidate the cache. This is a
  deliberate speed-over-precision trade-off: grouping is about file
  relationships, not line-level content.

To force a fresh LLM grouping, delete `.hem/grouping-cache.json` before running
Hem.

See [LLM Grouping Agent -- Caching](./llm-grouping-agent.md#grouping-cache) for
full details on cache mechanics.

## Integration reference

For detailed information on how this pipeline integrates with external libraries
and services, see:

- [fast-glob integration](./integration-reference.md#fast-glob)
- [p-limit integration](./integration-reference.md#p-limit)
- [OpenCode SDK integration](./integration-reference.md#opencode-sdk-session-api)
- [Node.js fs/promises integration](./integration-reference.md#nodejs-fspromises)
- [Node.js crypto integration](./integration-reference.md#nodejs-crypto)

## Related documentation

- [File Discovery](./file-discovery.md) -- Scanning source files, binary detection, and project name detection
- [Heuristic Grouping](./heuristic-grouping.md) -- Deterministic fallback grouping
- [LLM Grouping Agent](./llm-grouping-agent.md) -- Semantic grouping with caching, chunking, and hallucination guards
- [Shared Types](./shared-types.md) -- `FileInfo` and `FileGroup` interface definitions
- [Integrations](./integration-reference.md) -- fast-glob, p-limit, OpenCode SDK, and Node.js integration details
- [Exploration & Documentation Generation](../exploration-and-documentation/overview.md) --
   Consumes `FileGroup[]` to explore code and generate documentation pages
- [Terminal UI & Progress Reporting](../terminal-ui-and-progress/overview.md) --
   Displays grouping statistics and progress during the pipeline run
- [Inter-Agent Communication](../inter-agent-communication/overview.md) --
   Organizes and deduplicates the generated documentation files post-generation
- [Incremental Generation](../incremental-generation/overview.md) --
   How `scopeToChangedFiles()` narrows the `FileInfo[]` array to only changed
   files before grouping begins. See also [Diff Scoping](../incremental-generation/diff-scoping.md)
- [CLI Entry Point](../cli-and-pipeline/overview.md) -- Where the pipeline
   invokes `discoverFiles()` and `groupFiles()` in sequence
- [Authentication Overview](../authentication/overview.md) -- Auth flow that
   must complete before grouping LLM calls; `AuthExpiredError` handling during
   LLM grouping
