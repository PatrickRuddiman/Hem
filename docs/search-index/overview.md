# Search Index and MCP Server

The search index gives Hem agents fast, ranked access to previously generated
documentation. It enables agents to discover existing coverage before writing,
avoid duplication, and cross-reference related pages -- all without loading every
`.md` file into the LLM context window. Agents access the index through the [`hem-search` MCP server](./mcp-server.md), while the [CLI pipeline](../cli-and-pipeline/overview.md) manages index updates.

## What the search index provides

| Capability | How it works |
|---|---|
| Full-text keyword search | SQLite FTS5 virtual table with BM25 ranking and porter stemmer |
| Incremental updates | SHA-256 hash comparison skips re-indexing unchanged files |
| Git-diff fast path | Only re-indexes files that changed since `HEAD` when git is available |
| Source-to-doc mapping | Many-to-many table linking source code files to the docs that cover them |
| Read-only MCP access | A separate stdio MCP server lets agents query the index without write access |

The index is stored at `.hem/search-index.db` alongside the grouping cache. It
is created on the first run and updated incrementally on subsequent runs.

## Why a dedicated search index

Without the index, every agent session would need to receive the full text of all
existing documentation in its prompt. For large projects with dozens or hundreds
of doc pages, this quickly exceeds context limits and wastes tokens on irrelevant
content.

The search index solves this by:

1. **Reducing context size.** The orchestrator queries the index with keywords
   derived from the current group's label, ID, and exploration findings, then
   injects only the top-ranked results into the agent prompt.

2. **Enabling agent self-service.** The MCP server exposes `search_docs` and
   `get_docs_for_source` tools that agents can call during generation to
   discover related pages on the fly.

3. **Supporting incremental runs.** The hash-based upsert and deletion sweep
   ensure the index stays in sync with the docs on disk, even when files are
   added, modified, or removed between runs.

## Architecture

The search index has three integration surfaces:

```mermaid
flowchart LR
    subgraph Pipeline["CLI Pipeline (index.ts)"]
        A[updateSearchIndex] --> B[SearchIndex R/W]
        C[buildSourceDocMappings] --> B
    end

    subgraph Orchestrator["orchestrator.ts"]
        D[queryRelevantDocsFromIndex] --> B
        E[resolveRelevantDocs] --> D
    end

    subgraph MCP["search-mcp.ts"]
        F[search_docs tool] --> G[SearchIndex R/O]
        H[get_docs_for_source tool] --> G
    end

    B --- |".hem/search-index.db"| G
```

1. **Pipeline integration** -- the CLI opens the index read-write, populates it
   before and after the generation phase, and builds source-doc mappings.
   See: [Pipeline Integration](pipeline-integration.md)

