# Search Index Module

The `SearchIndex` class in `src/search-index.ts` provides the SQLite-backed
full-text search engine that powers Hem's documentation awareness. It is a 221-line
module with no external dependencies beyond `better-sqlite3` and Node.js crypto.

## What it does

`SearchIndex` wraps a single SQLite database with three tables and exposes
methods for indexing, searching, and mapping documentation files. All database
operations are synchronous (per the `better-sqlite3` API), which simplifies
error handling and avoids callback complexity.

The class uses a factory pattern -- construction is private, and callers use
`SearchIndex.open(dbPath, readonly?)` to obtain an instance.

See: `src/search-index.ts:59-85`

## Database schema

The schema DDL is applied idempotently on every read-write open. All three
tables use `IF NOT EXISTS`, making re-opens safe:

### doc_meta

Tracks each indexed documentation file and its content hash.

| Column | Type | Constraint | Purpose |
|---|---|---|---|
| `path` | TEXT | PRIMARY KEY | Relative path of the doc file (e.g., `authentication/overview.md`) |
| `content_hash` | TEXT | NOT NULL | SHA-256 hex digest of the file content |
| `indexed_at` | INTEGER | NOT NULL | Unix timestamp (ms) of the last index write |

The `path` primary key means each doc file has exactly one metadata row. The
`content_hash` column drives the incremental update logic -- if the hash matches,
`upsertDoc()` skips the write entirely.

### doc_fts

FTS5 virtual table for ranked full-text search.

| Column | Type | Notes |
|---|---|---|
| `path` | TEXT | Marked `UNINDEXED` -- stored but not searchable |
| `content` | TEXT | Full document content, tokenized for search |

The tokenizer configuration is `tokenize = 'porter ascii'`:

- **Porter stemmer** reduces English words to their root form (e.g., "running"
  matches "run", "authentication" matches "authenticate"). This improves recall
  for documentation search where exact word forms vary.

- **ASCII tokenizer** treats any non-ASCII byte as part of a token rather than a
  separator. This preserves identifiers containing underscores or mixed case in
  code-related documentation.

FTS5 uses BM25 as its default ranking function when results are ordered by the
implicit `rank` column. BM25 considers term frequency, inverse document
frequency, and document length, producing relevance-ordered results without
additional configuration.

### source_doc_map

Many-to-many mapping from source code files to documentation files.

| Column | Type | Constraint | Purpose |
|---|---|---|---|
| `source_path` | TEXT | NOT NULL | Relative path to a source code file |
| `doc_path` | TEXT | NOT NULL | Relative path to a documentation file |

The composite primary key `(source_path, doc_path)` prevents duplicate mappings.
An additional index `idx_sdm_doc` on `doc_path` supports efficient reverse
lookups (finding all source files covered by a given doc).

See: `src/search-index.ts:28-50`

## WAL mode and concurrency

The schema applies `PRAGMA journal_mode = WAL` on creation. Write-Ahead Logging
(WAL) changes SQLite's concurrency model:

- **One writer + multiple readers** can operate concurrently. Without WAL,
  readers block writers and vice versa.
- **Readers see a consistent snapshot** from the moment their transaction starts,
  even while the writer is modifying data.
- **Sidecar files** `.hem/search-index.db-wal` and `.hem/search-index.db-shm`
  are created alongside the database. These are cleaned up when all connections
  close via `db.close()`.

This matters for Hem because:

1. The CLI pipeline opens the index read-write to update it.
2. The MCP server opens the same file read-only to serve agent queries.
3. The orchestrator reads from the same file to select relevant docs for prompts.

All three can operate concurrently on the same database file without locking
conflicts. The `better-sqlite3` library respects WAL mode automatically; no
additional configuration is needed beyond the pragma.

SQLite auto-checkpoints after 1000 WAL pages by default. For Hem's workload
(hundreds of doc files, not thousands), this threshold is rarely reached during a
single run.

See: `src/search-index.ts:29`

## Factory method: open()

```text
static open(dbPath: string, readonly = false): SearchIndex
```

- **Read-write mode** (default): Creates the parent directory if it does not
  exist, opens the database, and applies the schema DDL.
- **Read-only mode** (`readonly = true`): Opens the database without directory
  creation or schema application. Used by the MCP server.

The `better-sqlite3` constructor accepts `{ readonly: true }` which maps to
SQLite's `SQLITE_OPEN_READONLY` flag. In read-only mode, any attempt to write
throws a `SqliteError`.

See: `src/search-index.ts:69-85`

## Incremental upsert: upsertDoc()

```text
upsertDoc(path: string, content: string): boolean
```

The core indexing method. Returns `true` if the document was actually written,
`false` if skipped due to matching hash.

Algorithm:

