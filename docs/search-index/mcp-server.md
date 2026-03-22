# Search MCP Server

The search MCP server (`src/search-mcp.ts`) is a standalone stdio-based process
that exposes the Hem documentation search index to LLM agents via the Model
Context Protocol. It opens the SQLite database in read-only mode and registers
two tools that agents can call during documentation generation.

## What it does

The server provides agents with two capabilities:

1. **Keyword search** (`search_docs`) -- find existing documentation by topic or
   keyword, ranked by BM25 relevance.
2. **Reverse source lookup** (`get_docs_for_source`) -- find which documentation
   files cover a given source code file.

These tools enable agents to discover existing coverage before writing new docs,
check for duplication, and create accurate cross-references to related pages.

See: `src/search-mcp.ts`

## Why a separate MCP process

The search MCP server follows the same architectural pattern as the
[broadcast MCP server](../inter-agent-communication/broadcast-mcp-server.md):
a minimal child process managed by the OpenCode runtime.

The key reasons for this design:

1. **Read-only isolation.** The MCP server opens the database with
   `readonly = true`, preventing any accidental writes from agent tool calls.
   SQLite enforces this at the connection level.

2. **Concurrent access.** SQLite WAL mode allows the read-only MCP server to
   query the database while the CLI pipeline writes to it. Multiple agent
   sessions can call the MCP tools simultaneously without blocking.

3. **Lifecycle management.** OpenCode manages local MCP server processes
   automatically -- starting them when the configuration is loaded and restarting
   them if they crash. The search server needs no custom lifecycle code.

## Tools

### search_docs

Searches existing documentation files by keyword and returns the most relevant
results with short snippets.

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `query` | string | yes | -- | Search terms: keywords, phrases, or topic names |
| `limit` | integer | no | 5 | Maximum results to return (1-20) |

**Example call:**

```json
{
  "query": "authentication session token",
  "limit": 5
}
```

**Example response:**

```json
{
  "results": [
    {
      "path": "authentication/overview.md",
      "snippet": "...handles <b>session</b> <b>token</b> validation during <b>authentication</b>..."
    }
  ]
}
```

The response wraps results in a `{ results: [...] }` object. Each result
includes the relative doc path and an FTS5-generated snippet with `<b>` tags
highlighting matching terms.

Agents are instructed (via the tool description) to use this tool before creating
or updating a doc to find existing coverage.

See: `src/search-mcp.ts:38-63`

### get_docs_for_source

Finds documentation files that cover a given source code file using the
source-to-doc mapping table.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `source_path` | string | yes | Relative path to the source file (e.g., `src/auth/login.ts`) |

**Example call:**

```json
{
  "source_path": "src/auth/login.ts"
}
```

**Example response:**

```json
{
  "doc_paths": [
    "authentication/overview.md",
    "authentication/integration-reference.md"
  ]
}
```

Returns an array of documentation paths. An empty array means no docs have been
mapped to that source file. Mappings are populated by `buildSourceDocMappings()`
in the pipeline -- see [Pipeline Integration](pipeline-integration.md#source-doc-mappings).

See: `src/search-mcp.ts:65-85`

## Input validation

Both tools validate input using `zod/v4` schemas passed directly to the MCP
SDK's `registerTool` method:

- `query` is validated as `z.string()`.
- `limit` is validated as `z.number().int().min(1).max(20).optional()`.
- `source_path` is validated as `z.string()`.

Invalid inputs produce MCP protocol errors before reaching the search index
logic. The `.describe()` annotations on each schema field are surfaced to agents
as parameter documentation.

See: `src/search-mcp.ts:44-52`, `src/search-mcp.ts:71-73`

## Registration in OpenCode

The MCP server is conditionally registered in the OpenCode provider
configuration. The provider checks whether `searchDbPath` is set and, if so,
adds the server to the `config.mcp` object:

```text
"hem-search": {
  "type": "local",
  "command": ["node", "dist/search-mcp.js", searchDbPath],
  "enabled": true
}
```

The `searchDbPath` variable points to `.hem/search-index.db` and is constructed
in the CLI pipeline at `src/index.ts:690`. It is passed through the provider
creation options.

When `searchDbPath` is not set (e.g., if the search index feature is disabled or
the path cannot be resolved), the `hem-search` entry is omitted from the MCP
configuration entirely. Agents in that case have no search tools available and
the orchestrator falls back to the in-memory doc filtering approach.

See: `src/providers/opencode.ts:292-298`

### Tool name prefixing

OpenCode prefixes MCP tool names with the server name and an underscore. The
tools registered as `search_docs` and `get_docs_for_source` become:

- `hem-search_search_docs`
- `hem-search_get_docs_for_source`

These are the tool names that appear in agent tool calls and SSE events.

## Stdio transport and logging

The server uses `StdioServerTransport` from the MCP SDK:

- **stdout** is reserved exclusively for JSON-RPC MCP protocol messages. Writing
  anything else to stdout would corrupt the transport.
- **stderr** is used for all logging. The server logs:
    - `[hem-search] MCP server running on stdio` on successful startup.
    - `[hem-search] Fatal: <error>` on unrecoverable errors before exit.

The `console.error` calls go to stderr by default in Node.js. The server never
uses `console.log`, which would write to stdout.

See: `src/search-mcp.ts:87-96`

## CLI argument

The server receives the SQLite database path as its first command-line argument:

```text
node dist/search-mcp.js /path/to/.hem/search-index.db
```

If the argument is missing, the server logs a usage message to stderr and exits
with code 1. This prevents silent failures when the MCP configuration is
misconfigured.

See: `src/search-mcp.ts:25-29`

## Crash behavior and recovery

If the MCP server process crashes:

- **OpenCode restarts it automatically.** Local MCP servers are managed by the
  OpenCode runtime, which monitors child processes and restarts them on
  unexpected exit.
- **Agents see a tool error.** If a tool call arrives while the server is
  restarting, the agent receives a protocol error. Most LLM agents retry tool
  calls on transient errors.
- **No state is lost.** The MCP server holds no mutable state -- it only reads
  from the SQLite database. A restart simply re-opens the database file.

The fatal error handler at `src/search-mcp.ts:93-96` logs to stderr and exits
with code 1, triggering the OpenCode restart mechanism.

## Dependencies

| Package | Version | Purpose |
|---|---|---|
| `@modelcontextprotocol/sdk` | -- | MCP server framework and stdio transport |
| `zod/v4` | -- | Input schema validation for tool parameters |
| `./search-index.js` | local | `SearchIndex` class for database access |

The server imports `SearchIndex` from the compiled sibling module. It does not
depend on any other Hem modules, keeping it self-contained.

## Related documentation

- [Overview](overview.md) -- architecture context and integration surfaces
- [Search Index Module](search-index-module.md) -- the `SearchIndex` class API
- [Pipeline Integration](pipeline-integration.md) -- how the index is populated
- [Troubleshooting](troubleshooting.md) -- debugging MCP server issues
- [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md) -- the other MCP server following the same pattern
- [OpenCode Provider](../providers/opencode-provider.md) -- provider configuration where the MCP server is registered
- [Provider Abstraction Layer](../providers/overview.md) -- how MCP servers are
  configured in the provider creation options
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- where the search
  index database path is set (step 10b) and used throughout the pipeline
- [Cross-Reference Linking](../cross-references/overview.md) -- the cross-reference
  phase whose agents use `search_docs` to discover existing coverage
- [Exploration & Documentation](../exploration-and-documentation/overview.md) --
  the documentation agents that use these tools to find related pages
