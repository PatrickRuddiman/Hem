# LLM Grouping Agent

## What it does

The `GroupingAgent` class (`src/agents/grouping-agent.ts`) uses an OpenCode LLM
session to analyze source files and produce semantically meaningful documentation
groups. It reads file contents, extracts import dependency graphs, constructs a
structured prompt, sends it to an LLM, and maps the response back to validated
[`FileGroup[]`](./shared-types.md#filegroup) objects.

For projects with more than 200 files, the agent automatically switches to a
**chunked grouping** pipeline that splits files into batches, runs parallel LLM
sessions, and merges the results. See [Chunked grouping pipeline](#chunked-grouping-pipeline)
for details.

## Why it exists

Heuristic grouping (see [heuristic grouping](./heuristic-grouping.md)) works
well for codebases that follow standard naming conventions. However, many
codebases have non-standard structures, cross-cutting concerns, or files whose
relationships are only apparent from reading the code. The LLM-based grouping
agent understands code semantics -- it can recognize that two files in different
directories are part of the same feature based on their imports, content, and
naming.

Unlike [heuristic grouping](./heuristic-grouping.md), the LLM agent allows a
single file to appear in **multiple groups** when it is central to multiple
features. The prompt explicitly instructs the LLM: "Files MAY appear in multiple
groups when they are central to multiple features"
(`src/agents/grouping-agent.ts:500`). This multi-assignment model produces
richer cross-references in the generated documentation, at the cost of potential
redundancy that the downstream
[organization agent](../inter-agent-communication/organization-agent.md)
resolves during post-processing.

## How it works

### Single-prompt vs. chunked pipeline

The agent selects its execution strategy based on file count:

| File count | Strategy | Sessions | Defined at |
|------------|----------|----------|------------|
| 1--200 | Single prompt | 1 LLM session | `src/agents/grouping-agent.ts:149-186` |
| 201+ | Chunked (batched + parallel + merge) | N parallel sessions | `src/agents/grouping-agent.ts:140-148` |

The threshold is the exported constant `GROUPING_CHUNK_THRESHOLD = 200`
(`src/agents/grouping-agent.ts:55`). The per-chunk target is
`FILES_PER_CHUNK = 100` (`src/agents/grouping-agent.ts:62`), chosen so each
batch stays well within typical 128K--200K token context windows (~100 files
x 40 lines each = ~4,000 lines of context).

### Full pipeline (single-prompt path)

```mermaid
sequenceDiagram
    participant CLI as src/index.ts
    participant GA as GroupingAgent
    participant FS as Node.js fs
    participant SDK as OpenCode SDK
    participant LLM as LLM Service

    CLI->>GA: run(files, verbose, cacheDir)
    GA->>GA: computeFilesHash(files)
    alt Cache hit
        GA->>FS: loadGroupingCache(cacheDir)
        FS-->>GA: cached GroupingResult[]
        GA->>GA: mapToFileGroups() -- validate against known files
        GA-->>CLI: FileGroup[] (fast path)
    end
    GA->>FS: readFiles() -- sequential reads
    FS-->>GA: file contents
    GA->>GA: analyzeImports() -- regex-based
    GA->>GA: buildPrompt() -- file summaries + deps
    GA->>SDK: createSession(title)
    SDK-->>GA: sessionId
    GA->>SDK: provider.prompt(sessionId, prompt, {agent: "hem-group"})
    SDK->>LLM: Send prompt
    LLM-->>SDK: JSON response
    SDK-->>GA: response text
    GA->>GA: parseResponse() -- JSON extraction + validation
    GA->>GA: saveGroupingCache(cacheDir) -- best-effort
    GA->>GA: mapToFileGroups() -- hallucination guard
    GA-->>CLI: FileGroup[] or null
```

### Step 0: Cache check (fast path)

Before any file I/O, the agent computes a **SHA-256 hash** of the file list
and checks for a cached result. If the cache file exists, its hash matches,
and the cached groups still resolve to valid `FileGroup[]`, the LLM call is
skipped entirely.

See [Grouping result cache](#grouping-result-cache) for full cache mechanics.

### Step 1: Read file contents

`GroupingAgent.readFiles()` at `src/agents/grouping-agent.ts:363-386` reads every
discovered file sequentially using `fs.readFile()` with UTF-8 encoding.

**Performance impact for large codebases**: The current implementation uses a
sequential `for-of` loop, meaning files are read one at a time. For a codebase
with 500 files averaging 10 KB each, this takes approximately 1-3 seconds on
local SSDs. For larger codebases (1000+ files) or network-mounted filesystems,
this could become a bottleneck.

A future optimization would be to use `p-limit` (already a project dependency,
see [integration reference](./integration-reference.md#p-limit)) to read files in
parallel with a bounded concurrency of, for example, 20 simultaneous reads. This would reduce I/O wait time significantly on systems
with high I/O parallelism.

Files that fail to read receive an error placeholder string
(`"[Error: unable to read file]"`) rather than causing the entire pipeline to
fail. This ensures that a single permission-denied or locked file does not
prevent grouping of all other files.

**Maximum safe file size for readFile**: Node.js `readFile` loads the entire file
into memory as a single Buffer/string. The practical limit is constrained by V8's
string size limit (approximately 512 MB on 64-bit systems) and available heap
memory. For Hem's use case, files larger than a few MB are unlikely to be
meaningful source files, and the 40-line truncation in the prompt builder limits
the impact of large files on the LLM prompt.

### Step 2: Analyze imports

`GroupingAgent.analyzeImports()` at `src/agents/grouping-agent.ts:401-441`
extracts import relationships between files using regex patterns.

#### Tracked import patterns

| Pattern | Example |
|---------|---------|
| ES static import | `import { foo } from "./bar.js"` |
| ES re-export | `export { baz } from "../utils.js"` |
| Dynamic import | `import("./dynamic.js")` |
| CommonJS require | `require("./cjs.js")` |

#### Why only relative imports?

The import analysis intentionally ignores `node_modules` dependencies
(`src/agents/grouping-agent.ts:413-417`). The regex patterns only match
specifiers starting with `.` (relative paths). This is a deliberate design
decision:

- **Grouping is about internal code relationships**: Two files that import
  the same npm package are not necessarily related to each other. Two files
  that import each other directly are.
- **External dependency analysis would add noise**: Every file importing
  `react` would be "connected" to every other file importing `react`, which
  provides no meaningful grouping signal.
- **The dependency graph serves the prompt**: Including thousands of
  `node_modules` import edges would inflate the prompt without improving
  grouping quality.

#### Import resolution

The `resolveImportPath()` helper at `src/agents/grouping-agent.ts:745-781`
resolves relative specifiers to known file paths, handling:

- Direct path matches
- `.js` to `.ts`/`.tsx` extension mapping (TypeScript convention)
- Path resolution with `..` segments

### Step 3: Build prompt

`GroupingAgent.buildPrompt()` at `src/agents/grouping-agent.ts:449-530` constructs
a structured prompt containing:

1. **System instruction**: Context about the project name and task.
2. **File summaries**: The first 40 lines of each file, with a truncation note
   showing total line count.
3. **Import dependency graph**: A list of `file -> dependency, dependency` edges.
4. **Task description**: Instructions to group files into cohesive documentation
   topics.
5. **Rules**: Constraints including 2-6 files per group, with explicit permission
   for multi-group assignment ("Files MAY appear in multiple groups when they
   are central to multiple features").
6. **Output schema**: Expected JSON format with `id`, `label`, `type`, `files`,
   and `rationale` fields.

#### Prompt size and token limits

The 40-line-per-file truncation at `src/agents/grouping-agent.ts:466-467` is a
practical trade-off between providing enough context for meaningful grouping and
staying within LLM token limits.

For a codebase of 100 files, each with ~40 lines of preview at ~80 chars per line,
the file summaries section alone would be approximately:

    100 files * 40 lines * 80 chars = ~320,000 chars (~80,000 tokens)

This is within the context window of most modern LLMs (128K-200K tokens), but
larger codebases could exceed limits. The prompt does not currently implement
dynamic truncation based on file count -- this is a known area for improvement.

The OpenCode SDK does not impose a hard message size limit at the SDK level;
limits are determined by the underlying LLM model. If the prompt exceeds the
model's context window, the session will return an error, and `GroupingAgent`
will fall back to heuristic grouping. During [incremental generation](../incremental-generation/overview.md),
the file set entering this step may already be narrowed by
[diff scoping](../incremental-generation/diff-scoping.md).

### Step 4: Create session and send prompt

The agent creates an OpenCode session via the SDK
(`src/agents/grouping-agent.ts:162`) and sends the prompt using
`this.provider.prompt()` with the **`{ agent: "hem-group" }` option**
(`src/agents/grouping-agent.ts:167`). The session is titled
`"Hem: grouping — {projectName}"` for identification in the OpenCode UI.

#### The `hem-group` agent hint

The `{ agent: "hem-group" }` parameter passed to `provider.prompt()` is an
**agent hint** that identifies this session as belonging to the grouping agent.
In the provider layer, this hint serves two purposes:

1. **Permission scoping**: The OpenCode server uses the agent name to scope
   filesystem permissions for the session. A `hem-group` session has narrower
   write permissions than a `hem-doc` session, following the principle of
   least privilege.
2. **Session identification**: Logs and monitoring dashboards can filter by
   agent name to isolate grouping-related activity from exploration or
   documentation sessions.

The same `{ agent: "hem-group" }` hint is used for both single-prompt and
chunked sessions (`src/agents/grouping-agent.ts:167` and
`src/agents/grouping-agent.ts:293`).

### Step 5: Parse and validate response

`GroupingAgent.parseResponse()` at `src/agents/grouping-agent.ts:540-572` extracts
and validates JSON from the LLM response:

1. Uses `extractJSON()` from `src/session.ts` to find a fenced `` ```json `` block.
2. Parses the JSON and validates it is an array.
3. Validates each element has the required fields: `id` (string), `label` (string),
   `type` ("vertical" or "horizontal"), `files` (non-empty string array),
   `rationale` (string).
4. Returns `null` if validation fails at any point.

### Step 6: Map to FileGroups (hallucination guard)

`GroupingAgent.mapToFileGroups()` at `src/agents/grouping-agent.ts:581-612`
performs the critical hallucination-guard step, mapping LLM output back to known [`FileInfo`](./shared-types.md#fileinfo) objects:

1. Build a lookup map from known file paths to `FileInfo` objects.
2. For each group in the LLM response, resolve each file path against the
   known file set using **exact string matching** via `filesByPath.get(filePath)`.
3. Skip any file paths not found in the known set (LLM hallucinations).
4. Skip any group with fewer than 2 resolved files.

#### Handling near-miss paths

The hallucination guard uses strict exact matching
(`src/agents/grouping-agent.ts:591-594`). If the LLM returns a path that is close
but not exact (e.g., missing a directory prefix like `auth.ts` instead of
`src/auth.ts`), the path is silently discarded. This strict approach was chosen
because:

- **Safety over recall**: Fuzzy matching could map a hallucinated path to an
  unrelated file with a similar name.
- **The prompt provides exact paths**: The file summaries in the prompt include
  exact relative paths, so a well-behaved LLM should return exact matches.
- **Groups degrade gracefully**: A group that loses one file to a near-miss
  still functions correctly with its remaining files.

If all file paths in a group are near-misses, the group is dropped entirely.
If all groups are dropped, the agent returns `null` and the pipeline falls back
to heuristic grouping.

#### The 2-file minimum and prompt constraints

The LLM prompt requests 2-6 files per group (`src/agents/grouping-agent.ts:499`),
and the validation in `mapToFileGroups()` enforces a minimum of 2 resolved files
(`src/agents/grouping-agent.ts:598`). These constraints interact as follows:

- The LLM is told to produce groups of 2-6 files.
- After hallucination filtering, some groups may drop below 2 files.
- Groups with 0-1 resolved files are discarded.
- This means the effective minimum is 2 files per group, matching the [heuristic
  grouping module's](./heuristic-grouping.md#single-file-feature-promotion) behavior for consistency.

## Chunked grouping pipeline

When the file count exceeds `GROUPING_CHUNK_THRESHOLD` (200), the agent
switches to a chunked pipeline that runs multiple LLM sessions in parallel
and merges the results.

### Why chunked grouping exists

A single prompt with 500+ files would produce ~40,000+ lines of context,
risking context window overflow on most LLMs. Chunking keeps each prompt
within safe bounds while still producing coherent global grouping through
the merge step.

### Pipeline flow

```mermaid
flowchart TD
    A["files > 200?"] -->|Yes| B["splitIntoChunks(files, 100)"]
    A -->|No| S["Single-prompt path"]
    B --> C["computeMaxConcurrency()"]
    C --> D["pLimit(concurrency)"]
    D --> E1["Chunk 1: buildPrompt → createSession → prompt → parse"]
    D --> E2["Chunk 2: buildPrompt → createSession → prompt → parse"]
    D --> EN["Chunk N: ..."]
    E1 --> F["Promise.allSettled()"]
    E2 --> F
    EN --> F
    F --> G["Collect fulfilled results, log rejected"]
    G --> H["mergeGroupingResults()"]
    H --> I["mapToFileGroups()"]
    I --> J["FileGroup[]"]
```

### Chunk splitting strategy

`splitIntoChunks()` at `src/agents/grouping-agent.ts:621-630` divides files
**sequentially** -- no shuffling. Files that are adjacent in the directory
listing stay together within the same chunk. This is intentional: files in
the same directory are more likely to be related, so keeping them together
improves the LLM's ability to detect intra-chunk relationships.

Each chunk gets its own per-chunk import map containing only the import
edges relevant to files in that chunk (`src/agents/grouping-agent.ts:269-275`).
Cross-chunk import relationships are lost, but the merge step compensates by
combining groups with the same semantic identity.

### Concurrency control

Chunk sessions run in parallel, bounded by `p-limit` using the concurrency
value from `computeMaxConcurrency()` in `src/resources.ts` (see
[Resource Management](../cli-and-pipeline/resource-management.md) for the full
computation logic):

    effective = max(floor=4, min(freeMem / 500MB, cpuCores))

This means on a machine with 8 GB free memory and 8 CPU cores:
- `maxByMemory = floor(8192 / 500) = 16`
- `maxByCpu = 8`
- `effective = max(4, min(16, 8)) = 8`

So up to 8 chunk sessions run simultaneously. The floor of 4 prevents
over-serialization when using cloud-hosted LLMs where local resources are
not the bottleneck. See [integration reference -- p-limit](./integration-reference.md#p-limit)
for more on concurrency control.

Each chunk session uses `Promise.allSettled()` (`src/agents/grouping-agent.ts:258`)
rather than `Promise.all()`. This ensures that a failure in one chunk does not
cancel the others -- partial results from successful chunks are still usable.

### Merge strategy for overlapping groups

When files are split across chunks, different chunks may independently produce
groups with the same semantic identity -- for example, two chunks each producing
an "Authentication" group containing different files.

`mergeGroupingResults()` at `src/agents/grouping-agent.ts:648-676` handles this:

1. **Normalize IDs**: Each group's `id` is passed through `toKebabCase()` to
   produce a canonical key for matching.
2. **First-occurrence wins** for `label` and `type`: If chunk 1 produces
   `{ id: "auth", type: "vertical" }` and chunk 3 produces
   `{ id: "Auth", type: "horizontal" }`, the merged group keeps `type: "vertical"`
   from the first occurrence.
3. **File lists are unioned**: All files from matching groups are deduplicated
   via `Set`.
4. **Rationales are concatenated**: If the rationales differ, they are joined
   with `"; "` to preserve the reasoning from each chunk.

This means that if two chunks disagree on the `type` of a group (one says
"vertical", the other says "horizontal"), the **first chunk's type wins**.
This is a pragmatic choice -- the first chunk typically contains the
"core" files for a feature since files are split sequentially by directory
order.

### Partial chunk failure handling

If some chunks fail (network errors, parse errors, timeouts), the pipeline
continues with results from the successful chunks. Only if **all** chunks fail
does `runChunkedRaw()` return `null`, triggering the heuristic fallback.

`AuthExpiredError` is special-cased: if any chunk fails with an auth error,
it is re-thrown immediately (`src/agents/grouping-agent.ts:324-326`),
propagating to the CLI for user re-authentication.

## Grouping result cache

The agent implements a file-based cache to skip the LLM call when the input
file set has not changed between runs.

### Cache key computation

`computeFilesHash()` at `src/agents/grouping-agent.ts:684-689` computes a
SHA-256 hash of the sorted `path:size` pairs:

    hash = SHA-256( sort(files.map(f => "${f.path}:${f.size}")).join("\n") )

The hash changes when:
- A file is **added** or **removed** (path set changes)
- A file is **renamed** (path changes)
- A file's **size changes** (content modification that changes byte count)

The hash does **not** change when:
- File **content changes without changing size** (e.g., renaming a variable
  to one of equal length). This is a deliberate trade-off: content hashing
  would require reading every file before the cache check, defeating the
  purpose of the fast path. Size-based invalidation catches the vast majority
  of meaningful edits.
- File **timestamps** change (irrelevant to grouping)
- File **permissions** change (irrelevant to grouping)

### Cache storage

The cache is stored as `grouping-cache.json` in the `cacheDir` directory
(typically `.hem/` in the project root). The schema:

    { "version": 1, "filesHash": "<hex>", "results": [GroupingResult, ...] }

The `version` field allows future schema migrations. Cache writes are
**best-effort** -- `saveGroupingCache()` errors are silently swallowed via
`.catch(() => {})` (`src/agents/grouping-agent.ts:191`) so a write failure
never breaks the pipeline.

### Cache validation on load

`loadGroupingCache()` at `src/agents/grouping-agent.ts:696-717` validates:
1. File exists and parses as JSON
2. `version === 1`
3. `filesHash` matches the current hash
4. `results` is an array

If any check fails, the cache is treated as a miss. After loading cached
results, the agent still runs `mapToFileGroups()` to verify the cached paths
resolve against the current file set. If the cached results produce zero valid
groups (e.g., files were renamed but sizes stayed the same), the cache is
discarded and the LLM is re-invoked (`src/agents/grouping-agent.ts:106-110`).

## Error handling

### Graceful failure

The `run()` method at `src/agents/grouping-agent.ts:88-227` wraps the entire
pipeline in a try-catch. On any non-auth error, it logs the error (if verbose)
and returns `null`, allowing the caller to fall back to heuristic grouping.

Specific failure points that return `null`:

| Failure Point | Cause | Recovery |
|---------------|-------|----------|
| Session creation (`line 162`) | Network error, rate limit | Fall back to heuristic |
| Prompt delivery (`line 167`) | Timeout, service unavailable | Fall back to heuristic |
| JSON parse (`line 175`) | LLM returned invalid/non-JSON output | Fall back to heuristic |
| Group mapping (`line 196`) | All groups had unrecognized file paths | Fall back to heuristic |
| All chunks failed (`line 339-344`) | Every parallel session errored | Fall back to heuristic |

### Authentication expiry

`AuthExpiredError` is the only error that is **not** swallowed. If the OpenCode
session creation fails due to expired credentials
(`src/agents/grouping-agent.ts:216-220`), the error is re-thrown
up to `src/index.ts`, which prompts the user to re-authenticate using
`hem auth login`.

Both the single-prompt and chunked paths propagate `AuthExpiredError`:
- Single-prompt: the outer try-catch in `run()` re-throws auth errors.
- Chunked: individual chunk failures are inspected in the `allSettled` loop,
  and `AuthExpiredError` is re-thrown from there
  (`src/agents/grouping-agent.ts:324-326`).

See [Session Management -- AuthExpiredError Propagation](../exploration-and-documentation/session-management.md#authexpirederror-propagation) for how auth errors propagate across all agents.

### Cost considerations

Each `GroupingAgent` run creates LLM sessions proportional to the pipeline path:

| Path | Sessions | Cost driver |
|------|----------|-------------|
| Cache hit | 0 | No LLM calls |
| Single-prompt (≤200 files) | 1 | Prompt size ~ file count x 40 lines |
| Chunked (>200 files) | ceil(fileCount / 100) | N parallel prompts, each ~100 files |

For a typical codebase of 50-200 files, this is one LLM call with a
moderate-sized prompt. For a 500-file project, this is 5 parallel sessions.
The agent does not create additional sessions for retries
-- a single failure triggers the heuristic fallback instead.

## Deciding between LLM and heuristic grouping

The pipeline always attempts LLM grouping first. The decision flow is:

| Condition | Result |
|-----------|--------|
| Cache hit with valid groups | Use cached groups (skip LLM) |
| LLM returns valid groups | Use LLM groups |
| LLM is unavailable (no auth, network error) | Fall back to heuristic |
| LLM returns unparseable response | Fall back to heuristic |
| LLM returns groups with all hallucinated paths | Fall back to heuristic |
| All chunks fail (chunked path only) | Fall back to heuristic |
| Auth credentials expired mid-pipeline | Throw `AuthExpiredError` (not a fallback) |

The fallback path is:
1. `GroupingAgent.run()` returns `null`.
2. The caller (pipeline orchestrator in `src/index.ts`) detects `null`.
3. The caller invokes `groupFiles()` from `src/grouping.ts` instead, which
   uses the deterministic [heuristic grouping](./heuristic-grouping.md)
   algorithm with no LLM dependency.

Users cannot currently opt-out of LLM grouping explicitly. If LLM calls are
undesired, using a model configuration that is not authenticated will trigger
the fallback.

## Related documentation

- [Pipeline overview](./overview.md) -- How LLM grouping fits into the fallback strategy
- [File discovery](./file-discovery.md) -- Produces the `FileInfo[]` input
- [Heuristic grouping](./heuristic-grouping.md) -- Deterministic fallback when LLM grouping fails
- [Integration reference](./integration-reference.md) -- OpenCode SDK, p-limit, Node.js crypto, and fs/promises operational details
- [Shared types](./shared-types.md) -- `FileInfo` and `FileGroup` interface definitions
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAndWait()`, `extractJSON()`, and session tracking
- [Exploration Agent](../exploration-and-documentation/exploration-agent.md) -- Downstream agent that consumes the groups produced here
- [Incremental Generation](../incremental-generation/overview.md) -- How diff-scoping narrows the file set before grouping
- [Diff Scoping](../incremental-generation/diff-scoping.md) -- How `scopeToChangedFiles()` filters discovered files to only changed sources
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- Terminal UI that displays the `grouping` phase
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- Debugging the post-processing organization pass that runs after documentation generation
- [Orchestrator](../cli-and-pipeline/orchestrator.md) -- How the orchestrator
  consumes `FileGroup[]` from this agent for the streaming pipeline
- [Resource Management](../cli-and-pipeline/resource-management.md) -- Concurrency
  computation that bounds the chunked grouping pipeline
