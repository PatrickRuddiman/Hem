# Index Agent

The `IndexAgent` generates a narrative `index.md` landing page for the
documentation site. It writes a project description, key concepts, and a reading
guide, then includes a `<!-- TOC -->` placeholder that the pipeline replaces with
a procedurally generated table of contents.

## What it does

The index agent is the final LLM-powered step in Hem's pipeline. It reads all
generated documentation files and exploration findings, then writes a single
`index.md` file to the destination directory using the LLM's edit tool.

The generated `index.md` contains:

1. **Project title** as the single H1 heading
2. **Project description** (1-3 paragraphs derived from exploration findings)
3. **Key concepts and terminology** for domain-specific terms
4. **Reading guide** that orients readers and links to `architecture.md`
5. **`<!-- TOC -->` placeholder** where the procedural link list is injected

The agent does not generate its own file-by-file navigation links. The
`<!-- TOC -->` placeholder is replaced after the agent finishes by the output
module's `replaceTocPlaceholder()` function.

See: `src/agents/index-agent.ts`

## Why it exists

A bare table of contents (just a list of links) does not help readers understand
what a project does or how to navigate its documentation. The index agent adds
narrative context — a project description, terminology definitions, and reading
guidance — that orients readers before they dive into specific pages.

The procedural TOC generation (`generateTableOfContents()` in `src/output.ts`)
serves as a fallback, producing a functional but minimal landing page when the
LLM-powered agent fails.

## How it works

### Single-pass mode

When the full prompt fits within `INDEX_CHUNK_THRESHOLD` (80,000 characters),
the agent creates a single LLM session and sends the complete prompt:

```
IndexAgent.run(params)
  → buildPrompt(params)          // assemble full prompt
  → createSession("Hem: index overview")
  → provider.prompt(sessionId, prompt, { agent: "hem-index" })
  → Agent writes index.md with <!-- TOC --> via edit tool
```

See: `src/agents/index-agent.ts:73-98`

### Chunked mode

When the prompt exceeds 80,000 characters, the agent switches to a multi-phase
pipeline:

1. **Split**: Exploration findings and group summaries are divided into balanced
   chunks using a min-bin greedy algorithm.
2. **Summarize**: Each chunk gets a parallel LLM session that returns a JSON
   `IndexChunkSummary` (narrative, key concepts, reading guide entries).
3. **Synthesize**: A final LLM session combines all chunk summaries and writes
   `index.md` via the edit tool.

```mermaid
flowchart TD
    START["run() — chunked path"] --> SPLIT["chunkInputs()<br/>Min-bin greedy packing"]
    SPLIT --> PAR["Parallel chunk sessions<br/>(bounded by computeMaxConcurrency)"]
    PAR --> C1["Chunk 1 → IndexChunkSummary JSON"]
    PAR --> C2["Chunk 2 → IndexChunkSummary JSON"]
    PAR --> CN["Chunk N → IndexChunkSummary JSON"]
    C1 --> COLLECT["Collect summaries<br/>Empty fallback for failures"]
    C2 --> COLLECT
    CN --> COLLECT
    COLLECT --> SYNTH["Synthesis session<br/>buildSynthesisPrompt()"]
    SYNTH --> WRITE["Agent writes index.md<br/>with &lt;!-- TOC --&gt;"]
```

See: `src/agents/index-agent.ts:100-188`

### Chunk splitting algorithm

The index agent uses a **lightest-bin greedy** algorithm (also called min-bin
first-fit decreasing). It differs from the architecture agent's sequential
greedy packing:

1. All items (findings and group summaries) are sorted by size descending.
2. The number of chunks is computed from total variable size divided by per-chunk
   budget (`INDEX_CHUNK_THRESHOLD` minus a 3,000-character base overhead).
3. Each item is assigned to the chunk with the smallest current total size.

This produces **more balanced chunks** than sequential packing, at the cost of
not preserving the co-location of findings with their group summaries. The
trade-off is acceptable for the index agent because it only needs thematic
summaries, not the detailed cross-references that the architecture agent
requires.

Empty chunks (possible when `numChunks > items.length`) are filtered out before
returning.

See: `src/agents/index-agent.ts:366-437`

### Chunk summary format

Each chunk session returns a JSON `IndexChunkSummary`:

| Field | Type | Description |
|-------|------|-------------|
| `narrative` | `string` | 1-2 paragraphs describing what the chunk covers |
| `keyConcepts` | `string[]` | Key concepts or terminology discovered |
| `readingGuideEntries` | `string[]` | Suggested reading guide entries |

If JSON extraction fails, a fallback summary is used with the first 500
characters of the raw response as the narrative and empty arrays for the other
fields.

See: `src/agents/index-agent.ts:34-41` and `src/agents/index-agent.ts:131-148`

## The `<!-- TOC -->` placeholder mechanism

