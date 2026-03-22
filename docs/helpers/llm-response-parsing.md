# LLM Response Parsing

The `src/helpers/parsing.ts` module provides four functions for extracting
structured content from LLM response text. LLMs frequently return responses
with preamble commentary, wrapping code fences, or mixed text-and-data
formats. These functions normalize that output into clean Markdown, JSON,
file lists, or concept identifiers.

## Why this module exists

LLM responses are inherently unreliable in format. A model asked to return
JSON may prepend "Here is the data:" before the actual payload. A model asked
to produce Markdown may wrap it in triple-backtick fences. The parsing
functions provide a consistent extraction layer so that every agent in the
pipeline does not need to reimplement response cleaning.

## The `MessagePart` type

`parsing.ts` imports the `MessagePart` type from `src/session.ts:56-69` via
`import type`. This interface represents a single part of an LLM response
message:

```ts
interface MessagePart {
  type: string;       // "text", "tool", "patch", etc.
  text?: string;      // Present on "text" parts
  files?: string[];   // Present on "patch" parts
  tool?: string;      // Present on "tool" parts
  state?: { ... };    // Present on "tool" parts
}
```

**Why the import comes from `session.ts` instead of `types.ts`**: The
`MessagePart` interface is defined in `session.ts` because it is tightly
coupled to the OpenCode SDK's response format. The project's `types.ts` file
contains pipeline-level types (file groups, progress state, CLI options), not
SDK-specific wire types. Moving `MessagePart` to `types.ts` would improve
layering but is a low-priority refactor since the import uses `import type`,
which is erased at compile time and creates no runtime dependency.

## Functions

### `extractMarkdown(parts)`

Extracts clean Markdown content from an array of `MessagePart` objects
returned by the OpenCode SDK.

**Source**: `src/helpers/parsing.ts:19`

**How it works** -- two-stage stripping pipeline:

1. **Filter and concatenate**: Select only parts where `type === "text"` and
    `text` is a string. Join them with newlines.
2. **Strip code fences**: If the entire content is wrapped in
    `` ```markdown `` or `` ```md `` fences, extract the inner content.
3. **Strip preamble**: If the content contains text before the first `# `
    heading (e.g., "Now I have a thorough understanding..."), discard
    everything before that heading.

