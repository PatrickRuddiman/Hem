# Shared Types: FileInfo & FileGroup

The `src/types.ts` module defines the core data contracts used throughout
Hem's discovery and grouping pipeline. These interfaces serve as the boundary
between pipeline stages: discovery produces `FileInfo[]`, grouping consumes
it and produces `FileGroup[]`, and all downstream stages (exploration,
documentation, post-processing) consume `FileGroup[]`.

## FileInfo

Defined at `src/types.ts:65-76`.

`FileInfo` represents a single discovered source file. It is produced by
`discoverFiles()` in `src/discovery.ts` and consumed by both the heuristic
grouper (`src/grouping.ts`) and the LLM grouping agent
(`src/agents/grouping-agent.ts`).

| Property | Type | Description |
|----------|------|-------------|
| `path` | `string` | Relative path from source root (e.g., `user/controller.ts`) |
| `absolutePath` | `string` | Absolute filesystem path |
| `extension` | `string` | File extension including dot (e.g., `.ts`) |
| `size` | `number` | File size in bytes |
| `isBinary` | `boolean` | Whether the file was detected as binary |

### How each property is used

- **`path`**: Primary identifier throughout the pipeline. Used as the key in
  the hallucination guard map (`src/agents/grouping-agent.ts:168`), the
  single-assignment tracker (`src/grouping.ts:273`), and for sorting groups
  deterministically.

- **`absolutePath`**: Used for file I/O — reading file contents in the grouping
  agent (`src/agents/grouping-agent.ts:220`) and stating file size in
  discovery (`src/discovery.ts:198`).

- **`extension`**: Used for binary detection during discovery
  (`src/discovery.ts:120`). Not used during grouping (the grouper uses the
  full filename for suffix matching).

- **`size`**: Included in the LLM grouping prompt
  (`src/agents/grouping-agent.ts:315`) to give the model a sense of file
  significance. Not used by heuristic grouping.

- **`isBinary`**: Binary files are filtered out at the start of both grouping
  paths (`src/grouping.ts:265`). They are included in the `FileInfo[]` array
  so the pipeline can report binary file counts in the progress dashboard.

## FileGroup

Defined at `src/types.ts:81-92`.

`FileGroup` represents a collection of related source files that will be
documented together. One `FileGroup` becomes one documentation page.

| Property | Type | Description |
|----------|------|-------------|
| `id` | `string` | Unique group identifier in kebab-case (e.g., `user-feature`, `controllers-layer`) |
| `label` | `string` | Human-readable group name (e.g., "User Feature", "Controllers") |
| `type` | `"vertical" \| "horizontal"` | Whether grouped by feature slice or architectural layer |
| `files` | `FileInfo[]` | The files in this group (typically 2–6 files) |
| `directory` | `string` | Common parent directory of all files in the group |

### Group types

- **`"vertical"`** (feature): Files that together implement a feature or
  domain concept. Example: all user-related files across controllers, services,
  and models. Heuristic grouping assigns this type to feature buckets and the
  catch-all "Other" group.

- **`"horizontal"`** (layer): Files that share an architectural role. Example:
  all controller files across different features. Heuristic grouping assigns
  this type to layer buckets.

### How `id` is constructed

- **Heuristic feature groups**: `toKebabCase(displayLabel) + "-feature"`
  (e.g., `user-auth-feature`)
- **Heuristic layer groups**: `toKebabCase(label) + "-layer"`
  (e.g., `controllers-layer`)
- **Catch-all group**: Always `"other"`
- **LLM groups**: `toKebabCase(result.id)` — the LLM provides its own
  kebab-case ID, which is normalized

### How `directory` is computed

The `commonDirectory()` function in `src/grouping.ts:132-150` finds the
deepest shared directory prefix across all files in the group. If files have
no common parent, `"."` (project root) is returned.

## Where these types flow

```
discoverFiles() ──FileInfo[]──> groupFiles()     ──FileGroup[]──> orchestrator
                                GroupingAgent     ──FileGroup[]──>   ↓
                                                                  exploration
                                                                    ↓
                                                                  documentation
                                                                    ↓
                                                                  post-processing
```

Both `FileInfo` and `FileGroup` are imported by virtually every module in
Hem's pipeline. They are the canonical data exchange format.

## Data model reference

These interfaces mirror the data model described in
`specs/001-hem-cli/data-model.md`. The types file includes additional
interfaces for other pipeline stages (`GenerationResult`,
`GenerationSession`, `GenerationContext`, `ProgressState`, `CLIOptions`,
and the exploration types) — see [Session Utilities](./exploration-and-documentation/session-infrastructure.md)
and [Type Reference](./authentication-and-preferences/type-reference.md)
for those.

## Related pages

- [File Discovery & Grouping Overview](./file-discovery-and-grouping.md)
- [File Discovery](./file-discovery.md) — produces `FileInfo[]`
- [Heuristic File Grouping](./file-grouping.md) — produces `FileGroup[]`
- [LLM-Assisted Grouping Agent](./llm-grouping-agent.md) — produces
  `FileGroup[]`
