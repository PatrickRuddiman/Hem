# Heuristic File Grouping

The heuristic grouping module (`src/grouping.ts`) provides a deterministic,
zero-network-cost algorithm for organizing discovered source files into
documentation groups. It serves as both the primary fallback when
[LLM-assisted grouping](./llm-grouping-agent.md) is unavailable and as a
reliable baseline for any codebase.

## Why heuristic grouping exists

LLM-assisted grouping produces semantically richer groups, but it requires a
working LLM session and incurs latency and cost. The heuristic path ensures
Hem always produces documentation, even when:

- No LLM provider credentials are configured.
- The OpenCode session fails to create.
- The LLM returns unparseable or invalid results.
- The user explicitly wants fast, offline operation.

## Three-pass grouping algorithm

The `groupFiles()` function at `src/grouping.ts:263` uses a three-pass
strategy. Each file is assigned to at most one group — the `assigned` Set at
`src/grouping.ts:273` enforces single assignment.

```mermaid
flowchart TD
    A["Input: FileInfo[] (text files only)"] --> B["Pass 1: Feature Verticals"]
    B --> C{"Single-file\nbuckets?"}
    C -->|Yes| D["Demote to unassigned"]
    C -->|No| E["Feature groups confirmed"]
    D --> F["Pass 2: Architectural Layers"]
    F --> G{"Single-file\nbuckets?"}
    G -->|Yes| H["Demote to ungrouped"]
    G -->|No| I["Layer groups confirmed"]
    H --> J["Pass 3: Catch-all 'Other' group"]
    J --> K["Output: FileGroup[]"]
    E --> K
    I --> K

    style A fill:#f0f0f0,stroke:#333
    style K fill:#f0f0f0,stroke:#333
```

### Step 0: Binary file exclusion

At `src/grouping.ts:265`, all binary files are filtered out. Only text files
participate in grouping.

### Pass 1: Feature vertical assignment

For each text file, `extractFeatureName()` at `src/grouping.ts:215-231` walks
the directory path from deepest to shallowest segment, returning the first
segment that is **not** a recognized layer directory name.

**Example**: For `user/controllers/auth.controller.ts`, the directory segments
are `["user", "controllers"]`. Walking from deepest: `controllers` is a known
layer directory, so it is skipped. `user` is not, so it becomes the feature
name.

Files with the same feature name (case-insensitive) are collected into a
feature bucket.

### Single-file feature pruning

At `src/grouping.ts:291-298`, any feature bucket with fewer than 2 files is
dismantled — its files return to the unassigned pool. The rationale: a
single-file "feature" is not a meaningful documentation group. These files
get a second chance at layer grouping in Pass 2.

### Pass 2: Architectural layer assignment

Unassigned files are checked for layer membership via two mechanisms:

1. **Suffix detection** (`detectLayer()` at `src/grouping.ts:181-191`):
   The file name without its final extension is checked against
   `LAYER_SUFFIXES`. For example, `user.controller.ts` → name without
   extension is `user.controller` → ends with `.controller` → layer is
   "Controllers".

2. **Directory detection** (`detectLayerByDirectory()` at
   `src/grouping.ts:199-207`): If suffix detection fails, the file's
   containing directories are checked from innermost to outermost against
   `LAYER_DIRECTORIES`. For example, `services/email.ts` → directory
   `services` → layer is "Services".

Suffix detection takes priority (checked first).

### Single-file layer pruning

At `src/grouping.ts:315-322`, layer buckets with fewer than 2 files are also
dismantled, following the same minimum-group-size logic.

### Pass 3: Catch-all "Other" group

At `src/grouping.ts:324-329`, any files still unassigned are collected into a
single "Other" group with `type: "vertical"` and `id: "other"`.

## Group size constraints

| Constraint | Value | Source |
|-----------|-------|--------|
| Minimum files per group | 2 | `src/grouping.ts:291-298`, `src/grouping.ts:315-322` |
| Maximum files per group | No hard limit | Heuristic has no upper bound; groups sized naturally by directory structure |

The LLM path enforces 2–6 files per group via prompt rules
(`src/agents/grouping-agent.ts:345`). The heuristic path has no upper bound —
large feature directories may produce groups with more than 6 files.

## Can a file appear in multiple groups?

**No.** The heuristic algorithm uses a single-assignment `Set` at
`src/grouping.ts:273`. Once a file is assigned to a feature or layer group,
it cannot appear in another group.

