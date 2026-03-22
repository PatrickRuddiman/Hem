# Shared Helpers and Utilities

The `src/helpers/` directory contains pure, stateless utility functions shared
across the Hem codebase. These functions handle four concerns:

- **String transformations** -- kebab-case conversion, slug generation, and
    title derivation with acronym awareness
- **Path validation** -- filesystem path containment checks and safe output
    path resolution
- **LLM response parsing** -- extracting Markdown, JSON, file lists, and
    concepts from model output
- **Time formatting** -- human-readable elapsed time strings

All helpers are re-exported through a barrel file at `src/helpers/index.ts`,
enabling single-point imports:

```ts
import { toKebabCase, formatElapsed } from "./helpers/index.js";
```

## Why this group exists

These functions were originally duplicated across `output.ts`, `grouping.ts`,
and `session.ts`. They were consolidated into `src/helpers/` to eliminate
duplication and improve discoverability, as noted in the `strings.ts` module
header comment. The extraction follows a standard horizontal-layer pattern:
functions that are pure computations over strings and paths, with no side
effects and no dependency on external services.

## Module inventory

| Module | Purpose | Source |
|---|---|---|
| `strings.ts` | String-to-identifier conversions | `src/helpers/strings.ts` |
| `paths.ts` | Path containment and resolution | `src/helpers/paths.ts` |
| `parsing.ts` | LLM response text extraction | `src/helpers/parsing.ts` |
| `format.ts` | Elapsed time formatting | `src/helpers/format.ts` |
| `index.ts` | Barrel re-export | `src/helpers/index.ts` |

## Dependencies

The helpers group has minimal dependencies:

- **`node:path`** (standard library) -- used by `paths.ts` for `resolve`,
    `normalize`, and `relative`
- **`MessagePart`** type from `src/session.ts` -- used by `parsing.ts` for
    typing LLM response parts

No external npm packages, cloud services, or databases are used. Every function
is a pure computation over its inputs.

## Cross-group consumers

The helpers are consumed widely across the codebase:

| Consumer | Imports |
|---|---|
| `src/discovery.ts` | `isPathWithin` |
| `src/grouping.ts` | `toKebabCase` |
| `src/output.ts` | `resolveOutputPath`, `validateDestinationPath`, `dirToHeading`, `fileToTitle` |
| `src/progress.tsx` | `formatElapsed` |
| `src/agents/grouping-agent.ts` | `extractJSON`, `toKebabCase` |
| `src/agents/architecture-agent.ts` | `extractJSON` |
| `src/agents/index-agent.ts` | `extractJSON` |

## Detailed documentation

- [String Transformations](string-transformations.md) -- `toKebabCase`,
    `toSlug`, `dirToHeading`, `fileToTitle`, and the acronym map
- [Path Validation and Resolution](path-validation.md) -- `isPathWithin`,
    `resolveOutputPath`, `validateDestinationPath`, and platform considerations
- [LLM Response Parsing](llm-response-parsing.md) -- `extractMarkdown`,
    `extractJSON`, `parseRelatedFiles`, `extractConcepts`, and the parsing
    pipeline
- [Time Formatting](time-formatting.md) -- `formatElapsed` and its
    relationship to `formatElapsedCompact` in `session.ts`

## Architectural notes

### Unused exports

Several functions in this group are exported but have no import sites in the
current codebase:

- `extractMarkdown`, `parseRelatedFiles`, and `extractConcepts` (from
    `parsing.ts`) -- these were likely used in an earlier iteration of the
    agent system or are staged for future work. They are tested in
    `tests/unit/helpers/parsing.test.ts`, indicating they are intentionally
    maintained.
- `toSlug` (from `strings.ts`) -- exported and tested in
    `tests/unit/helpers/strings.test.ts` but not imported anywhere. It may
    have been used before `toKebabCase` was adopted as the standard
    identifier format, or it may be intended for future anchor-link
    generation.

These functions are not dead code in the traditional sense -- they are tested
and available through the barrel export. However, if cleanup is a goal, they
are candidates for removal or marking as `@internal`.

### The `MessagePart` type import

`parsing.ts` imports `MessagePart` from `src/session.ts` rather than from
`src/types.ts`. This creates a dependency from a utility module to a
higher-level session module. The `MessagePart` interface is defined in
`session.ts:56-69` because it is closely tied to the OpenCode SDK's response
format. Moving it to `types.ts` would be a cleaner layering but would require
updating all consumers of the type. This is a known trade-off -- the type is
stable and unlikely to cause circular dependency issues because `parsing.ts`
imports only the type (via `import type`), which is erased at runtime.

## Related Documentation

- [String Transformations](string-transformations.md) -- `toKebabCase`, `toSlug`,
  `dirToHeading`, `fileToTitle`, and the acronym map
- [Path Validation and Resolution](path-validation.md) -- `isPathWithin`,
  `resolveOutputPath`, `validateDestinationPath`, and platform considerations
- [LLM Response Parsing](llm-response-parsing.md) -- `extractMarkdown`,
  `extractJSON`, `parseRelatedFiles`, `extractConcepts`, and the parsing pipeline
- [Time Formatting](time-formatting.md) -- `formatElapsed` and its relationship
  to `formatElapsedCompact` in `session.ts`
- [File Discovery](../discovery-and-grouping/file-discovery.md) -- consumer of
  `isPathWithin` for path containment checks during file scanning
- [Heuristic Grouping](../discovery-and-grouping/heuristic-grouping.md) -- consumer
  of `toKebabCase` for generating group identifiers
- [Exploration & Documentation](../exploration-and-documentation/overview.md) --
  pipeline whose agents consume `extractJSON` for parsing LLM responses
- [Post-Processing](../post-processing/overview.md) -- architecture and index
  agents that consume `extractJSON` for chunk summarization
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) --
  consumer of `formatElapsed` for elapsed time display
- [Session Management](../exploration-and-documentation/session-management.md) --
  defines the `MessagePart` type imported by `parsing.ts`