The index agent's prompt instructs the LLM to include the exact string
`<!-- TOC -->` on its own line. After the agent finishes, the pipeline:

1. Reads back `index.md` from disk
2. Calls `scanDocFiles()` to get the current file list (including
   `architecture.md`)
3. Calls `generateTocLinkList()` to produce sectioned navigation links
4. Calls `replaceTocPlaceholder()` to inject the links into the content

The `replaceTocPlaceholder()` function at `src/output.ts:212-222` performs a
simple string replacement:

- If `<!-- TOC -->` is found, it is replaced in place with the link list.
- If the placeholder is **missing** (agent error or omission), the link list is
  **appended at the end** of the file as a safety fallback.

The generated TOC link list includes:

- **Quick navigation**: Link to `architecture.md` if it exists
- **Subdirectory sections**: Files bucketed by top-level directory, with
  directory names converted to section headers
- **Overview section**: Top-level files (excluding `index.md` and
  `architecture.md`)

See: `src/output.ts:131-222`

## Agent identity and permissions

The index agent uses `{ agent: "hem-index" }` when calling `provider.prompt()`.
This maps to the `writingAgentPermission` profile in the OpenCode provider
configuration:

| Capability | Access |
|-----------|--------|
| Edit tool | Allowed |
| Bash | Read-only |
| Webfetch | Allowed |
| External directory | Allowed |

Note: Despite the comment in the source at `src/agents/index-agent.ts:13`
stating "Reuses the `hem-arch` agent permissions (no new agent entry)," the
OpenCode provider configuration at `src/providers/opencode.ts:319-321` does
register a separate `hem-index` entry. Both entries share the same
`writingAgentPermission` object, so the effective permissions are identical.

See: `src/providers/opencode.ts:319-321`

## Prompt structure

The `buildPrompt()` static method constructs the full prompt from an
`IndexPromptParams` object:

| Section | Content |
|---------|---------|
| System instructions | Role definition, edit tool requirement |
| Destination | Absolute path for `index.md` |
| TOC placeholder | Instructions to include `<!-- TOC -->` exactly once, with example |
| Content guidelines | What to include: title, description, key concepts, reading guide |
| Quality standards | Google Markdown style guide, no source code, concise, link to `architecture.md` |
| Generated doc files | Full list of docs for the agent to read |
| Exploration findings | All `ExplorationFindings` by group |
| File groups | All `ArchGroupSummary` objects |
| How to work | Step-by-step workflow |
| When done | Stop after writing; no JSON output |

### Input types

The `IndexPromptParams` interface:

| Field | Type | Source |
|-------|------|--------|
| `projectName` | `string` | CLI `--name` flag or auto-detected |
| `destinationPath` | `string` | Absolute path to documentation output directory |
| `allDocFiles` | `string[]` | Result of `scanDocFiles()`, includes preemptive `architecture.md` |
| `allFindings` | `ExplorationFindings[]` | Accumulated from all exploration runs |
| `allGroupSummaries` | `ArchGroupSummary[]` | Derived from `FileGroup[]` |

See: `src/agents/index-agent.ts:44-50` and `src/agents/index-agent.ts:197-357`

## Execution flow

```mermaid
flowchart TD
    START["IndexAgent.run()"] --> BUILD["buildPrompt(params)"]
    BUILD --> CREATE["client.session.create()"]
    CREATE -->|error| AUTH_CHECK{"isAuthExpired?"}
    AUTH_CHECK -->|yes| THROW_AUTH["throw AuthExpiredError"]
    AUTH_CHECK -->|no| THROW_ERR["throw Error"]
    CREATE -->|success| PROMPT["promptAndWait()<br/>agent: hem-arch"]
    PROMPT --> DONE["Agent writes index.md<br/>with &lt;!-- TOC --&gt; placeholder"]
    DONE --> PIPELINE["Pipeline reads index.md"]
    PIPELINE --> REPLACE["replaceTocPlaceholder()<br/>injects link list"]
    REPLACE --> WRITE["writeTableOfContents()<br/>writes final index.md"]
```

The pipeline steps after the agent finishes (PIPELINE, REPLACE, WRITE) are
handled by the orchestrator, not by the `IndexAgent` class itself. The agent's
responsibility ends when `promptAndWait()` resolves.

See: `src/agents/index-agent.ts:61-116`

### Pipeline integration

The index agent is instantiated at `src/index.ts:868` and launched in parallel
with the architecture agent at `src/index.ts:875`. After both agents complete:

1. The pipeline scans the disk for all `.md` files at `src/index.ts:928`
2. If the index agent succeeded, the pipeline reads back `index.md`, replaces
   the `<!-- TOC -->` placeholder, and writes the final version
3. If the index agent failed, the pipeline generates a fully procedural TOC
   using `generateTableOfContents()` at `src/index.ts:974`