This differs from the [LLM grouping agent](./llm-grouping-agent.md), which
explicitly allows files in multiple groups when they are central to multiple
features (`src/agents/grouping-agent.ts:347`).

## Recognized layer suffixes

The `LAYER_SUFFIXES` array at `src/grouping.ts:21-58` maps file name suffixes
to architectural layer labels. Order matters — the first match wins.

| Suffix | Label |
|--------|-------|
| `.controller`, `.controllers` | Controllers |
| `.service`, `.services` | Services |
| `.repository`, `.repositories`, `.repo` | Repositories |
| `.model`, `.models`, `.entity` | Models |
| `.middleware` | Middleware |
| `.guard` | Guards |
| `.pipe` | Pipes |
| `.interceptor` | Interceptors |
| `.filter` | Filters |
| `.decorator` | Decorators |
| `.dto` | DTOs |
| `.schema` | Schemas |
| `.migration` | Migrations |
| `.seed` | Seeds |
| `.test`, `.spec` | Tests |
| `.util`, `.utils`, `.helper`, `.helpers` | Utilities |
| `.config` | Configuration |
| `.route`, `.routes`, `.router` | Routes |
| `.component` | Components |
| `.hook` | Hooks |
| `.context` | Contexts |
| `.provider` | Providers |
| `.resolver` | Resolvers |
| `.module` | Modules |

## Recognized layer directories

The `LAYER_DIRECTORIES` map at `src/grouping.ts:63-106` maps directory names
(case-insensitive) to the same architectural layer labels:

| Directory name(s) | Label |
|-------------------|-------|
| `controllers`, `controller` | Controllers |
| `services`, `service` | Services |
| `repositories`, `repository`, `repos` | Repositories |
| `models`, `model`, `entities`, `entity` | Models |
| `middleware`, `middlewares` | Middleware |
| `guards` | Guards |
| `pipes` | Pipes |
| `interceptors` | Interceptors |
| `filters` | Filters |
| `decorators` | Decorators |
| `dtos`, `dto` | DTOs |
| `schemas` | Schemas |
| `migrations` | Migrations |
| `seeds` | Seeds |
| `tests`, `test`, `__tests__`, `spec` | Tests |
| `utils`, `util`, `helpers`, `lib` | Utilities |
| `config`, `configs` | Configuration |
| `routes`, `router`, `routers` | Routes |
| `components` | Components |
| `hooks` | Hooks |
| `contexts` | Contexts |
| `providers` | Providers |
| `resolvers` | Resolvers |
| `modules` | Modules |

## How to add new layer suffixes or directories

Both `LAYER_SUFFIXES` and `LAYER_DIRECTORIES` are hardcoded constants in
`src/grouping.ts`. To add a new recognized layer:

1. **For a suffix**: Add an entry to the `LAYER_SUFFIXES` array at
   `src/grouping.ts:21-58`. Place it in the position that reflects its
   priority (first match wins).

2. **For a directory**: Add a key-value pair to the `LAYER_DIRECTORIES` map
   at `src/grouping.ts:63-106`. Keys are lowercase; values are display labels.

3. **Ensure consistency**: If the same concept should be recognized by both
   suffix and directory, add entries to both. The label strings must match
   exactly so files from both detection paths merge into the same group.

## Output format

`groupFiles()` returns `FileGroup[]` sorted with:

- Vertical (feature) groups first, then horizontal (layer) groups.
- Alphabetical within each type.
- The "Other" catch-all group always appears last within its type.

Each group includes an `id` (kebab-case + type suffix), a `label` (display
name), `type` (`"vertical"` or `"horizontal"`), sorted `files`, and a
computed `directory` (common parent of all files in the group).

## Helper functions

| Function | Location | Purpose |
|----------|----------|---------|
| `toKebabCase()` | `src/grouping.ts:116-124` | Convert strings to kebab-case for group IDs |
| `commonDirectory()` | `src/grouping.ts:132-150` | Find shared parent directory of a file set |
| `fileStem()` | `src/grouping.ts:156-160` | Extract first segment of file name (before any dots) |
| `extractFeatureName()` | `src/grouping.ts:215-231` | Determine feature name from directory path |

## Related pages

- [File Discovery & Grouping Overview](./file-discovery-and-grouping.md)
- [LLM-Assisted Grouping Agent](./llm-grouping-agent.md) — the alternative
  grouping strategy
- [Shared Types: FileInfo & FileGroup](./shared-types.md)
