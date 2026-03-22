# Architecture and Index Generation

The architecture and index agents are the final LLM-powered stage in Hem's
documentation pipeline. They run concurrently after cross-referencing completes,
producing two top-level navigation documents: `architecture.md` (system-wide
design overview) and `index.md` (documentation landing page with table of
contents).

## Why these agents exist

After Hem's exploration, documentation, organization, and [cross-reference](../cross-references/overview.md) phases
produce a complete set of feature and module pages, two critical documents are
still missing:

1. A **system-level architecture overview** that synthesizes findings across all
   groups into a unified mental model with Mermaid diagrams, cross-cutting
   concerns, and a component index.
2. A **landing page** that orients readers, explains what the project is, defines
   key terminology, provides a reading guide, and links to every documentation
   page.

Both documents require whole-project context that no single documentation agent
possesses. The architecture and index agents solve this by consuming *all*
exploration findings and group summaries as input, then using the LLM to
synthesize a coherent narrative.

## Pipeline position

These agents occupy the final two named phases in the pipeline:

```mermaid
flowchart LR
    A[Discovery] --> B[Grouping]
    B --> C[Exploration]
    C --> D[Documentation]
    D --> E[Organization]
    E --> F[Cross-reference]
    F --> G["Architecture + Index<br/>(parallel)"]
    G --> H[TOC replacement]
```

Both agents are instantiated and launched in parallel at `src/index.ts:867-875`.
The pipeline uses `Promise.allSettled` so that a failure in one agent does not
cancel the other.

See: `src/index.ts:862-905`

## Parallel execution design

The architecture and index agents write independent files (`architecture.md` and
`index.md` respectively) and neither reads the other's output. This makes them
safe to run concurrently, saving wall-clock time by avoiding serialization of
two LLM sessions.

The index agent receives `architecture.md` in its doc file list *preemptively*
at `src/index.ts:873` — the file is listed before it is written. This allows the
index agent to reference the architecture overview in its reading guide even
though the architecture agent may not have finished writing it yet.

```mermaid
sequenceDiagram
    participant Pipeline as CLI Pipeline
    participant Arch as ArchitectureAgent
    participant Index as IndexAgent
    participant Disk as Destination Dir

    Pipeline->>Pipeline: allDocFilesWithArch = [...allDocFiles, "architecture.md"]
    Pipeline->>Arch: archAgent.run(params)
    Pipeline->>Index: indexAgent.run(params with allDocFilesWithArch)

    par Concurrent execution
        Arch->>Disk: Write architecture.md (via edit tool)
    and
        Index->>Disk: Write index.md with <!-- TOC --> (via edit tool)
    end

    Pipeline->>Disk: scanDocFiles() — discover all .md files
    Pipeline->>Pipeline: Read index.md, replace <!-- TOC --> placeholder
    Pipeline->>Disk: Write final index.md
```

See: `src/index.ts:862-905`

## Two-track execution model

Both agents implement the same branching execution strategy based on prompt
size:

| Condition | Mode | Sessions created |
|-----------|------|------------------|
| Prompt fits in context window | **Single-pass** | 1 session |
| Prompt exceeds threshold | **Chunked** | N summarization sessions + 1 synthesis session |

The architecture agent switches at 400,000 characters (`ARCH_PROMPT_CHAR_LIMIT`).
The index agent switches at 80,000 characters (`INDEX_CHUNK_THRESHOLD`). These
thresholds are set conservatively below typical LLM context windows (~200K
tokens, approximately 800K characters) to leave room for the agent's tool
interactions and responses.

```mermaid
flowchart TD
    START["Agent.run()"] --> BUILD["Build full prompt"]
    BUILD --> CHECK{"Prompt length<br/>> threshold?"}
    CHECK -->|No| SINGLE["Single-pass mode<br/>1 session"]
    SINGLE --> PROMPT["Send prompt to LLM"]
    PROMPT --> WRITE["Agent writes file<br/>via edit tool"]
    CHECK -->|Yes| CHUNK["Chunked mode"]
    CHUNK --> SPLIT["Split inputs into chunks"]
    SPLIT --> PARALLEL["Parallel chunk sessions<br/>(bounded by concurrency)"]
    PARALLEL --> COLLECT["Collect summaries<br/>(empty fallback for failures)"]
    COLLECT --> SYNTH["Synthesis session<br/>combines summaries"]
    SYNTH --> WRITE
```