```mermaid
flowchart TD
    A[MessagePart array] --> B[Filter type=text parts]
    B --> C[Join with newlines]
    C --> D{Wrapped in<br/>```markdown fences?}
    D -->|Yes| E[Extract inner content]
    D -->|No| F[Keep as-is]
    E --> G{Text before<br/>first # heading?}
    F --> G
    G -->|Yes| H[Slice from first heading]
    G -->|No| I[Keep as-is]
    H --> J[Trim and return]
    I --> J
```

**Edge cases**:
- Empty parts array returns `""`.
- Non-text parts (tool calls, patches) are silently ignored.
- If no `# ` heading exists, the full text is returned (no stripping).
- Whitespace is trimmed from the final result.

**Current usage**: Exported and tested but not imported anywhere in the
current codebase. It was likely used in an earlier iteration of the session
response processing before the provider abstraction was introduced. It
remains available for future agents that need to extract Markdown from
raw `promptAndWait()` responses.

### `extractJSON(response)`

Extracts a JSON substring from an LLM response string that may contain
surrounding commentary.

**Source**: `src/helpers/parsing.ts:62`

**How it works** -- three-strategy fallback chain:

```mermaid
flowchart TD
    A[Raw LLM response] --> B{Contains<br/>```json fence?}
    B -->|Yes| C[Extract fenced content]
    B -->|No| D{Contains { or [?}
    D -->|Yes| E[Find first brace/bracket]
    E --> F[Find last matching closer]
    F --> G{Closer found<br/>after opener?}
    G -->|Yes| H[Slice between them]
    G -->|No| I[Return full string]
    D -->|No| I
    C --> J[Return extracted JSON]
    H --> J
    I --> J
```

**Strategy 1: Fenced code block** -- Matches `` ```json\n...\n``` `` and
extracts the content between the fences. This is the highest-confidence
strategy because the model explicitly marked the JSON boundaries.

**Strategy 2: Brace/bracket matching** -- Locates the first `{` or `[` in
the string and the last matching `}` or `]`. Returns the substring between
them (inclusive). This handles responses like `"Here is the result: {...}
done."`.

**Strategy 3: Full string fallback** -- Returns the entire input string.
The caller is expected to run `JSON.parse()` on the result, which serves
as the final validation.

**How malformed or nested JSON is handled**: The brace-matching heuristic
(Strategy 2) does **not** track nesting depth. It finds the first `{` and the
last `}` in the entire string. This means:

- **Nested objects work correctly**: `{ "a": { "b": 1 } }` -- the first `{`
    is at index 0 and the last `}` is at the end, capturing the full object.
- **Multiple top-level objects may merge incorrectly**: If the response
    contains `{ "a": 1 } some text { "b": 2 }`, the extraction returns
    `{ "a": 1 } some text { "b": 2 }`, which is invalid JSON. This is
    acceptable because Strategy 1 (fenced blocks) would typically match first
    in well-formatted responses, and `JSON.parse()` at the call site rejects
    the malformed result.
- **Fenced blocks take priority**: Strategy 1 is always tried first, so if
    the model wraps JSON in fences, the heuristic is never reached.

**Consumers**: `src/agents/grouping-agent.ts:19`,
`src/agents/architecture-agent.ts:17`, `src/agents/index-agent.ts:20` -- all
three agent types use `extractJSON` to parse structured LLM responses during
chunked processing. See [LLM Grouping Agent](../discovery-and-grouping/llm-grouping-agent.md)
and [Architecture Agent](../post-processing/architecture-agent.md) for how
each agent uses extracted JSON in its pipeline.

**Testing**: The test suite at `tests/unit/helpers/parsing.test.ts` verifies
all three strategies, including the priority order (fenced blocks are preferred
over bare braces).

### `parseRelatedFiles(content)`

Extracts file paths from a "Source Files" or "Related Files" section in
generated Markdown content.

**Source**: `src/helpers/parsing.ts:106`

**How it works**:

1. Scan lines for a `## Source Files` or `## Related Files` heading
    (case-insensitive)
2. Within that section, extract backtick-quoted content from each line
    (e.g., `` `src/auth.ts` ``)
3. Stop at the next `## ` heading

**Edge cases**:
- Returns an empty array if no matching section exists.
- Only extracts the first backtick-quoted string per line.
- Works with both "Source Files" and "Related Files" section names.

**Current usage**: Exported and tested but not imported anywhere in the
current codebase. It is designed for extracting source file references from
generated documentation pages, which may be used by a future cross-referencing
or validation step.

### `extractConcepts(content)`

Extracts key concept names from Markdown content by finding backtick-quoted
identifiers.

**Source**: `src/helpers/parsing.ts:141`

**How it works**:

1. Match all backtick-quoted strings in the content
2. Strip the backticks
3. Filter out entries with leading/trailing whitespace or double spaces
4. Deduplicate using a `Set`
5. Return as an array

**Current usage**: Exported and tested but not imported anywhere in the
current codebase. It was likely designed for building concept indexes or
search keywords from generated documentation.

## Parsing pipeline summary

The four functions form a toolkit for different extraction needs:

| Function | Input | Output | Used by |
|---|---|---|---|
| `extractMarkdown` | `MessagePart[]` | Clean Markdown string | (unused -- available for future agents) |
| `extractJSON` | Raw string | JSON substring | Grouping, architecture, and index agents |
| `parseRelatedFiles` | Markdown string | File path array | (unused -- available for future agents) |
| `extractConcepts` | Markdown string | Concept string array | (unused -- available for future agents) |

## Related documentation

- [Shared Helpers Overview](shared-helpers-overview.md)
- [String Transformations](string-transformations.md)
- [Path Validation and Resolution](path-validation.md)
- [Time Formatting](time-formatting.md)
- [Session Tracker](../agent-base-and-lifecycle/session-tracker.md) -- defines
  the `MessagePart` type imported by `extractMarkdown()`
- [LLM Grouping Agent](../discovery-and-grouping/llm-grouping-agent.md) --
  uses `extractJSON()` to parse grouping results
- [Architecture Agent](../post-processing/architecture-agent.md) -- uses
  `extractJSON()` to parse chunk summaries
