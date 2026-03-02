# LLM Grouping Agent

## What it does

The `GroupingAgent` class (`src/agents/grouping-agent.ts`) uses an OpenCode LLM
session to analyze source files and produce semantically meaningful documentation
groups. It reads file contents, extracts import dependency graphs, constructs a
structured prompt, sends it to an LLM, and maps the response back to validated
[`FileGroup[]`](./shared-types.md#filegroup) objects.

## Why it exists

Heuristic grouping (see [heuristic grouping](./heuristic-grouping.md)) works
well for codebases that follow standard naming conventions. However, many
codebases have non-standard structures, cross-cutting concerns, or files whose
relationships are only apparent from reading the code. The LLM-based grouping
agent understands code semantics -- it can recognize that two files in different
directories are part of the same feature based on their imports, content, and
naming.

## How it works

### Full pipeline

```mermaid
sequenceDiagram
    participant CLI as src/index.ts
    participant GA as GroupingAgent
    participant FS as Node.js fs
    participant SDK as OpenCode SDK
    participant LLM as LLM Service

    CLI->>GA: run(files, verbose)
    GA->>FS: readFiles() -- sequential reads
    FS-->>GA: file contents
    GA->>GA: analyzeImports() -- regex-based
    GA->>GA: buildPrompt() -- file summaries + deps
    GA->>SDK: session.create({ title })
    SDK-->>GA: sessionId
    GA->>SDK: promptAndWait(sessionId, prompt)
    SDK->>LLM: Send prompt
    LLM-->>SDK: JSON response
    SDK-->>GA: response parts
    GA->>GA: parseResponse() -- JSON extraction + validation
    GA->>GA: mapToFileGroups() -- hallucination guard
    GA-->>CLI: FileGroup[] or null
```

### Step 1: Read file contents

`GroupingAgent.readFiles()` at `src/agents/grouping-agent.ts:209-232` reads every
discovered file sequentially using `fs.readFile()` with UTF-8 encoding.

**Performance impact for large codebases**: The current implementation uses a
sequential `for-of` loop, meaning files are read one at a time. For a codebase
with 500 files averaging 10 KB each, this takes approximately 1-3 seconds on
local SSDs. For larger codebases (1000+ files) or network-mounted filesystems,
this could become a bottleneck.

A future optimization would be to use `p-limit` (already a project dependency,
see [integration reference](./integration-reference.md)) to read files in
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

`GroupingAgent.analyzeImports()` at `src/agents/grouping-agent.ts:247-287`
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
(`src/agents/grouping-agent.ts:259-263`). The regex patterns only match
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

The `resolveImportPath()` helper at `src/agents/grouping-agent.ts:469-504`
resolves relative specifiers to known file paths, handling:

- Direct path matches
- `.js` to `.ts`/`.tsx` extension mapping (TypeScript convention)
- Path resolution with `..` segments

### Step 3: Build prompt

`GroupingAgent.buildPrompt()` at `src/agents/grouping-agent.ts:295-376` constructs
a structured prompt containing:

1. **System instruction**: Context about the project name and task.
2. **File summaries**: The first 40 lines of each file, with a truncation note
   showing total line count.
3. **Import dependency graph**: A list of `file -> dependency, dependency` edges.
4. **Task description**: Instructions to group files into cohesive documentation
   topics.
5. **Rules**: Constraints including 2-6 files per group.
6. **Output schema**: Expected JSON format with `id`, `label`, `type`, `files`,
   and `rationale` fields.

#### Prompt size and token limits

The 40-line-per-file truncation at `src/agents/grouping-agent.ts:311-313` is a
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
(`src/agents/grouping-agent.ts:99-101`) and sends the prompt using
[`promptAndWait()`](../exploration-and-documentation/session-management.md#promptandwait) from `src/session.ts`. The session is titled
`"Hem: grouping — {projectName}"` for identification in the OpenCode UI.

### Step 5: Parse and validate response

`GroupingAgent.parseResponse()` at `src/agents/grouping-agent.ts:386-418` extracts
and validates JSON from the LLM response:

1. Uses `extractJSON()` from `src/session.ts` to find a fenced `` ```json `` block.
2. Parses the JSON and validates it is an array.
3. Validates each element has the required fields: `id` (string), `label` (string),
   `type` ("vertical" or "horizontal"), `files` (non-empty string array),
   `rationale` (string).
4. Returns `null` if validation fails at any point.

### Step 6: Map to FileGroups (hallucination guard)

`GroupingAgent.mapToFileGroups()` at `src/agents/grouping-agent.ts:427-458`
performs the critical hallucination-guard step, mapping LLM output back to known [`FileInfo`](./shared-types.md#fileinfo) objects:

1. Build a lookup map from known file paths to `FileInfo` objects.
2. For each group in the LLM response, resolve each file path against the
   known file set using **exact string matching** via `filesByPath.get(filePath)`.
3. Skip any file paths not found in the known set (LLM hallucinations).
4. Skip any group with fewer than 2 resolved files.

#### Handling near-miss paths

The hallucination guard uses strict exact matching
(`src/agents/grouping-agent.ts:437-438`). If the LLM returns a path that is close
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

The LLM prompt requests 2-6 files per group (`src/agents/grouping-agent.ts:345`),
and the validation in `mapToFileGroups()` enforces a minimum of 2 resolved files
(`src/agents/grouping-agent.ts:444`). These constraints interact as follows:

- The LLM is told to produce groups of 2-6 files.
- After hallucination filtering, some groups may drop below 2 files.
- Groups with 0-1 resolved files are discarded.
- This means the effective minimum is 2 files per group, matching the [heuristic
  grouping module's](./heuristic-grouping.md#single-file-feature-promotion) behavior for consistency.

## Error handling

### Graceful failure

The `run()` method at `src/agents/grouping-agent.ts:53-201` wraps the entire
pipeline in a try-catch. On any non-auth error, it logs the error (if verbose)
and returns `null`, allowing the caller to fall back to heuristic grouping.

Specific failure points that return `null`:

| Failure Point | Cause | Recovery |
|---------------|-------|----------|
| Session creation (`line 121`) | Network error, rate limit | Fall back to heuristic |
| Prompt delivery (`line 130`) | Timeout, service unavailable | Fall back to heuristic |
| JSON parse (`line 158`) | LLM returned invalid/non-JSON output | Fall back to heuristic |
| Group mapping (`line 177`) | All groups had unrecognized file paths | Fall back to heuristic |

### Authentication expiry

`AuthExpiredError` is the only error that is **not** swallowed. If the OpenCode
session creation fails due to expired credentials
(`src/agents/grouping-agent.ts:102-106` and `110-115`), the error is re-thrown
up to `src/index.ts`, which prompts the user to re-authenticate using
`hem auth login`.

This is handled in two places:
- The `session.create()` call itself may throw with auth errors.
- The response from `session.create()` may contain an auth error in
  `createResult.error`.

Both paths check `isAuthExpired()` from `src/auth.ts` and throw
`AuthExpiredError` with a descriptive message. See
[Session Management -- AuthExpiredError Propagation](../exploration-and-documentation/session-management.md#authexpirederror-propagation) for how auth errors propagate across all agents.

### Cost considerations

Each `GroupingAgent` run creates one OpenCode session and sends one prompt. The
cost scales with the total prompt size (driven by the number of files and their
content). For a typical codebase of 50-200 files, this is one LLM call with a
moderate-sized prompt. The agent does not create additional sessions for retries
-- a single failure triggers the heuristic fallback instead.

## Deciding between LLM and heuristic grouping

The pipeline always attempts LLM grouping first. The decision flow is:

| Condition | Result |
|-----------|--------|
| LLM returns valid groups | Use LLM groups |
| LLM is unavailable (no auth, network error) | Fall back to heuristic |
| LLM returns unparseable response | Fall back to heuristic |
| LLM returns groups with all hallucinated paths | Fall back to heuristic |
| Auth credentials expired mid-pipeline | Throw `AuthExpiredError` (not a fallback) |

Users cannot currently opt-out of LLM grouping explicitly. If LLM calls are
undesired, using a model configuration that is not authenticated will trigger
the fallback.

## Related documentation

- [Pipeline overview](./overview.md) -- How LLM grouping fits into the fallback strategy
- [File discovery](./file-discovery.md) -- Produces the `FileInfo[]` input
- [Heuristic grouping](./heuristic-grouping.md) -- Deterministic fallback when LLM grouping fails
- [Integration reference](./integration-reference.md) -- OpenCode SDK and fs/promises operational details
- [Shared types](./shared-types.md) -- `FileInfo` and `FileGroup` interface definitions
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAndWait()`, `extractJSON()`, and session tracking
- [Exploration Agent](../exploration-and-documentation/exploration-agent.md) -- Downstream agent that consumes the groups produced here
- [Incremental Generation](../incremental-generation/overview.md) -- How diff-scoping narrows the file set before grouping
- [Diff Scoping](../incremental-generation/diff-scoping.md) -- How `scopeToChangedFiles()` filters discovered files to only changed sources
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- Terminal UI that displays the `grouping` phase
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- Debugging the post-processing organization pass that runs after documentation generation
