# Troubleshooting

Operational guidance for diagnosing and resolving issues with the search index
and MCP server.

## Common issues

### Search returns no results

**Symptoms:** `search_docs` returns an empty `results` array for queries that
should match existing docs.

**Possible causes:**

1. **Index not populated yet.** On the first run, the index is empty until
   `updateSearchIndex()` completes. If agents start querying before the
   pre-generation update finishes, they will see no results.

2. **Query too specific.** FTS5 with implicit AND requires every word to appear
   in the document. A query like `"authentication session token refresh"` only
   matches docs containing all four words. Try fewer, broader terms.

3. **Single-character tokens filtered.** The search sanitizer discards tokens
   with one character. A query like `"A B C"` produces an empty safe query.

4. **Non-alphanumeric query.** Queries containing only punctuation or special
   characters are sanitized to an empty string and return no results.

**Resolution:** Check that the index has been populated by looking for the
`.hem/search-index.db` file. Verify it has content by checking the file size
(an empty schema-only database is approximately 12-16 KB). Simplify the search
query to fewer keywords.

### MCP server fails to start

**Symptoms:** Agents do not have `hem-search_search_docs` or
`hem-search_get_docs_for_source` tools available.

**Possible causes:**

1. **Missing database file.** The MCP server requires the database file to exist
   at the path passed as the CLI argument. If the path is wrong or the file has
   not been created yet, the `better-sqlite3` constructor throws.

2. **Missing CLI argument.** If `searchDbPath` is not set in the provider
   configuration, the MCP server entry is omitted entirely from the OpenCode
   config. Check `src/providers/opencode.ts:292-298`.

3. **Compiled file missing.** The MCP server runs from `dist/search-mcp.js`. If
   the TypeScript compilation is incomplete, the file may not exist.

**Resolution:** Check stderr output for `[hem-search]` messages. The startup
message `[hem-search] MCP server running on stdio` confirms successful launch.
A `[hem-search] Fatal: ...` message indicates the failure reason.

### Database locked errors

**Symptoms:** `SQLITE_BUSY` errors in the CLI pipeline or MCP server.

**Possible causes:**

WAL mode allows concurrent readers and a single writer. Lock contention occurs
only when two processes attempt to write simultaneously, which should not happen
in normal Hem operation (only the CLI pipeline writes).

However, if a previous Hem run crashed without closing the database:

1. **Stale WAL files.** The `-wal` and `-shm` files may contain uncommitted data.
   SQLite normally recovers automatically on the next open, but this can briefly
   block.

2. **External tool accessing the database.** If another process (e.g., a SQLite
   CLI session or database browser) holds a write lock, the pipeline will block
   until the `better-sqlite3` timeout expires (default 5000 ms).

**Resolution:** Close any external database connections. If the issue persists,
delete the `.hem/search-index.db-wal` and `.hem/search-index.db-shm` files
(the index will be rebuilt from scratch on the next run). As a last resort,
delete `.hem/search-index.db` entirely -- it is fully regenerated each run.

### Source-doc mappings are inaccurate

**Symptoms:** `get_docs_for_source` returns unrelated docs or misses relevant
ones.

**Cause:** The mapping heuristic in `buildSourceDocMappings()` uses path segment
overlap. Common segments like `utils`, `index`, or `types` may produce false
positives across unrelated groups. Conversely, docs with very different naming
from their source files will not match.

**Resolution:** This is a known limitation of the best-effort heuristic. The
mappings are rebuilt from scratch on every run, so they will not accumulate stale
entries. For agent queries, `search_docs` typically produces more reliable
results than `get_docs_for_source` for finding related documentation.

