# Pipeline Integration

The search index is woven into the Hem CLI pipeline at three integration points:
the update pipeline that populates the index, the source-doc mapping builder,
and the orchestrator that queries the index during generation.

## Where the index fits in the pipeline

The CLI pipeline (in `src/index.ts`) opens the search index and updates it at
two points:

1. **Before generation** -- index any existing `.md` files in the destination
   directory so agents can discover prior documentation.
2. **After generation** -- re-index newly written docs and build source-to-doc
   mappings so the next run starts with a current index.

```text
Pipeline flow:
  ... grouping phase ...
  -> SearchIndex.open(searchDbPath)          [index.ts:734]
  -> updateSearchIndex()                     [index.ts:735]  (pre-generation)
  -> generation phase (agents run)
  -> updateSearchIndex()                     [index.ts:803]  (post-generation)
  -> buildSourceDocMappings()                [index.ts:804]
  -> organization phase
  -> searchIndex.close()
```

The index is opened once in read-write mode and kept open for the entire
generation and post-processing lifecycle. The MCP server and orchestrator read
from the same database file concurrently via SQLite WAL mode.

See: `src/index.ts:730-735`, `src/index.ts:800-804`

## Update algorithm

The `updateSearchIndex()` function at `src/index.ts:221-288` implements a
three-stage update:

### Stage 1: File discovery

Globs all `**/*.md` files in the destination directory using `fast-glob`. If the
directory does not exist or contains no Markdown files, the function returns
immediately.

### Stage 2: Selective indexing

Two strategies are attempted, in order of preference:

**Git-diff fast path:**

1. Run `git -C <dest> diff --name-only HEAD -- *.md` to get files changed since
   the last commit.
2. If the result is a strict subset of all `.md` files, filter to only those
   changed files.
3. This avoids reading and hashing unchanged files, which is significant for
   large doc sets on incremental runs.

**Full hash scan (fallback):**

1. If git is unavailable, has no HEAD (initial commit), or the diff returns all
   files, fall through to processing every `.md` file.
2. `upsertDoc()` computes the SHA-256 hash and skips files whose hash matches
   the stored value, so unchanged files incur only a hash comparison cost.

For each file in the selected set, the function reads its content and calls
`upsertDoc()`. Unreadable files are silently skipped.

### Stage 3: Deletion sweep

Iterates over all paths in the index (via `getAllHashes()`) and removes any that
no longer exist on disk. This handles files that were deleted between runs.

### Logging

When verbose mode is enabled, the function logs a summary line:

```text
[search-index] Updated: 3 indexed, 42 unchanged, 1 removed (git-diff fast path)
```

The `(git-diff fast path)` or `(full hash scan)` suffix indicates which strategy
was used.

See: `src/index.ts:221-288`

## Source-doc mappings

The `buildSourceDocMappings()` function at `src/index.ts:299-322` creates
many-to-many mappings between source code files and documentation files. These
mappings power the `get_docs_for_source` MCP tool.

### Heuristic matching algorithm

The mapping is best-effort, based on path segment overlap:

1. For each file group, collect a set of significant path segments:
    - The group ID itself.
    - The group ID split on `-`, `_`, and `/` (segments longer than 2 chars).
    - All path segments from the group's source file paths (segments longer than
      2 chars).

2. For each documentation file, split its path (minus `.md` extension) into
   segments.

3. If any doc segment matches any group segment, the doc is considered to cover
   that group.

4. All source files in the group are then mapped to all matching docs via
   `setSourceMappings()`.

### Limitations

This heuristic works well when documentation directory names align with source
directory names or group IDs (e.g., a group `authentication` matches docs in
`authentication/`). It may miss mappings when naming conventions diverge
significantly, or produce false positives when common segments like `utils` or
`index` match across unrelated groups.

The mapping is rebuilt from scratch on every run (the `setSourceMappings()`
method deletes existing mappings before inserting new ones), so stale mappings
from previous runs do not accumulate.

See: `src/index.ts:299-322`

## Orchestrator usage