1. Compute SHA-256 hex digest of `content`.
2. Query `doc_meta` for the existing `content_hash` at `path`.
3. If the hash matches, return `false` (no work needed).
4. Delete any existing FTS entry for `path` (FTS5 does not support UPDATE).
5. Insert a new FTS entry with the full content.
6. Upsert `doc_meta` with the new hash and timestamp using
   `ON CONFLICT(path) DO UPDATE`.
7. Return `true`.

The delete-before-insert pattern for FTS5 is necessary because FTS5 virtual
tables do not support `UPDATE` statements on content columns. The
`ON CONFLICT ... DO UPDATE` on `doc_meta` handles both new and existing rows in
a single statement.

See: `src/search-index.ts:93-115`

## Document removal: removeDoc()

```text
removeDoc(path: string): void
```

Removes a document from all three tables: `doc_fts`, `doc_meta`, and
`source_doc_map`. Called during the deletion sweep when a previously indexed file
no longer exists on disk.

See: `src/search-index.ts:120-124`

## Full-text search: search()

```text
search(query: string, limit = 5): SearchResult[]
```

Performs a ranked keyword search over the FTS5 index.

Query sanitization:

1. Trim whitespace.
2. Lowercase the entire query.
3. Split on non-alphanumeric characters.
4. Filter out single-character tokens.
5. Join remaining words with spaces.

FTS5 treats space-separated terms as implicit AND -- every term must appear in
the document. This is intentionally stricter than OR-based search to produce
higher precision results when agents search with multiple keywords.

The query is not quoted as a phrase (which would require exact adjacency), giving
flexibility for terms to appear anywhere in the document.

Results are ordered by BM25 rank (via `ORDER BY rank`) and include a snippet
generated by FTS5's `snippet()` function with `<b>` tags for highlighting and
`...` for ellipsis.

If the query is blank or produces an FTS5 syntax error (e.g., pure punctuation),
the method returns an empty array rather than throwing.

See: `src/search-index.ts:134-168`

## Source mapping: setSourceMappings()

```text
setSourceMappings(docPath: string, sourcePaths: string[]): void
```

Replaces all source-file mappings for a given doc path. Uses a `better-sqlite3`
transaction to batch the inserts, which is significantly faster than individual
`INSERT` statements (SQLite commits per statement by default).

`INSERT OR IGNORE` handles the case where the same `(source_path, doc_path)`
pair is written twice without error.

See: `src/search-index.ts:175-186`

## Reverse lookup: getDocsForSource()

```text
getDocsForSource(sourcePath: string): string[]
```

Returns all documentation paths that cover a given source file. This powers the
`get_docs_for_source` MCP tool and supports targeted regeneration decisions.

See: `src/search-index.ts:191-198`

## Hash retrieval: getAllHashes()

```text
getAllHashes(): Map<string, string>
```

Returns a map of all indexed paths to their content hashes. Used during the
deletion sweep to identify paths that no longer exist on disk.

This method reads every row from `doc_meta` into memory. For typical Hem usage
(up to a few hundred doc files), this is fast and memory-efficient. For very
large doc sets (thousands of files), this could become a bottleneck -- see
[Troubleshooting](troubleshooting.md#performance-with-large-doc-sets).

See: `src/search-index.ts:204-209`

## SearchResult interface

```text
interface SearchResult {
  path: string;
  snippet: string;
}
```

The `path` is the relative doc path as stored in the index. The `snippet` is an
FTS5-generated excerpt with `<b>` tags marking matching terms and `...` for
context ellipsis (up to 24 tokens of context).

See: `src/search-index.ts:54-57`

## Hashing helper

The private `sha256()` function uses Node.js `crypto.createHash` with UTF-8
encoding. SHA-256 was chosen over faster non-cryptographic hashes because:

- It is available in Node.js without additional dependencies.
- Collision probability is negligible for content-change detection.
- The hash is computed once per file per index update, so speed is not a
  bottleneck.

See: `src/search-index.ts:219-221`

## Related documentation

- [Overview](overview.md) -- architecture context and integration surfaces
- [MCP Server](mcp-server.md) -- how agents access the index via MCP tools
- [Pipeline Integration](pipeline-integration.md) -- how the CLI populates and queries the index
- [Troubleshooting](troubleshooting.md) -- debugging and performance guidance
- [OpenCode Provider](../providers/opencode-provider.md) -- registers the `hem-search` MCP tool that queries this index
- [Provider Troubleshooting](../providers/troubleshooting.md#search-tool-not-available) -- debugging `hem-search` MCP tool availability
- [CLI Entry Point](../cli-and-pipeline/overview.md) -- pipeline phase that invokes index population after documentation generation
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- post-processing that may rename/delete docs requiring index updates
- [Index Agent](../post-processing/index-agent.md) -- final LLM-powered step that reads documentation after the index is built
- [Changelog Management](../incremental-generation/changelog-management.md) -- incremental generation that determines which docs need re-indexing
