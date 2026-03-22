# Pipeline Phases

The Hem generation pipeline runs as a sequence of numbered steps inside the
`handleGenerate()` function in `src/index.ts:355-1117`. This page documents
each phase, its inputs and outputs, failure handling, and the data that flows
between phases.

## Phase sequence

```mermaid
flowchart TD
    s1["1. Validate & parse CLI args"]
    s1b["1b. Load project config"]
    s2["2. Load preferences"]
    s3["3. Resolve model"]
    s4["4. Start auth server"]
    s5["5. Inject API key (if --api-key)"]
    s6["6. Detect auth state"]
    s7["7. First-run flow (if needed)"]
    s4close["Close auth server"]
    s8["8. Resolve paths + worktree setup"]
    s9["9. Start Ink dashboard"]
    s10a["10a. Discovery"]
    s10a2["10a'. Diff scoping"]
    s10b["10b. Start provider (generation server)"]
    s10c["10c. Grouping (LLM + heuristic fallback)"]
    s10d["10d. Exploration (parallel)"]
    s10e["10e. Documentation (parallel, streaming)"]
    s10f["10f. Organization"]
    s10g["10g. Cross-references"]
    s10h["10h. Architecture + Index (parallel)"]
    s10j["10j. Remove empty directories"]
    s10k["10k. Final disk scan"]
    s10l["10l. Write changelog entry"]
    s11["11. Set exit code"]
    wt["Worktree: commit, push, cleanup"]

    s1 --> s1b --> s2 --> s3 --> s4
    s4 --> s5 --> s6 --> s7 --> s4close
    s4close --> s8 --> s9 --> s10a --> s10a2 --> s10b
    s10b --> s10c --> s10d & s10e
    s10d -.->|"per-group gate"| s10e
    s10e --> s10f --> s10g --> s10h --> s10j
    s10j --> s10k --> s10l --> s11 --> wt
```

## Startup phases (steps 1--9)

### Step 1: Validate CLI arguments

Commander.js parses the command line. The `--api-key` flag requires `--model`;
if provided alone, the pipeline exits with code 2. The `--concurrency` value is
parsed as an integer and immediately clamped to the resource ceiling via
`computeMaxConcurrency()` (`src/index.ts:1365-1378`).

### Step 1b: Load project configuration

Loads `.hem/config.json` from the current directory via `loadProjectConfig()`.
If no project config exists and no `--model` or `--api-key` flag is provided,
the pipeline exits with a message directing the user to run `hem config`.

### Steps 2--3: Preferences and model resolution

User preferences are loaded from `~/.config/hem/preferences.json`. The model
is resolved in precedence order: `--model` flag, project config, preferences,
then the `opencode/default` fallback. The `--model` flag is parsed by splitting
on the first `/` character: everything before is `providerID`, everything after
is `modelID`.

### Step 4: Start auth server

An OpenCode server instance is started solely for auth detection and
credential injection. This is the first of two server startups (the second is
the generation provider in step 10b). The auth server is started via
`startWithRetry()` which retries port acquisition up to 3 times on
`EADDRINUSE`.

### Steps 5--7: Auth detection and first-run flow

If `--api-key` is provided, it is injected via `injectApiKey()`. The
`detectAuthState()` function queries the SDK for connected providers. If no
credentials exist and no model is resolved, the interactive first-run flow
launches (see [Authentication System](../authentication/overview.md)).

The auth server is **closed** in a `finally` block (`src/index.ts:505-508`)
before the pipeline proceeds to generation. This ensures only one OpenCode
server is active at a time.

### Step 8: Resolve paths and worktree setup

Source and destination paths are resolved to absolute paths. When `--worktree`
is active, a git worktree is created on a new branch, and all paths are
relative to the worktree directory. The project name is auto-detected from
`package.json`, `Cargo.toml`, or similar manifest files if not provided via
`--name`.

### Step 9: Start Ink dashboard

The terminal dashboard is initialized with an empty progress state. All
subsequent phases update the dashboard via `updateState()` partial merges.
See [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md).

## Core pipeline phases (step 10)

### Step 10a: Discovery

Calls `discoverFiles()` to scan the source directory with the configured glob
pattern. Binary files are detected and filtered out. If no text files match,
the pipeline exits with code 2.

See [File Discovery](../discovery-and-grouping/file-discovery.md).

### Step 10a': Diff scoping (incremental generation)

When a previous run recorded a SHA in `changelog.md` (and `--full` is not
set), the pipeline reads the SHA via `readLastSHA()` and computes which source
files changed since that commit via `computeChangedFiles()`. The discovered
file list is narrowed to only changed files via `scopeToChangedFiles()`.

Three early-exit conditions:

- **No changes detected** -- exits with code 0, no generation needed.
- **Changed files outside glob filter** -- exits with code 0.
- **Git diff failure** (SHA unreachable after rebase) -- falls back to full
  generation with a warning.

See [Incremental Generation](../incremental-generation/overview.md).

### Step 10b: Start generation provider

A full provider instance is created via `createProvider()`. This starts the
second OpenCode server (or Copilot SDK client) with agent permissions, MCP
tool registration, and model configuration. The search index database path is
set to `.hem/search-index.db`.