2. **Orchestrator integration** -- `resolveRelevantDocs()` queries the index to
   select relevant existing docs for each group's agent prompt.
   See: [Pipeline Integration](pipeline-integration.md#orchestrator-usage)

3. **MCP server** -- a standalone stdio process that opens the index read-only
   and exposes two tools to agents via the MCP protocol.
   See: [MCP Server](mcp-server.md)

## Database schema

The SQLite database contains three tables:

| Table | Purpose |
|---|---|
| `doc_meta` | Tracks each indexed doc path and its SHA-256 content hash for incremental update decisions |
| `doc_fts` | FTS5 virtual table storing doc paths and content for ranked keyword search |
| `source_doc_map` | Many-to-many mapping from source code file paths to documentation file paths |

WAL journal mode is enabled on creation (`PRAGMA journal_mode = WAL`), which
allows one writer and multiple concurrent readers. This is critical because the
pipeline writes to the index while the MCP server and orchestrator read from it.

See: [Search Index Module](search-index-module.md#database-schema) for full DDL
and column-level details.

## Dual-mode database access

The index is accessed in two modes from the same SQLite file:

```mermaid
sequenceDiagram
    participant CLI as CLI Pipeline (R/W)
    participant DB as .hem/search-index.db
    participant MCP as MCP Server (R/O)
    participant Orch as Orchestrator (R/O)

    CLI->>DB: SearchIndex.open(dbPath, readonly=false)
    Note over CLI,DB: Applies schema DDL, enables WAL

    CLI->>DB: upsertDoc(), removeDoc()
    Note over CLI,DB: Pre-generation index update

    par Concurrent reads during generation
        MCP->>DB: SearchIndex.open(dbPath, readonly=true)
        MCP->>DB: search(), getDocsForSource()
        Orch->>DB: search(), getAllHashes()
    end

    CLI->>DB: upsertDoc(), setSourceMappings()
    Note over CLI,DB: Post-generation index update

    CLI->>DB: close()
    MCP->>DB: close()
```

SQLite WAL mode makes this safe: the writer in the CLI pipeline never blocks the
readers in the MCP server or orchestrator. The WAL creates `-wal` and `-shm`
sidecar files next to the database; these are cleaned up when all connections
close.

See: [Search Index Module](search-index-module.md#wal-mode-and-concurrency) for
WAL operational details.

## Search index update pipeline

The update pipeline runs twice per Hem execution -- once before generation (to
index existing docs) and once after (to index newly written docs):

```mermaid
flowchart TD
    A[Start updateSearchIndex] --> B{Glob *.md files}
    B -->|No files| Z[Return early]
    B -->|Files found| C{git diff --name-only HEAD}
    C -->|Success & subset| D[Filter to changed files only]
    C -->|Failure or full set| E[Use all files]
    D --> F[For each file: read + upsertDoc]
    E --> F
    F --> G{SHA-256 hash matches?}
    G -->|Yes| H[Skip - no write]
    G -->|No| I[Delete stale FTS entry + re-insert]
    H --> J[Deletion sweep]
    I --> J
    J --> K[For each indexed path not on disk]
    K --> L[removeDoc]
    L --> M[Log stats]
```

The git-diff fast path avoids reading and hashing files that have not changed
since `HEAD`. When git is unavailable or the diff returns the full set of files,
the pipeline falls back to a full hash scan where `upsertDoc()` skips files
whose hash has not changed.

See: [Pipeline Integration](pipeline-integration.md#update-algorithm) for the
detailed algorithm.

## MCP tool registration wiring

The MCP server is conditionally registered in the OpenCode configuration when a
search DB path is available:

```mermaid
sequenceDiagram
    participant CLI as CLI Pipeline
    participant Prov as OpenCode Provider
    participant OC as OpenCode Runtime
    participant MCP as search-mcp.ts

    CLI->>Prov: createProvider({ searchDbPath })
    Prov->>Prov: Conditionally add "hem-search" to config.mcp

    alt searchDbPath is set
        Prov->>OC: config.mcp["hem-search"] = { type: "local", command: [..., dbPath] }
        OC->>MCP: Spawn child process via stdio
        MCP->>MCP: SearchIndex.open(dbPath, readonly=true)
        MCP->>MCP: Register search_docs + get_docs_for_source tools
        MCP-->>OC: Tools available as hem-search_search_docs, hem-search_get_docs_for_source
    else searchDbPath not set
        Note over Prov,OC: MCP server not registered, agents have no search tools
    end
```

OpenCode prefixes tool names with the MCP server name, so `search_docs` becomes
`hem-search_search_docs` in agent tool calls. This follows the same pattern as
the [broadcast MCP server](../inter-agent-communication/broadcast-mcp-server.md).

See: [MCP Server](mcp-server.md#registration-in-opencode) for configuration
details.

## Source files

| File | Role |
|---|---|
| `src/search-index.ts` | `SearchIndex` class -- SQLite schema, upsert, search, source mappings |
| `src/search-mcp.ts` | MCP server -- stdio transport, tool registration, read-only access |
| `src/index.ts` (lines 221-322) | Pipeline integration -- `updateSearchIndex()`, `buildSourceDocMappings()` |
| `src/orchestrator.ts` (lines 472-525) | Orchestrator integration -- `queryRelevantDocsFromIndex()`, `resolveRelevantDocs()` |
| `src/providers/opencode.ts` (lines 292-298) | MCP server registration in OpenCode config |

## Related documentation

- [Search Index Module](search-index-module.md) -- class API, schema DDL, hashing, FTS5 details
- [MCP Server](mcp-server.md) -- tool definitions, input validation, transport
- [Pipeline Integration](pipeline-integration.md) -- update algorithm, source mappings, orchestrator usage
- [Troubleshooting](troubleshooting.md) -- debugging, performance, common issues
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- where index updates fit in the overall pipeline
- [CLI Integration Reference](../cli-and-pipeline/integration-reference.md) -- better-sqlite3 and Git CLI usage in the CLI layer
- [Provider Contract](../agent-base-and-lifecycle/provider-contract.md#how-searchdbpath-enables-the-search-mcp-tool) -- how `searchDbPath` enables the MCP tool
- [Incremental Generation](../incremental-generation/overview.md) -- SHA-256 hash comparison pattern shared with the changelog system
- [OpenCode Provider](../providers/opencode-provider.md) -- provider configuration including MCP registration
- [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md) -- the other MCP server following the same pattern
- [Exploration and Documentation](../exploration-and-documentation/overview.md) -- how agents use search results during generation