See: `src/index.ts:891-976`

## Auth error handling

The `IndexAgent` checks for authentication expiration at two points:

1. **Session creation**: If `client.session.create()` throws or returns an
   error, `isAuthExpired()` is called to detect HTTP 401/403 status codes,
   string error codes (`unauthorized`, `forbidden`, `authentication_error`,
   `invalid_api_key`, `expired_token`), and message substring matching.
2. **Error response**: If the API returns an error object instead of throwing,
   the same check is applied to the error object.

In both cases, an `AuthExpiredError` is thrown with the provider name set to
`"the configured provider"`. This error propagates up to the orchestrator,
which can then prompt the user to re-authenticate.

The `promptAndWait()` call also performs its own auth expiration checks
internally at every API boundary (see
[Session Management](../exploration-and-documentation/session-management.md)).

See: `src/agents/index-agent.ts:77-98` and `src/auth.ts`

## Error handling

| Scenario | Behavior |
|----------|----------|
| Auth expired during session creation | `AuthExpiredError` thrown via `BaseAgent.createSession()` |
| Auth expired during chunk processing | `AuthExpiredError` re-thrown immediately |
| Session creation fails (non-auth) | Generic error thrown, pipeline falls back to procedural TOC |
| Chunk session fails (non-auth) | Empty `IndexChunkSummary` fallback used |
| JSON parsing fails for chunk | Fallback with truncated raw text |
| Agent does not include `<!-- TOC -->` | Link list appended at end of file |
| Agent writes malformed Markdown | File used as-is with TOC injected; no validation step |
| Agent times out (`MAX_PROMPT_TIMEOUT_MS`) | `promptAndWait` throws after 30 minutes, pipeline falls back to procedural TOC |
| `promptAndWait` returns empty response | `index.md` may be incomplete; procedural TOC still injected |
| Agent fails entirely | Pipeline falls back to procedural TOC |
| Post-processing of `index.md` fails | Pipeline falls back to procedural TOC |

See: `src/agents/index-agent.ts:153-171` and `src/index.ts:921-976`

## Relationship to other post-processing agents

The index agent is one of four post-processing agents that run after the
main documentation generation phase:

| Agent | Phase | Purpose |
|-------|-------|---------|
| [Organization Agent](../inter-agent-communication/organization-agent.md) | 5 | Deduplicates, restructures, and renames files |
| Cross-reference Agent | 6 | Injects cross-links between documentation pages |
| [Architecture Agent](./architecture-agent.md) | 7 | Generates the system-level `architecture.md` overview |
| **Index Agent** | **8** | Generates the `index.md` landing page |

The index agent runs last because it needs the final file list (after
organization and cross-referencing) and the architecture overview (for its
reading guide section).

## Related documentation

- [Overview](./overview.md) — pipeline position, parallel execution, shared dependencies
- [Architecture Agent](./architecture-agent.md) — companion post-processing agent
- [Operational Reference](./operational-reference.md) — concurrency tuning, troubleshooting
- [Output Management](../terminal-ui-and-progress/output-management.md) — TOC generation, `scanDocFiles()`, placeholder replacement
- [Exploration and Documentation](../exploration-and-documentation/overview.md) — upstream phase producing `ExplorationFindings`
- [Session Management](../exploration-and-documentation/session-management.md) — session lifecycle and auth handling
- [Inter-Agent Communication Overview](../inter-agent-communication/overview.md) — inter-agent communication architecture
- [Organization Agent](../inter-agent-communication/organization-agent.md) — upstream post-processing agent whose output determines the final file set for indexing
- [Decision Queue](../inter-agent-communication/decision-queue.md) — sequencing layer for MERGE/DELETE decisions that affect the final file set
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) — terminal UI that renders the `indexing` phase row
- [Shared Type Definitions](../terminal-ui-and-progress/shared-types.md) — `ExplorationFindings` and `ProgressState` types consumed by this agent
- [Incremental Generation](../incremental-generation/overview.md) — how the pipeline determines which files need re-documentation before this agent runs
- [Changelog Management](../incremental-generation/changelog-management.md) — the changelog entry written after all post-processing (including indexing) completes
- [Authentication Overview](../authentication/overview.md) — auth flow and `AuthExpiredError` propagation
- [Authentication Troubleshooting](../authentication/troubleshooting.md) — debugging auth failures during index generation
- [OpenCode Provider](../providers/opencode-provider.md) — the `hem-index` agent permission configuration and session API
- [Provider Troubleshooting](../providers/troubleshooting.md) — debugging session errors during index generation
- [Discovery & Grouping](../discovery-and-grouping/overview.md) — upstream pipeline that produces the `FileGroup[]` feeding into `ArchGroupSummary`
- [Search Index](../search-index/search-index-module.md) — the search index updated after index generation for documentation search
