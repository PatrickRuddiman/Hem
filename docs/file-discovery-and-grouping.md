# File Discovery & Grouping

The file discovery and grouping pipeline forms the first two stages of Hem's
documentation generation process. It answers two fundamental questions: *which
files should be documented?* and *how should those files be organized into
coherent documentation groups?*

## Why this pipeline exists

Hem generates documentation for entire codebases automatically. Before any
documentation can be written, the system must:

1. **Discover** every relevant source file in the target directory.
2. **Classify** each file as text or binary (only text files produce docs).
3. **Group** related files into coherent topics — each group becomes one
   documentation page.

Without grouping, Hem would either document every file in isolation (losing
architectural context) or dump everything into one page (overwhelming the
reader). The grouping stage bridges the gap by producing 2–6 file clusters
that represent real features or architectural layers.

## Pipeline overview

```mermaid
flowchart TD
    A["CLI invokes pipeline"] --> B["discoverFiles()"]
    B -->|"FileInfo[]"| C{"LLM available?"}
    C -->|Yes| D["GroupingAgent.run()"]
    C -->|No| E["groupFiles() — heuristic"]
    D -->|"FileGroup[] or null"| F{"Result valid?"}
    F -->|Yes| G["FileGroup[]"]
    F -->|null / failure| E
    E -->|"FileGroup[]"| G
    G --> H["Exploration + Documentation phases"]
```

The pipeline always attempts LLM-assisted grouping first via
`GroupingAgent.run()`. If the LLM call fails for any reason — session creation
error, JSON parse failure, auth expiry, or hallucinated file paths — the system
falls back to the deterministic heuristic in `groupFiles()`. Both paths produce
the same `FileGroup[]` type, making downstream stages agnostic to which strategy
was used.

**Orchestration logic** (in `src/index.ts:411-418`):

1. Create a `GroupingAgent` and call `run()`.
2. If `run()` returns `null`, log a verbose message and call `groupFiles()`.
3. Continue the pipeline with whichever result succeeded.

## Modules in this group

| Module | Source | Purpose |
|--------|--------|---------|
| Discovery | [`src/discovery.ts`](../src/discovery.ts) | Scans filesystem, classifies files as text or binary |
| Heuristic Grouping | [`src/grouping.ts`](../src/grouping.ts) | Deterministic grouping by directory structure and naming conventions |
| LLM Grouping Agent | [`src/agents/grouping-agent.ts`](../src/agents/grouping-agent.ts) | AI-assisted semantic grouping using OpenCode sessions |
| Shared Types | [`src/types.ts`](../src/types.ts) | `FileInfo` and `FileGroup` interface definitions |

## Detailed documentation

- [File Discovery](./file-discovery.md) — glob patterns, binary detection,
  destination exclusion
- [Heuristic File Grouping](./file-grouping.md) — three-pass algorithm,
  layer/feature detection, recognized suffixes
- [LLM-Assisted Grouping Agent](./llm-grouping-agent.md) — prompt construction,
  import analysis, hallucination guards, fallback behavior
- [Shared Types: FileInfo & FileGroup](./shared-types.md) — data contracts
  between pipeline stages

## Integration documentation

- [fast-glob Integration](./integrations/fast-glob.md) — pattern syntax,
  symlinks, performance, ignore patterns
- [OpenCode Session API](./integrations/opencode-session-api.md) — session
  lifecycle, monitoring, rate limits, timeouts

## Troubleshooting

- [LLM Grouping Failures](./tsgs/llm-grouping-failures.md) — session errors,
  hallucinated paths, JSON parse failures
- [File Discovery Issues](./tsgs/file-discovery-issues.md) — invalid globs,
  symlinks, destination overlap

## Cross-group references

- [Session Utilities](./exploration-and-documentation/session-infrastructure.md) — `promptAndWait`,
  `SessionClient`, `SessionTracker` used by the grouping agent
- [Authentication & User Preferences](./authentication-and-preferences/overview.md) —
  `AuthExpiredError` handling during LLM grouping