For detailed per-agent chunking behavior, see:

- [Architecture Agent](./architecture-agent.md#chunked-mode)
- [Index Agent](./index-agent.md#chunked-mode)

## Agent permissions

Both agents have registered permission profiles in the OpenCode provider
configuration:

| Agent name | Edit | Bash | Webfetch | External directory |
|------------|------|------|----------|--------------------|
| `hem-arch` | allow | read-only | allow | allow |
| `hem-index` | allow | read-only | allow | allow |

Both agents receive `writingAgentPermission` which grants edit tool access
(for writing documentation files), read-only bash (for reading source files),
webfetch access (for researching documentation URLs), and external directory
access (for writing outside the OpenCode workspace).

See: `src/providers/opencode.ts:257-262` and `src/providers/opencode.ts:316-321`

## Shared dependencies

| Dependency | Purpose | Source |
|-----------|---------|--------|
| `BaseAgent` | Session creation with auth-error handling | `src/agents/base-agent.ts` |
| `Provider` interface | LLM session and prompt abstraction | `src/providers/types.ts` |
| `p-limit` | Concurrency control for chunked summarization | [sindresorhus/p-limit](https://github.com/sindresorhus/p-limit) |
| `computeMaxConcurrency()` | Resource-aware concurrency ceiling | [`src/resources.ts:63-72`](../cli-and-pipeline/resource-management.md#computemaxconcurrency) |
| `extractJSON()` | Robust JSON extraction from LLM responses | `src/helpers/parsing.ts:62-95` |
| `AuthExpiredError` | Auth error propagation in chunked mode | `src/auth.ts` |
| `ExplorationFindings` | Input data from exploration phase | `src/types.ts:290-295` |
| `ArchGroupSummary` | Group metadata for prompt input | `src/agents/architecture-agent.ts:46-50` |

## Error handling strategy

Both agents follow the same error handling pattern:

1. **Auth errors propagate immediately**: `AuthExpiredError` is re-thrown at
   every level — session creation, chunk processing, and synthesis. This is the
   one error that stops the pipeline.

2. **Chunk failures produce empty fallbacks**: If a chunk summarization session
   fails (for non-auth reasons), an empty summary is used so the synthesis
   session can still run with partial data.

3. **Agent-level failures trigger procedural fallbacks**: If the architecture
   agent fails entirely, a warning is added but the pipeline continues. If the
   index agent fails, the pipeline generates a procedural table of contents
   without narrative content.

4. **`Promise.allSettled` isolates failures**: Because both agents run via
   `Promise.allSettled`, a failure in one does not cancel the other.

See: `src/index.ts:907-976`

## Related documentation

- [Architecture Agent](./architecture-agent.md) — system-wide `architecture.md` generation
- [Index Agent](./index-agent.md) — landing page `index.md` generation
- [Operational Reference](./operational-reference.md) — concurrency tuning, troubleshooting, monitoring
- [CLI Entry Point and Pipeline](../terminal-ui-and-progress/overview.md) — pipeline orchestration context
- [Exploration and Documentation](../exploration-and-documentation/overview.md) — upstream phases that produce input data
- [Organization Agent](../inter-agent-communication/organization-agent.md) — preceding post-processing phase
- [Cross-Reference Phase](../cross-references/overview.md) — immediately preceding phase that adds inter-document links
- [Output Management](../terminal-ui-and-progress/output-management.md) — TOC generation and file scanning
- [Per-Agent Permission Matrix](../providers/permission-matrix.md) — `hem-arch` and `hem-index` permission profiles
- [Shared Type Definitions](../terminal-ui-and-progress/shared-types.md) — `ExplorationFindings` and related types
- [Search Index Module](../search-index/search-index-module.md) — search index as a post-processing consumer that indexes generated documentation