See: [Pipeline Integration - Source-doc mappings](pipeline-integration.md#source-doc-mappings)

## Performance considerations

### Performance with large doc sets

The `getAllHashes()` method reads every row from `doc_meta` into a JavaScript
`Map`. For typical Hem usage (up to a few hundred documentation files), this is
fast -- a few milliseconds at most.

For very large documentation sets (thousands of files), two areas may become
noticeable:

1. **Memory usage.** Each entry consumes approximately 200 bytes (path + 64-char
   hex hash + Map overhead). At 10,000 files, this is roughly 2 MB -- unlikely
   to be a problem.

2. **Deletion sweep time.** The sweep iterates the full hash map and checks a
   `Set` for each entry. This is O(n) and fast, but the preceding `getAllHashes()`
   query fetches all rows from SQLite sequentially.

If performance becomes an issue, a potential optimization would be to query only
paths (not hashes) during the deletion sweep, or to use a `SELECT path FROM
doc_meta WHERE path NOT IN (...)` approach. This is not currently implemented
because the existing approach is fast enough for all known use cases.

### Git-diff fast path performance

The git-diff fast path avoids reading and hashing files that have not changed
since HEAD. On a destination directory with 200 files where only 5 changed, this
reduces file I/O from 200 reads + 200 hashes to 5 reads + 5 hashes.

The fast path is only used when the git diff returns a strict subset of all
`.md` files. If the diff returns all files (e.g., on a fresh branch or after a
large commit), the full hash scan runs instead. The hash scan is still
incremental -- `upsertDoc()` skips files whose content hash matches.

### FTS5 index size

The FTS5 virtual table stores tokenized content alongside the original text.
This roughly doubles the storage footprint compared to storing content alone.
For a documentation set totaling 1 MB of Markdown, expect the database file to
be approximately 2-3 MB.

SQLite FTS5 auto-manages its internal b-tree structure and does not require
manual optimization (like `OPTIMIZE` or `REBUILD`) for Hem's workload.

## Debugging

### Inspecting the database

The search index database can be opened directly with the `sqlite3` CLI:

```sh
sqlite3 .hem/search-index.db
```

Useful queries:

```sql
-- Count indexed documents
SELECT count(*) FROM doc_meta;

-- List all indexed paths
SELECT path FROM doc_meta ORDER BY path;

-- Search for a term (raw FTS5 query)
SELECT path, snippet(doc_fts, 1, '<b>', '</b>', '...', 24)
FROM doc_fts WHERE doc_fts MATCH 'authentication'
ORDER BY rank LIMIT 5;

-- Check source-doc mappings for a source file
SELECT doc_path FROM source_doc_map WHERE source_path = 'src/auth.ts';

-- Find all source files mapped to a doc
SELECT source_path FROM source_doc_map WHERE doc_path = 'authentication/overview.md';
```

### Verbose logging

Run Hem with `--verbose` to see search index update statistics:

```text
[search-index] Updated: 3 indexed, 42 unchanged, 1 removed (git-diff fast path)
```

This tells you:
- How many files were actually re-indexed (content changed).
- How many were skipped (hash matched).
- How many stale entries were removed.
- Which update strategy was used.

### MCP server stderr

The MCP server logs to stderr with the `[hem-search]` prefix. In the OpenCode
runtime, these messages appear in the server's stderr stream. Look for:

- `[hem-search] MCP server running on stdio` -- successful startup.
- `[hem-search] Usage: ...` -- database path argument was missing.
- `[hem-search] Fatal: ...` -- unrecoverable error with details.

### Resetting the index

To force a complete rebuild of the search index:

```sh
rm -f .hem/search-index.db .hem/search-index.db-wal .hem/search-index.db-shm
```

The next Hem run will recreate the database and index all existing documentation
from scratch. No data is lost because the index is derived entirely from the
`.md` files on disk.

## Related documentation

- [Overview](overview.md) -- architecture context
- [Search Index Module](search-index-module.md) -- class API and schema details
- [MCP Server](mcp-server.md) -- MCP server tool definitions and transport
- [Pipeline Integration](pipeline-integration.md) -- update algorithm and orchestrator usage
- [CLI Troubleshooting](../cli-and-pipeline/troubleshooting.md) -- general CLI pipeline issues
- [Provider Troubleshooting](../providers/troubleshooting.md) -- MCP server registration issues
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- where the search
  index is created and populated in the pipeline sequence
- [Authentication Troubleshooting](../authentication/troubleshooting.md) --
  `AuthExpiredError` that can cause agent sessions to fail while querying the index
- [Cross-Reference Linking](../cross-references/overview.md) -- the cross-reference
  phase whose agents rely on search results for discovering existing coverage
