# LLM-Assisted Grouping Agent

The `GroupingAgent` class (`src/agents/grouping-agent.ts`) uses an OpenCode
LLM session to produce semantically meaningful file groups. Unlike the
[heuristic grouping](./file-grouping.md) that relies on naming conventions,
the LLM agent reads file contents and import relationships to understand what
files actually *do*, producing groups that reflect real feature boundaries.

## Why use LLM grouping?

The heuristic grouper works well for codebases with conventional naming (e.g.,
NestJS, Rails), but struggles with:

- Files that do not follow suffix or directory naming conventions.
- Cross-cutting files that belong to multiple features.
- Monolithic directories where all files are at the same level.

The LLM agent overcomes these limitations by analyzing actual file content and
dependency graphs.

## Pipeline stages

The `GroupingAgent.run()` method at `src/agents/grouping-agent.ts:53` executes
a six-stage pipeline:

```mermaid
flowchart TD
    A["1. Read file contents"] --> B["2. Analyze imports (regex)"]
    B --> C["3. Build structured prompt"]
    C --> D["4. Create OpenCode session"]
    D --> E["5. Send prompt, wait for response"]
    E --> F["6. Parse JSON response"]
    F --> G["7. Map to FileGroup[] with\nhallucination guards"]
    G --> H{"Valid groups?"}
    H -->|Yes| I["Return FileGroup[]"]
    H -->|No| J["Return null\n(fallback to heuristic)"]
    D -->|Auth error| K["Throw AuthExpiredError"]
    D -->|Other error| J
    E -->|Failure| J
    F -->|Parse error| J
```

### Stage 1: Read file contents

`GroupingAgent.readFiles()` at `src/agents/grouping-agent.ts:209-232` reads
all discovered files. If a file cannot be read (e.g., permission error), it
is included with the placeholder `"[Error: unable to read file]"` rather than
being dropped.

### Stage 2: Import analysis

`GroupingAgent.analyzeImports()` at `src/agents/grouping-agent.ts:247-287`
extracts local (relative) import dependencies using regex. It handles four
import styles:

| Style | Example |
|-------|---------|
| Static import | `import { Foo } from "./foo.js"` |
| Static export | `export { Bar } from "../bar.js"` |
| Dynamic import | `import("./dynamic.js")` |
| CommonJS require | `require("./cjs.js")` |

Only relative imports (starting with `.`) are tracked. Node module imports
are ignored.

#### TypeScript `.js` specifier resolution

TypeScript ESM projects commonly use `.js` import specifiers even though the
source files are `.ts`. The `resolveImportPath()` function at
`src/agents/grouping-agent.ts:469-505` handles this by:

1. Attempting a direct match against known file paths.
2. Stripping the `.js` extension and trying `.ts` and `.tsx` alternatives.
3. Trying the original path with `.ts` and `.tsx` appended.