See [LLM Provider Abstraction Layer](../providers/overview.md).

### Step 10c: Grouping

The `GroupingAgent` runs LLM-powered semantic grouping. On failure, the
pipeline falls back to the deterministic heuristic grouping algorithm. The
destination directory is created before any agents write to it.

The search index is opened and updated from any existing docs in the
destination directory. This enables per-group relevance queries during the
documentation phase. See [Search Index](../search-index/overview.md) for
the indexing module and [Search MCP Server](../search-index/mcp-server.md)
for how agents query it.

See [LLM Grouping Agent](../discovery-and-grouping/llm-grouping-agent.md)
and [Heuristic Grouping](../discovery-and-grouping/heuristic-grouping.md).

### Steps 10d + 10e: Exploration and documentation (streaming)

These two phases overlap via the streaming gate mechanism. Exploration and
documentation launch concurrently. Each group's documentation agent waits on a
per-group Promise that resolves when that group's exploration completes.

For the full streaming pipeline architecture, see
[Orchestrator](./orchestrator.md).

### Step 10f: Organization

The `OrganizationAgent` restructures and deduplicates generated docs. When
more than 8 doc files exist, it activates parallel mode with an arbiter and
N workers. Organization failure is non-fatal -- it logs a warning and
continues.

See [Inter-Agent Communication](../inter-agent-communication/overview.md).

### Step 10g: Cross-references

The [`CrossRefAgent`](../cross-references/overview.md) injects inter-document links. Like organization, it uses
parallel mode with arbiter + workers when file count exceeds 8. Failure is
non-fatal.

### Steps 10h + 10i: Architecture and indexing (parallel)

The architecture overview and index page agents run **concurrently** via
`Promise.allSettled()` (`src/index.ts:875-905`). Both write independent files
(`architecture.md` and `index.md`), and neither reads the other's output.

The index agent receives the doc file list including `architecture.md` even
though that file may not exist yet when the index agent starts. After both
agents complete, the pipeline reads back `index.md`, replaces the `<!-- TOC -->`
placeholder with a procedural link list generated from the actual files on
disk, and writes the final content. If the index agent fails, a fully
procedural TOC is generated as fallback.

### Step 10j: Cleanup

Empty directories left behind by agent file operations (e.g., after MERGE or
DELETE decisions during organization) are removed via `removeEmptyDirs()`.

## Finishing phases (steps 10k--11)

### Step 10k: Final disk scan

A final `scanDocFiles()` call discovers the actual page count, including all
agent output. This runs after the provider is shut down -- it is purely a
filesystem operation.

### Step 10l: Changelog entry

The current git HEAD SHA and list of changed documentation files are recorded
in `changelog.md`. This is best-effort: changelog write failures are logged
but do not fail the pipeline.

### Step 11: Exit code

The exit code is computed from the generation results:

| Code | Meaning |
|------|---------|
| 0 | All groups generated successfully |
| 1 | Partial failure (some groups failed) |
| 2 | Total failure, configuration error, or no results |

See `src/orchestrator.ts:1552-1558` for the `getExitCode()` implementation.

### Worktree finalization

When `--worktree` is active, the pipeline commits generated docs with the
message `docs: generated by hem`, pushes the branch, and cleans up the
worktree. If the commit or push fails, a warning is logged but the exit code
is not affected. The worktree is always cleaned up, including on pipeline
errors (`src/index.ts:1079-1081`).

## Phase data flow

Each phase consumes the output of prior phases:

| Phase | Input | Output |
|-------|-------|--------|
| Discovery | Source path + glob | `FileInfo[]` (text + binary) |
| Diff scoping | `FileInfo[]` + previous SHA | Narrowed `FileInfo[]` |
| Grouping | `FileInfo[]` | `FileGroup[]` |
| Exploration | `FileGroup[]` + source root | `ExplorationFindings[]` |
| Documentation | `FileGroup[]` + findings + existing docs | Markdown files on disk |
| Organization | Doc file list | Restructured docs on disk |
| Cross-references | Doc file list | Docs with injected links |
| Architecture | Findings + group summaries + doc list | `architecture.md` |
| Indexing | Doc file list + findings | `index.md` with TOC |
| Changelog | Current SHA + changed doc paths | `changelog.md` entry |

## Related documentation

- [Overview](./overview.md) -- CLI commands and option reference
- [Orchestrator](./orchestrator.md) -- streaming pipeline and gate mechanism
- [Resource Management](./resource-management.md) -- concurrency scaling
- [Troubleshooting](./troubleshooting.md) -- error handling and exit codes
- [Authentication System](../authentication/overview.md) -- auth detection,
  first-run flow, and credential injection (steps 4--7)
- [Search Index](../search-index/overview.md) -- how the search index is opened
  and updated during step 10c
- [Post-Processing](../post-processing/overview.md) -- architecture and index
  generation agents (steps 10h--10i)
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) --
  terminal UI started in step 9 that visualizes all subsequent phases
- [Cross-Reference Linking](../cross-references/overview.md) -- the cross-reference
  phase (step 10g) that injects inter-document links
- [Provider Abstraction Layer](../providers/overview.md) -- how the generation
  provider is created in step 10b
