# Architecture Agent

The `ArchitectureAgent` synthesizes all exploration findings and group summaries
into a system-wide `architecture.md` document. It produces a top-level overview
with Mermaid diagrams, cross-cutting concerns, key design decisions, and a
component index that links to individual documentation pages.

## What it does

The architecture agent is a post-processing LLM agent that runs near the end of
Hem's pipeline, after exploration, documentation generation, organization, and
cross-referencing are complete. Its sole output is `architecture.md` in the
destination directory.

The agent writes `architecture.md` directly via the LLM's edit tool — there is
no programmatic write from the pipeline. After both post-processing agents
complete, the pipeline discovers the file by scanning the destination directory
with `scanDocFiles()` at `src/index.ts:928`.

See: `src/agents/architecture-agent.ts`

## Why it exists

Individual documentation pages cover specific features and modules, but no
single page provides a system-wide mental model. The architecture agent fills
this gap by:

- Synthesizing operational questions from every exploration group into
  cross-cutting patterns (monitoring, auth, error handling, shared databases)
- Generating system topology Mermaid diagrams
- Identifying data flows and interaction patterns across components
- Providing a component index that links to each feature page
- Surfacing key design decisions that span multiple subsystems

## How it works

### Single-pass mode

When the full prompt fits within the `ARCH_PROMPT_CHAR_LIMIT` (400,000
characters), the agent creates a single LLM session and sends the complete
prompt. The LLM reads existing generated documentation files for context, then
writes `architecture.md` using the edit tool.

```
ArchitectureAgent.run(params)
  → buildPrompt(params)          // assemble full prompt
  → createSession("Hem: architecture overview")
  → provider.prompt(sessionId, prompt, { agent: "hem-arch" })
  → Agent writes architecture.md via edit tool
```

See: `src/agents/architecture-agent.ts:108-142`

### Chunked mode

When the prompt exceeds 400,000 characters, the agent switches to a multi-phase
chunked pipeline:

1. **Split**: Exploration findings and group summaries are divided into chunks
   using a sequential greedy packing algorithm. Each chunk stays under
   `ARCH_CHUNK_TARGET_CHARS` (150,000 characters).
2. **Summarize**: Each chunk gets a parallel LLM session that produces a
   structured JSON summary (patterns, cross-cutting concerns, integrations,
   components, data flows).
3. **Synthesize**: A final LLM session combines all chunk summaries and writes
   `architecture.md` via the edit tool.

```mermaid
flowchart TD
    START["runChunked()"] --> SPLIT["chunkFindings()<br/>Sequential greedy packing"]
    SPLIT --> PAR["Parallel chunk sessions<br/>(bounded by computeMaxConcurrency)"]
    PAR --> C1["Chunk 1 → JSON summary"]
    PAR --> C2["Chunk 2 → JSON summary"]
    PAR --> CN["Chunk N → JSON summary"]
    C1 --> COLLECT["Collect ArchChunkSummary[]<br/>Empty fallback for failures"]
    C2 --> COLLECT
    CN --> COLLECT
    COLLECT --> SYNTH["Synthesis session<br/>buildSynthesisPrompt()"]
    SYNTH --> WRITE["Agent writes architecture.md"]
```

See: `src/agents/architecture-agent.ts:153-264`

### Chunk splitting algorithm

The architecture agent uses **sequential greedy packing**. It iterates through
findings in order, filling each chunk until adding the next item would exceed the
target size. When a chunk is full, a new chunk is started.

Key properties of this algorithm:

- **Findings and their group summaries stay co-located**: Each finding is paired
  with its corresponding `ArchGroupSummary` (looked up by `groupId`). This
  preserves context that the summarization LLM needs to understand the
  relationship between findings and groups.
- **Orphan groups distributed round-robin**: Group summaries that have no
  corresponding findings are distributed across chunks using round-robin
  assignment.
- **At least one item per chunk**: Even if a single finding exceeds the target
  size, it gets its own chunk rather than being split.
- **Empty edge case**: If there are no findings and no groups, a single empty
  chunk is returned.