This mirrors TypeScript's own ESM module resolution behavior where `import
"./foo.js"` resolves to `./foo.ts` at compile time.

### Stage 3: Prompt construction

`GroupingAgent.buildPrompt()` at `src/agents/grouping-agent.ts:295-376`
constructs a structured prompt containing:

1. **System instructions**: Context about the project name and task.
2. **File summaries**: The first 40 lines of each file, with a truncation
   indicator showing total line count.
3. **Import dependency graph**: File-to-file import relationships.
4. **Task description**: Instructions to group files into documentation topics.
5. **Rules**: Constraints the LLM must follow.
6. **Output schema**: The exact JSON format expected.

#### The 40-line truncation limit

At `src/agents/grouping-agent.ts:311-313`, only the first 40 lines of each
file are included in the prompt. This is a deliberate trade-off:

**Why 40 lines**: The prompt must fit within LLM context limits when processing
many files. The first 40 lines typically contain the module docstring, imports,
type definitions, and the start of the primary export — enough for the LLM to
understand the file's purpose and relationships.

**Potential limitation**: For files with long header comments or import
sections, the actual implementation logic may not be visible. The LLM
compensates by also having the import dependency graph, which reveals
relationships even without seeing full file contents.

#### LLM prompt rules

The prompt at `src/agents/grouping-agent.ts:342-349` instructs the LLM to:

- Create groups of **2–6 files** each.
- **Allow files in multiple groups** when they are central to multiple features.
- Prefer **feature-based ("vertical")** groups.
- Use **"horizontal" type** only for cross-cutting concerns.
- Ensure **every file** appears in at least one group.

### Stage 4: Session creation

An OpenCode session is created at `src/agents/grouping-agent.ts:99-127` with
the title `"Hem: grouping — <projectName>"`. The session uses the `hem-group`
agent type (specified in the `promptAndWait` call at
`src/agents/grouping-agent.ts:134`).

**Error handling**:

- **Auth expired**: If `isAuthExpired()` detects an authentication failure,
  an `AuthExpiredError` is thrown. This error propagates up and is not
  swallowed — it indicates the entire pipeline should stop because credentials
  are invalid.
- **Other errors**: Any other session creation failure causes `run()` to
  return `null`, signaling the orchestrator to use heuristic grouping.

### Stage 5: Prompt and wait

The prompt is sent via `promptAndWait()` (from `src/session.ts:351`), which:

1. Fires the prompt asynchronously via `session.promptAsync()`.
2. Waits for the session to complete using the centralized `SessionTracker`.
3. Reads `session.messages()` to extract the response.

The hard ceiling timeout is 30 minutes (`src/session.ts:28`). If the session
hasn't completed by then, whatever response parts exist are returned.

### Stage 6: JSON parsing and validation

`GroupingAgent.parseResponse()` at `src/agents/grouping-agent.ts:386-418`
uses `extractJSON()` (from `src/session.ts`) to find JSON within the LLM
response (handling fenced code blocks, preamble text, etc.), then validates
each element against the `GroupingResult` schema:

- Must have `id` (string), `label` (string), `type` ("vertical" or
  "horizontal"), `files` (non-empty string array), and `rationale` (string).
- If any element fails validation, the entire response is rejected (`null`).

### Stage 7: Hallucination guards

`GroupingAgent.mapToFileGroups()` at `src/agents/grouping-agent.ts:427-458`
maps LLM results to `FileGroup[]` with two critical guards:

1. **Path verification**: Each file path returned by the LLM is looked up in
   the known file map (`filesByPath`). Paths the LLM hallucinated — files that
   do not exist in the discovered set — are silently skipped
   (`src/agents/grouping-agent.ts:434-441`).

2. **Minimum group size**: After filtering hallucinated paths, groups with
   fewer than 2 resolved files are dropped entirely
   (`src/agents/grouping-agent.ts:444`).

If all groups are eliminated by these guards, `run()` returns `null` and the
orchestrator falls back to heuristic grouping.

## When does LLM grouping run vs. heuristic?

The orchestrator in `src/index.ts:411-418` always attempts LLM grouping first:

1. Create a `GroupingAgent` with the current OpenCode client.
2. Call `groupingAgent.run(textFiles)`.
3. If the result is `null`, fall back to `groupFiles()`.

The LLM path returns `null` (triggering fallback) when:

- **No LLM credentials are configured**: Session creation fails.
- **Auth has expired**: `AuthExpiredError` is thrown (this propagates up and
  may halt the pipeline if no API key was provided).
- **Session API error**: Non-auth creation failures return `null`.
- **JSON parse failure**: The LLM response is not valid JSON.
- **All groups invalid**: Hallucination guards eliminated every group.
- **Unexpected exception**: Any uncaught error (except `AuthExpiredError`)
  is caught and returns `null`.

## Can files appear in multiple groups?

**Yes, with LLM grouping.** The prompt explicitly allows this
(`src/agents/grouping-agent.ts:347`): *"Files MAY appear in multiple groups
when they are central to multiple features."*

This contrasts with [heuristic grouping](./file-grouping.md), where each file
appears in at most one group.

## Group size constraints

| Constraint | Value | Source |
|-----------|-------|--------|
| Minimum files per group (prompt rule) | 2 | `src/agents/grouping-agent.ts:345` |
| Maximum files per group (prompt rule) | 6 | `src/agents/grouping-agent.ts:345` |
| Minimum files after hallucination guard | 2 | `src/agents/grouping-agent.ts:444` |

## Related pages

- [File Discovery & Grouping Overview](./file-discovery-and-grouping.md)
- [Heuristic File Grouping](./file-grouping.md) — the fallback strategy
- [OpenCode Session API Integration](./integrations/opencode-session-api.md)
- [Shared Types: FileInfo & FileGroup](./shared-types.md)
- [Troubleshooting: LLM Grouping Failures](./tsgs/llm-grouping-failures.md)
- [Session Utilities](./exploration-and-documentation/session-infrastructure.md) —
  `promptAndWait`, `SessionTracker`
