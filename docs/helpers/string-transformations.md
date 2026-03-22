# String Transformations

The `src/helpers/strings.ts` module provides four functions for converting
between string formats used across the Hem pipeline: identifiers for file
names, section headings for the table of contents, URL slugs, and display
titles with acronym awareness.

This module was consolidated from duplicate implementations that previously
lived in `output.ts`, `grouping.ts`, and `session.ts`.

## Functions

### `toKebabCase(input)`

Converts an arbitrary string to kebab-case. This is the primary identifier
format used for documentation file names and group IDs throughout Hem.

**Source**: `src/helpers/strings.ts:16`

**How it works** -- five regex transformations applied in sequence:

1. Insert hyphens between camelCase boundaries (`userAuth` -> `user-Auth`)
2. Replace spaces and underscores with hyphens
3. Strip all non-alphanumeric, non-hyphen characters
4. Lowercase the entire string
5. Collapse consecutive hyphens and trim leading/trailing hyphens

**Examples**:

| Input | Output |
|---|---|
| `"User Feature"` | `"user-feature"` |
| `"userAuth"` | `"user-auth"` |
| `"user_auth"` | `"user-auth"` |
| `"Database (Primary)"` | `"database-primary"` |
| `"Redis 6 Cluster"` | `"redis-6-cluster"` |
| `""` | `""` |

**Consumers**: `src/grouping.ts:14`, `src/agents/grouping-agent.ts:23`. Also used indirectly by the [documentation agent](../exploration-and-documentation/documentation-agent.md) for file naming conventions.

### `toSlug(heading)`

Converts a heading string to a URL-friendly slug. Differs from `toKebabCase`
in that it operates on already-readable text (headings) rather than
identifiers, so it does not split camelCase or replace underscores.

**Source**: `src/helpers/strings.ts:32`

**How it works**:

1. Lowercase the input
2. Strip non-alphanumeric characters (keeping spaces and hyphens)
3. Replace spaces with hyphens
4. Collapse consecutive hyphens and trim edges

**Examples**:

| Input | Output |
|---|---|
| `"Related Files"` | `"related-files"` |
| `"Hello (World)!"` | `"hello-world"` |

**Current usage**: `toSlug` is exported and tested but has no import sites in
the codebase. It may have been used before `toKebabCase` was standardized as
the identifier format, or it may be intended for future use in generating
in-page anchor links from section headings.

### `dirToHeading(dir)`

Converts a kebab-case directory name to a Title Case section heading for use
in the table of contents.

**Source**: `src/helpers/strings.ts:51`

**How it works**: Splits on hyphens, capitalizes the first letter of each
word, and joins with spaces.

**Examples**:

| Input | Output |
|---|---|
| `"user-auth"` | `"User Auth"` |
| `"api"` | `"Api"` |
| `"user-auth-module"` | `"User Auth Module"` |

**Limitation**: `dirToHeading` does not use the acronym map. This means
`"api"` becomes `"Api"` rather than `"API"`. This is a deliberate simplicity
choice -- directory names in the docs output are typically descriptive
multi-word names where naive capitalization is acceptable.

**Consumer**: `src/output.ts:27`. The output module uses this alongside `fileToTitle` to build the [table of contents](../terminal-ui-and-progress/output-management.md#table-of-contents-generation).

### `fileToTitle(filePath)`

Derives a human-readable display title from a file path. Strips the directory
prefix and `.md` extension, then converts the kebab-case filename to Title
Case with acronym awareness.

**Source**: `src/helpers/strings.ts:87`

**How it works**:

1. Extract the last path segment (filename)
2. Remove the `.md` extension
3. Split on hyphens
4. For each word, check the acronym map; if found, use the canonical form;
    otherwise, capitalize the first letter

**Examples**:

| Input | Output |
|---|---|
| `"user-authentication.md"` | `"User Authentication"` |
| `"llm-grouping-agent.md"` | `"LLM Grouping Agent"` |
| `"features/user-authentication.md"` | `"User Authentication"` |
| `"sse-relay-lifecycle.md"` | `"SSE Relay Lifecycle"` |
| `"llm-api-sdk.md"` | `"LLM API SDK"` |

**Consumer**: `src/output.ts:27`

## The acronym map

The `ACRONYM_MAP` constant at `src/helpers/strings.ts:65-74` maps lowercase
words to their canonical casing. It is used exclusively by `fileToTitle`.

| Key | Canonical form |
|---|---|
| `llm` | `LLM` |
| `cli` | `CLI` |
| `sdk` | `SDK` |
| `sse` | `SSE` |
| `mcp` | `MCP` |
| `api` | `API` |
| `ui` | `UI` |
| `opencode` | `OpenCode` |

### Why is the acronym map hardcoded?

The map is a compile-time constant rather than a user-configurable dictionary.
This is consistent with Hem's design philosophy of minimizing configuration
surface area. The acronyms are domain-specific to the Hem project itself
(OpenCode, MCP, SSE) and to common software engineering abbreviations (API,
CLI, SDK). Adding user-extensible acronym support was not part of the design
requirements. If a project needs additional acronyms, the map can be extended
in source.

## Choosing the right function

The four functions have overlapping but distinct purposes. Use this decision
guide:

```mermaid
flowchart TD
    A[Input string] --> B{What format<br/>do you need?}
    B -->|File name / group ID| C[toKebabCase]
    B -->|URL anchor from heading| D[toSlug]
    B -->|Section heading from dir name| E[dirToHeading]
    B -->|Display title from file path| F[fileToTitle]

    C -->|"Database Connectivity"| C1["database-connectivity"]
    C -->|"userAuth"| C2["user-auth"]

    D -->|"Related Files"| D1["related-files"]
    D -->|"Hello (World)!"| D2["hello-world"]

    E -->|"user-auth"| E1["User Auth"]

    F -->|"llm-api-sdk.md"| F1["LLM API SDK"]
```

Key differences:

- **`toKebabCase`** handles the widest range of input formats (camelCase,
    underscores, spaces, special characters) -- use it when converting
    arbitrary text to an identifier.
- **`toSlug`** is simpler and does not split camelCase -- use it when the
    input is already a readable heading.
- **`dirToHeading`** is the inverse of kebab-case-to-heading -- use it only
    for directory names that are already in kebab-case.
- **`fileToTitle`** combines path parsing with acronym-aware title
    generation -- use it only for `.md` file paths.

## Related documentation

- [Shared Helpers Overview](shared-helpers-overview.md)
- [Path Validation and Resolution](path-validation.md)
- [LLM Response Parsing](llm-response-parsing.md)
- [Time Formatting](time-formatting.md)
- [Output Management](../terminal-ui-and-progress/output-management.md) -- where `dirToHeading` and `fileToTitle` are used for TOC generation
- [Documentation Agent](../exploration-and-documentation/documentation-agent.md) -- uses kebab-case conventions for generated file names
- [LLM Grouping Agent](../discovery-and-grouping/llm-grouping-agent.md) -- uses `toKebabCase` for group ID generation
