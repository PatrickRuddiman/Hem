# Heuristic File Grouping

## What it does

The heuristic grouping module (`src/grouping.ts`) assigns [discovered source
files](./file-discovery.md) to documentation groups using a deterministic, three-pass algorithm. It
produces [`FileGroup[]`](./shared-types.md#filegroup) arrays without requiring any LLM calls.

## Why it exists

LLM-based grouping (via [`GroupingAgent`](./llm-grouping-agent.md)) produces semantically richer results
but may be unavailable due to network issues, authentication failures, rate
limits, or cost constraints. During [incremental runs](../incremental-generation/overview.md), the file set passed to grouping may already be narrowed by [diff-scoping](../incremental-generation/diff-scoping.md). The heuristic grouping module serves as:

1. A **reliable fallback** that always succeeds.
2. A **zero-cost alternative** for users who prefer deterministic behavior.
3. A **baseline** that produces reasonable results for well-structured codebases.

## How it works

### Three-pass assignment strategy

The `groupFiles()` function at `src/grouping.ts:248` implements a multi-pass
grouping strategy:

```mermaid
flowchart TD
    A["Input: FileInfo[]<br/>(binary files filtered out)"] --> B["Pass 1: Feature Verticals"]
    B --> C{"Single-file<br/>features?"}
    C -->|Yes| D["Demote back<br/>to unassigned"]
    C -->|No| E["Keep feature group"]
    D --> F["Pass 2: Architectural Layers"]
    B -->|Unassigned files| F
    F --> G{"Single-file<br/>layers?"}
    G -->|Yes| H["Demote back<br/>to ungrouped"]
    G -->|No| I["Keep layer group"]
    H --> J["Pass 3: Catch-all"]
    F -->|Unassigned files| J
    J --> K["'Other' group"]
    E --> L["Final FileGroup[]"]
    I --> L
    K --> L
```

#### Pass 1: Feature vertical grouping

Each file's directory path is analyzed by `extractFeatureName()` at
`src/grouping.ts:200-216`. The function walks directory segments from deepest
to shallowest, looking for the first segment that is **not** a known
architectural layer directory (like `controllers`, `services`, `models`).

For example:
- `user/controllers/auth.controller.ts` -> feature = `user`
- `order/services/payment.service.ts` -> feature = `order`
- `controllers/health.controller.ts` -> feature = `undefined` (only layer dirs)
- `index.ts` -> feature = `undefined` (root level, no directory)

Files with the same feature name (case-insensitive) are grouped together.

#### How deeply nested directories are handled

The `extractFeatureName()` function handles deeply nested directory structures
by walking segments from innermost to outermost. It returns the **deepest**
non-layer segment, which in most codebases corresponds to the most specific
feature name.

For a path like `src/features/auth/services/middleware.ts`:

1. Check `middleware` -> not in `LAYER_DIRECTORIES` -> this would be skipped
   because only the `dirname()` segments are checked (the filename is excluded).
2. Check `services` -> in `LAYER_DIRECTORIES` -> skip.
3. Check `auth` -> **not** in `LAYER_DIRECTORIES` -> return `auth`.

The `features` segment is never reached because the walk stops at the first
non-layer match. This is the correct behavior for feature-oriented directory
structures.

For a path like `src/modules/payment/api/v2/handlers/create.ts`:

1. Check `handlers` -> not in `LAYER_DIRECTORIES` -> return `handlers`.

This may not be the ideal result (you might prefer `payment`). The algorithm
prioritizes the deepest non-layer segment, which works well for conventional
structures but can produce unexpected results for deeply nested trees where
intermediate directories like `api`, `v2`, or `handlers` are not in the
`LAYER_DIRECTORIES` map.

**How to address this**: The `LAYER_DIRECTORIES` map at `src/grouping.ts:64-107`
can be extended to include additional common non-feature directory names. Adding
entries like `["api", "API"]`, `["handlers", "Handlers"]`, etc. would cause
the walk to skip those segments and find the actual feature name deeper in the
path.

#### Single-file feature demotion

After Pass 1, feature buckets containing only one file are dissolved
(`src/grouping.ts:276-283`). These files are released back to the unassigned
pool for Pass 2.

**Why enforce a minimum of 2 files per group?** A documentation page for a
single file provides no grouping benefit -- the reader could just read the source
file directly. The minimum-2 constraint ensures every group captures meaningful
relationships between at least two files. When a codebase has many singletons
(files that don't share a directory-based feature), they flow through to the
layer grouping pass and eventually to the "Other" catch-all group, ensuring
no file is lost.

#### Pass 2: Architectural layer grouping

Unassigned files are checked for layer membership via two detection methods:

1. **Filename suffix detection** (`detectLayer()` at `src/grouping.ts:166-176`):
   Checks the file name (without extension) against known suffixes like
   `.controller`, `.service`, `.repository`, `.model`, `.test`, etc.

2. **Directory name detection** (`detectLayerByDirectory()` at
   `src/grouping.ts:184-192`): Checks the file's containing directory names
   against known layer directories like `controllers/`, `services/`, `models/`,
   `tests/`, etc.

Suffix detection takes priority -- if a suffix match is found, directory
detection is skipped for that file.

Single-file layer buckets are also dissolved (`src/grouping.ts:300-307`), just
like single-file features.

#### Pass 3: Catch-all

Any remaining files that could not be assigned to either a feature or a layer
group are collected into a single "Other" group (`src/grouping.ts:310-314`).

### Feature vs. layer ambiguity

When a file could belong to both a feature vertical and an architectural layer
(e.g., a file at `user/services/auth.service.ts`), **feature grouping always
wins**. This is because Pass 1 runs first, and once a file is assigned to a
feature bucket, it is not considered in Pass 2.

This design decision reflects the principle that feature-based documentation
is generally more useful to readers than layer-based documentation. A reader
looking for "user authentication" documentation benefits more from seeing all
user-related files together (controllers, services, models) than from seeing
all services across different features grouped together.

The only scenario where a file in a feature directory ends up in a layer group
is when the feature has only one file (singleton demotion). In that case, the
file's layer classification provides a more meaningful grouping context.

### Single-assignment model

Heuristic grouping uses a **single-assignment model**: each file appears in at
most one group. This is in contrast to the [LLM grouping agent](./llm-grouping-agent.md),
which allows files to appear in multiple groups when they are central to multiple
features.

The single-assignment constraint exists because:

1. **Determinism**: The three-pass algorithm produces exactly one assignment per
   file. Allowing multi-assignment would require additional heuristics to decide
   which groups a file should appear in, adding complexity.
2. **Simplicity**: For a deterministic fallback, simplicity is a virtue. The
   algorithm is easy to understand and debug.
3. **No duplication**: Generated documentation pages will not overlap in their
   source file coverage, avoiding redundant content.

The LLM grouping agent allows multi-assignment because it can understand
semantic relationships -- a utility file used by three different features
genuinely belongs in all three documentation contexts. The heuristic algorithm
lacks this understanding, so single-assignment avoids making incorrect
multi-assignment decisions.

## Known layer suffixes and directories

The module recognizes these architectural layers:

| Layer Label | File Suffixes | Directory Names |
|------------|---------------|-----------------|
| Controllers | `.controller`, `.controllers` | `controllers/`, `controller/` |
| Services | `.service`, `.services` | `services/`, `service/` |
| Repositories | `.repository`, `.repositories`, `.repo` | `repositories/`, `repository/`, `repos/` |
| Models | `.model`, `.models`, `.entity` | `models/`, `model/`, `entities/`, `entity/` |
| Middleware | `.middleware` | `middleware/`, `middlewares/` |
| Tests | `.test`, `.spec` | `tests/`, `test/`, `__tests__/`, `spec/` |
| Utilities | `.util`, `.utils`, `.helper`, `.helpers` | `utils/`, `util/`, `helpers/`, `lib/` |
| Configuration | `.config` | `config/`, `configs/` |
| Routes | `.route`, `.routes`, `.router` | `routes/`, `router/`, `routers/` |
| Components | `.component` | `components/` |
| Hooks | `.hook` | `hooks/` |
| DTOs | `.dto` | `dtos/`, `dto/` |
| Schemas | `.schema` | `schemas/` |
| Migrations | `.migration` | `migrations/` |
| Guards | `.guard` | `guards/` |
| Pipes | `.pipe` | `pipes/` |
| Interceptors | `.interceptor` | `interceptors/` |
| Filters | `.filter` | `filters/` |
| Decorators | `.decorator` | `decorators/` |
| Seeds | `.seed` | `seeds/` |
| Contexts | `.context` | `contexts/` |
| Providers | `.provider` | `providers/` |
| Resolvers | `.resolver` | `resolvers/` |
| Modules | `.module` | `modules/` |

The full list is defined in `LAYER_SUFFIXES` at `src/grouping.ts:22-59` and
`LAYER_DIRECTORIES` at `src/grouping.ts:64-107`.

## Group output format

Each group produced by `groupFiles()` has:

| Field | Value | Example |
|-------|-------|---------|
| `id` | kebab-case + suffix | `user-feature`, `controllers-layer`, `other` |
| `label` | Display name | `User`, `Controllers`, `Other` |
| `type` | `"vertical"` for features, `"horizontal"` for layers | `"vertical"` |
| `files` | Sorted `FileInfo[]` | Sorted by relative path |
| `directory` | Common parent directory | `user/` or `.` |

Groups are sorted in the output: vertical groups first (alphabetically), then
horizontal groups (alphabetically), with the "Other" group always last within
its type. The group type breakdown is displayed in the [progress dashboard](../terminal-ui-and-progress/progress-dashboard.md) during the `grouping` phase.

## Exported utilities

The module also exports helper functions used by the [LLM grouping agent](./llm-grouping-agent.md):

- **`commonDirectory(files)`** (`src/grouping.ts:117`): Computes the common
  parent directory for a set of `FileInfo` objects. Returns `"."` for files
  spanning the root. Used by `GroupingAgent.mapToFileGroups()` to set the
  `directory` field on LLM-generated groups.

## Related documentation

- [Pipeline overview](./overview.md) -- How heuristic grouping fits into the discovery pipeline
- [File discovery](./file-discovery.md) -- Produces the `FileInfo[]` that this module consumes
- [LLM grouping agent](./llm-grouping-agent.md) -- LLM-based alternative that falls back to this module on failure
- [Shared types](./shared-types.md) -- `FileInfo` and `FileGroup` interfaces used throughout
- [Exploration & Documentation](../exploration-and-documentation/overview.md) -- Downstream pipeline that documents each `FileGroup`
- [Documentation Agent](../exploration-and-documentation/documentation-agent.md) -- Uses `FileGroup.type` to frame generated documentation
- [Incremental Generation](../incremental-generation/overview.md) -- How diff-scoping narrows the file set before grouping runs
- [Diff Scoping](../incremental-generation/diff-scoping.md) -- Filters `FileInfo[]` to changed files before they enter this module
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- Displays group counts and type breakdown during the pipeline run
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- Debugging the post-processing organization pass that restructures grouped output
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- Where heuristic grouping executes as the fallback in step 10c of the pipeline
- [Cross-Reference Linking](../cross-references/overview.md) -- Post-processing phase that adds inter-document links to docs produced from these groups