The orchestrator (`src/orchestrator.ts`) uses the search index to select relevant
existing documentation for each group's agent prompt. This determines which
existing docs are injected as context when an agent generates documentation for a
group.

### queryRelevantDocsFromIndex()

At `src/orchestrator.ts:472-504`, this function:

1. Builds a search query from the group's label, ID, and exploration findings
   (via `buildGroupSearchQuery()`).
2. Calls `index.search(query, MAX_RELEVANT_DOCS)` to get the top-ranked results.
3. Reads each result file from disk, truncating content to `MAX_DOC_CONTENT_CHARS_INDEX`
   characters to keep prompt sizes manageable.
4. Returns all non-top-ranked indexed paths as `mentionedPaths` -- these are
   paths the agent knows exist but does not receive as full content.

The `mentionedPaths` list is constructed from `index.getAllHashes().keys()`,
filtered to exclude the top results. This gives agents awareness of the full doc
inventory without consuming context on irrelevant pages.

### resolveRelevantDocs()

At `src/orchestrator.ts:511-525`, this function provides a fallback path:

- **When a search index is available:** delegates to `queryRelevantDocsFromIndex()`.
- **When no search index exists:** falls back to `filterRelevantDocs()`, an
  in-memory approach that filters the full list of existing docs by keyword
  overlap.

The fallback ensures Hem works even if the search index is unavailable (e.g.,
first run before any docs exist, or if the database file is corrupted).

### Search query construction

`buildGroupSearchQuery()` at `src/orchestrator.ts:448-463` concatenates:

- The group label (e.g., "Authentication and Session Management").
- The group ID (e.g., "authentication-session").
- The first 200 characters of the exploration findings text (if available).

These are joined with spaces and passed to `index.search()`, which tokenizes
them into individual words with the porter stemmer. This typically produces a
broad query that matches docs covering related topics.

See: `src/orchestrator.ts:448-504`

## Provider configuration

The search database path flows from the CLI to the provider configuration:

1. `src/index.ts:690` constructs the path: `join(hemDir, "search-index.db")`.
2. The path is passed as `searchDbPath` in the `createProvider()` options.
3. `src/providers/opencode.ts:277` reads `this._config.searchDbPath`.
4. If set, the MCP server is registered in the OpenCode config (lines 292-298).

This conditional registration means the `hem-search` MCP server only runs when
the pipeline has a valid search database path. On the first run of a fresh
project, the database file will not exist until `SearchIndex.open()` creates it.

See: [MCP Server - Registration in OpenCode](mcp-server.md#registration-in-opencode)

## Timing considerations

The search index is updated synchronously in the pipeline (not in a background
thread). This means:

- **Pre-generation update** completes before any agent sessions start. Agents
  always see the current state of existing docs.
- **Post-generation update** completes before the organization phase starts.
  The organization agent benefits from the freshly indexed docs.
- **During generation**, the index is not updated. Agents writing new docs will
  not see each other's output in the search index until the post-generation
  update. However, agents can still search the pre-generation index for docs
  that existed before this run.

For cross-references to docs being written concurrently by other agents, the
[broadcast MCP server](../inter-agent-communication/broadcast-mcp-server.md)
and [message routing](../inter-agent-communication/message-routing.md) provide
real-time coordination.

## Related documentation

- [Overview](overview.md) -- architecture context and all three integration surfaces
- [Search Index Module](search-index-module.md) -- the `SearchIndex` class API
- [MCP Server](mcp-server.md) -- how agents access the index via MCP tools
- [Troubleshooting](troubleshooting.md) -- debugging pipeline and orchestrator issues
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- overall pipeline flow
- [Orchestrator](../cli-and-pipeline/orchestrator.md) -- orchestrator architecture
  including relevance scoring that falls back to in-memory filtering when the
  search index is unavailable
- [OpenCode Provider](../providers/opencode-provider.md) -- provider configuration
- [Incremental Generation](../incremental-generation/overview.md) -- how
  incremental runs interact with the search index's pre/post-generation updates
- [Output Management](../terminal-ui-and-progress/output-management.md) --
  `scanDocFiles()` used during post-generation index updates
