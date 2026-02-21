# Index Agent

The `IndexAgent` is an LLM-driven post-processing agent that generates
`index.md` — the documentation landing page. It produces a narrative
introduction, project description, key terminology, and a reading guide, with a
`<!-- TOC -->` placeholder that the pipeline replaces with a procedurally
generated table of contents.

## Why it exists

A documentation set needs a landing page that orients readers before they dive
into individual pages. While a simple file listing could be generated
programmatically, a rich landing page with project context, terminology
definitions, and a reading guide requires LLM-level synthesis of the exploration
findings and generated documentation. The IndexAgent provides this AI-generated
narrative layer, while the procedural TOC link list ensures reliable, complete
navigation.

## How the AI-generated vs. procedural fallback decision works

The pipeline uses a two-tier strategy with an `indexWritten` flag
(`src/index.ts:564`) that controls whether the procedural fallback runs:

```mermaid
flowchart TD
    A[Step 10i: Index page generation] --> B[Scan disk for all .md files]
    B --> C{Try IndexAgent}
    C -->|Success| D[Read back index.md from disk]
    D --> E[generateTocLinkList from disk scan]
    E --> F[replaceTocPlaceholder: merge AI content + TOC]
    F --> G[writeTableOfContents: write final index.md]
    G --> H[indexWritten = true]
    C -->|Failure| I{AuthExpiredError?}
    I -->|Yes| J[Re-throw: pipeline aborts]
    I -->|No| K[Log warning, continue]
    K --> L{indexWritten == false?}
    H --> M[Done]
    L -->|Yes| N[generateTableOfContents: procedural fallback]
    N --> O[writeTableOfContents: write procedural index.md]
    O --> M
    L -->|No| M
```

The decision flow:

1. The pipeline attempts to run the IndexAgent, which writes `index.md` with a
   `<!-- TOC -->` placeholder via the OpenCode edit tool.
2. If successful, the pipeline reads back the agent's `index.md`, generates the
   TOC link list procedurally from the disk scan, and merges them using
   `replaceTocPlaceholder()`.
3. The `indexWritten` flag is set to `true`.
4. If the IndexAgent throws any non-auth error, the flag remains `false` and the
   pipeline falls through to the procedural fallback.
5. The procedural fallback calls `generateTableOfContents()`, which produces a
   minimal but complete `index.md` with just a title, page count, and the full
   TOC link list.

This means every successful pipeline run produces an `index.md` — either rich
(AI narrative + procedural TOC) or minimal (procedural only).

## The `<!-- TOC -->` placeholder mechanism

The IndexAgent's prompt explicitly instructs the LLM to include `<!-- TOC -->`
on its own line where the table of contents should appear. The pipeline then
processes this placeholder in `output.ts:294-304`:

1. **Placeholder found**: The `<!-- TOC -->` string is replaced with the output
   of `generateTocLinkList()`, which produces a sectioned, navigable link list
   of all documentation files.
2. **Placeholder missing**: If the agent omits the placeholder (LLM
   non-compliance), the TOC link list is appended at the end of the document as
   a safety fallback. The agent's narrative content is preserved, and readers
   still get full navigation.

The prompt at `src/agents/index-agent.ts:157-179` gives the LLM a concrete
example of where to place the placeholder, increasing compliance.

## Why the IndexAgent reuses `hem-arch`

The IndexAgent uses the `hem-arch` agent identifier (at
`src/agents/index-agent.ts:110`) rather than having its own dedicated agent
entry. This is explained in the header comment at line 13:

> Reuses the `hem-arch` agent permissions (no new agent entry).

The reason is pragmatic: the IndexAgent needs exactly the same permissions as
the ArchitectureAgent — the ability to use the `edit` tool to write files in
the destination directory, and the ability to read existing documentation files.
Since OpenCode agent configurations define permission scopes, reusing `hem-arch`
avoids duplicating an identical permission configuration. Both agents write
structural navigation documents (not per-group content) and operate on the same
destination directory.

This has no functional impact because the two agents never run concurrently —
the IndexAgent always runs after the ArchitectureAgent completes (sequential
pipeline steps 10h and 10i).

## Prompt structure

The IndexAgent prompt instructs the LLM to produce:

1. **H1 title**: `# {projectName} Documentation`
2. **Project description**: 1-3 paragraphs derived from exploration findings
3. **Key concepts/terminology**: Domain-specific term definitions
4. **Reading guide**: Navigation suggestions (e.g., "Start with Architecture
   Overview", "See Troubleshooting Guides for...")
5. **`<!-- TOC -->` placeholder**: Placed where the auto-generated TOC should
   appear

The prompt provides the LLM with:

- All generated documentation file paths (for reading via tools)
- Exploration finding summaries for each group
- File group labels and IDs
- Quality standards (Google Markdown style, no source code, concise)

## Error handling

The IndexAgent has two levels of error handling:

- **Inner try/catch** (`src/index.ts:567-605`): Catches IndexAgent failures.
  `AuthExpiredError` is re-thrown; all other errors trigger the procedural
  fallback with a warning.
- **Outer try/catch** (`src/index.ts:560-623`): Catches failures in the
  procedural fallback itself (e.g., disk scan errors). Only `AuthExpiredError`
  is fatal; other errors log a warning and skip TOC generation entirely.

The agent does **not** retry on failure. A single failed attempt triggers the
procedural fallback immediately.

See [Agent Failures and Fallback Handling](../tsgs/agent-failures-and-fallbacks.md)
for detailed troubleshooting.

## Integration: OpenCode SDK session management

The IndexAgent follows the same session lifecycle as the
[ArchitectureAgent](./architecture-agent.md):

1. Create session via `client.session.create()`
2. Send prompt via `promptAndWait()` with `agent: "hem-arch"`
3. Wait for completion via `SessionTracker`
4. Pipeline reads back the written file from disk

### Troubleshooting `AuthExpiredError`

If authentication expires during index generation:

1. The error is detected by `isAuthExpired()` checks in both the session
   creation and prompt dispatch code paths.
2. An `AuthExpiredError` is thrown with the provider name and original error.
3. This error propagates through both inner and outer catch blocks, ultimately
   aborting the pipeline.
4. The user sees an auth expiration message and must re-authenticate before
   retrying.

To prevent auth expiration during long pipeline runs, ensure your API key or
OAuth token has sufficient lifetime for the expected duration (typically 5-30
minutes for the full pipeline).

## Related pages

- [Output & Navigation Overview](./overview.md)
- [Architecture Agent](./architecture-agent.md) — The preceding agent in the
  pipeline
- [Output Module](./output-module.md) — TOC generation and placeholder
  replacement
- [Agent Failures and Fallback Handling](../tsgs/agent-failures-and-fallbacks.md)