This differs from the index agent's lightest-bin greedy algorithm (see
[Index Agent — Chunk splitting](./index-agent.md#chunk-splitting-algorithm)).
The sequential approach sacrifices chunk balance in favor of keeping related
findings together.

See: `src/agents/architecture-agent.ts:459-534`

### Chunk summary parsing

Each chunk session is expected to return a JSON object matching the
`ArchChunkSummary` schema:

| Field | Type | Description |
|-------|------|-------------|
| `chunkIndex` | `number` | 0-based index of this chunk |
| `patterns` | `string[]` | Architectural pattern descriptions |
| `crossCuttingConcerns` | `string[]` | Cross-cutting concern descriptions |
| `integrations` | `string[]` | External integration descriptions |
| `components` | `string[]` | Component name and responsibility pairs |
| `dataFlows` | `string[]` | Data flow or interaction pattern descriptions |
| `rawSummary` | `string` | 2-3 paragraph summary of the chunk's architecture |

The `parseChunkSummary()` method uses `extractJSON()` from
`src/helpers/parsing.ts:62-95` (see [LLM Response Parsing](../helpers/llm-response-parsing.md))
to extract JSON from the LLM response. The
`extractJSON()` function tries three strategies in order:

1. **Fenced code block**: Extracts content from `` ```json ... ``` `` fences.
2. **First brace/bracket**: Locates the first `{` or `[` and the last matching
   `}` or `]` to isolate the JSON from surrounding text.
3. **Entire string**: Falls back to returning the full input for responses that
   are already pure JSON.

If JSON extraction or parsing fails entirely, a fallback `ArchChunkSummary` is
returned with empty arrays and the first 5,000 characters of the raw response as
`rawSummary`. This ensures synthesis can still run with partial data.

See: `src/agents/architecture-agent.ts:605-648` and
`src/helpers/parsing.ts:62-95`

## Prompt structure

The `buildPrompt()` static method constructs the full prompt from an
`ArchPromptParams` object. The prompt has 10 sections:

| Section | Content |
|---------|---------|
| System instructions | Role definition, edit tool requirement |
| Destination | Absolute path for `architecture.md` |
| Quality standard | Synthesize operational questions across groups |
| Documentation standards | WHAT/WHY first, Mermaid diagrams, no source code, Google style |
| Task description | Project name and source root |
| Generated doc files | List of existing docs for the agent to read |
| Exploration findings | All `ExplorationFindings` formatted by group |
| File groups | All `ArchGroupSummary` objects |
| How to work | Step-by-step workflow |
| Document structure | Prescribed heading hierarchy |

The prescribed document structure for `architecture.md`:

1. `# {projectName} — Architecture Overview`
2. What is {projectName}?
3. Why does it exist?
4. System Architecture (with Mermaid diagram)
5. Data Flow (with diagram if applicable)
6. Infrastructure
7. Key Design Decisions
8. Cross-Cutting Concerns
9. Component Index (links to generated pages)

See: `src/agents/architecture-agent.ts:272-422`

### Input types

The `ArchPromptParams` interface:

| Field | Type | Source |
|-------|------|--------|
| `projectName` | `string` | CLI `--name` flag or auto-detected |
| `sourceRoot` | `string` | Absolute path to the source directory |
| `destinationPath` | `string` | Absolute path to the documentation output directory |
| `allFindings` | `ExplorationFindings[]` | Accumulated from all exploration agent runs |
| `allGroupSummaries` | `ArchGroupSummary[]` | Derived from `FileGroup[]` |
| `allDocFiles` | `string[]` | Result of `scanDocFiles()` |

The `ArchGroupSummary` type is defined at `src/agents/architecture-agent.ts:46-50`:

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Group identifier (e.g., `"auth-feature"`) |
| `label` | `string` | Human-readable label (e.g., `"Authentication"`) |
| `files` | `string[]` | Relative file paths in this group |

`ExplorationFindings` is defined at `src/types.ts:290-295` as a simple
`{ groupId: string; text: string }` pair. The `text` field contains the
natural-language exploration report produced by the exploration agent earlier in
the pipeline.

## Agent identity

The architecture agent uses `{ agent: "hem-arch" }` when calling
`provider.prompt()`. This maps to the `writingAgentPermission` profile:

- **Edit**: allowed (writes `architecture.md`)
- **Bash**: read-only (reads source files and generated docs)
- **Webfetch**: allowed (can research external documentation)
- **External directory**: allowed (writes outside OpenCode workspace)

See: `src/providers/opencode.ts:316-318`

## How the pipeline uses the output

The architecture agent writes `architecture.md` directly to disk. The pipeline
does not process or transform this file — it is used as-is. The pipeline
discovers the file at `src/index.ts:928` by scanning the destination directory
with `scanDocFiles()`.

If the architecture agent fails, the pipeline adds a warning but continues. No
fallback `architecture.md` is generated; the file simply does not exist in the
final documentation set.

See: `src/index.ts:907-919`

## Error handling

| Scenario | Behavior |
|----------|----------|
| Auth expired during session creation | `AuthExpiredError` thrown via `BaseAgent.createSession()` |
| Auth expired during chunk processing | `AuthExpiredError` re-thrown immediately from `Promise.allSettled` results |
| Chunk session fails (non-auth) | Empty `ArchChunkSummary` fallback used; warning logged |
| JSON parsing fails for chunk | Fallback summary with raw text; synthesis still runs |
| Synthesis session fails | Error propagates to pipeline; warning added, no `architecture.md` |
| Agent writes malformed Markdown | File is used as-is; no post-processing validation |

See: `src/agents/architecture-agent.ts:216-233`

## Related documentation

- [Overview](./overview.md) — pipeline position, parallel execution, shared dependencies
- [Index Agent](./index-agent.md) — companion post-processing agent
- [Operational Reference](./operational-reference.md) — concurrency tuning, troubleshooting
- [Output Management](../terminal-ui-and-progress/output-management.md) — `scanDocFiles()` and file discovery
- [Exploration and Documentation](../exploration-and-documentation/overview.md) — upstream phase producing `ExplorationFindings`
- [Session Management](../exploration-and-documentation/session-management.md) — session lifecycle
- [LLM Response Parsing](../helpers/llm-response-parsing.md) — `extractJSON()`
  used for chunk summary parsing
- [Resource Management](../cli-and-pipeline/resource-management.md) — concurrency
  computation used for parallel chunk sessions
- [Orchestrator](../cli-and-pipeline/orchestrator.md) — pipeline position and
  how the orchestrator invokes the architecture agent
