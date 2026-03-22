# Operational Reference: Architecture and Index Generation

This page covers concurrency tuning, monitoring, troubleshooting, and
integration details for the architecture and index post-processing agents.

## Concurrency control

### How concurrency is computed

Both agents use `computeMaxConcurrency()` from `src/resources.ts:63-72` to
determine the maximum number of parallel chunk summarization sessions. The
computation uses system resources measured at call time:

| Factor | Calculation | Source |
|--------|-------------|--------|
| Memory limit | `floor(os.freemem() / 500 MB)` | `src/resources.ts:64` |
| CPU limit | `os.cpus().length / 1` | `src/resources.ts:65` |
| Resource ceiling | `max(4, min(memLimit, cpuLimit))` | `src/resources.ts:66` |
| Effective | `min(userRequested, resourceCeiling)` if `--concurrency` set | `src/resources.ts:68-70` |

The concurrency floor of 4 exists because cloud-hosted LLMs (the common case)
are not constrained by local CPU or memory — the local machine only manages
network I/O and prompt assembly. Setting the floor below 4 would needlessly
serialize work that can safely run in parallel.

### How `os.freemem()` works on Linux

Node.js `os.freemem()` returns the amount of free system memory in bytes. On
Linux, this value comes from `/proc/meminfo` and reports the `MemFree` field —
memory that is truly unallocated. It does **not** include memory used by the
filesystem page cache, which Linux aggressively uses but can reclaim on demand.

This means `os.freemem()` can report misleadingly low values on systems with
aggressive filesystem caching. A machine with 16 GB total and 12 GB of cached
pages might report only 1 GB free, resulting in a memory-based concurrency limit
of 2 — even though 12 GB is readily available.

In practice, the concurrency floor of 4 mitigates this issue for cloud-hosted
LLM scenarios. For local LLM deployments on memory-constrained machines, the
`--concurrency` flag provides explicit control.

See: [Node.js os.freemem() documentation](https://nodejs.org/api/os.html#osfreemem)

### Overriding concurrency

Use the `--concurrency` CLI flag to set an explicit limit:

```bash
# Restrict to 1 concurrent session (useful for local LLMs on constrained machines)
hem --concurrency 1

# Allow up to 8 concurrent sessions
hem --concurrency 8
```

The user-provided value is **clamped** to the resource ceiling — you cannot
exceed what `computeMaxConcurrency()` calculates. If you request 16 but the
resource ceiling is 8, the effective value is 8.

### CI environments and resource-constrained systems

On CI runners or containers with limited memory, the concurrency floor of 4 may
be higher than what the system can sustain. If each LLM session consumes
~500 MB of local memory (for prompt assembly, response buffering, and provider
SDK state), 4 concurrent sessions require ~2 GB.

If your CI environment has less than 2 GB of free memory:

1. Set `--concurrency 1` or `--concurrency 2` to reduce memory pressure
2. Monitor for OOM kills in your CI logs
3. Consider using a CI runner with more available memory

The 500 MB per session estimate in `src/resources.ts:26` is for the Node.js
process overhead of managing a session — the actual LLM computation happens
remotely on the provider's infrastructure.

### The p-limit library

Both agents use [p-limit](https://github.com/sindresorhus/p-limit) to enforce
the concurrency limit. p-limit wraps each chunk session in a concurrency-limited
executor:

- Promises are queued internally and executed up to the concurrency limit
- When a promise resolves or rejects, the next queued promise starts
- `Promise.allSettled` collects all results, including failures
- Rejected promises correctly release their concurrency slot

**Important**: p-limit does **not** provide a timeout mechanism. If a chunk
session hangs indefinitely (network issue, LLM provider stall), it holds a
concurrency slot forever and the entire pipeline stalls. Timeout behavior, if
any, must be implemented in the provider layer. Check the provider
implementation for session-level timeouts.

See: `src/agents/architecture-agent.ts:172-173` and
`src/agents/index-agent.ts:107-108`

## Monitoring token usage and cost

### Single-pass mode

In single-pass mode, one LLM session is created per agent. Token usage for the
session depends on:

- **Input tokens**: Prompt size (findings, group summaries, doc file list)
- **Output tokens**: The generated `architecture.md` or `index.md` content
- **Tool calls**: The LLM may use the read tool to examine generated docs before
  writing

For a typical project with 20-30 groups and moderate exploration findings:

- Architecture agent: 50K-150K input tokens, 5K-20K output tokens
- Index agent: 20K-80K input tokens, 2K-10K output tokens

### Chunked mode

In chunked mode, each chunk summarization session and the synthesis session each
consume tokens independently. For a project that produces 5 chunks:

- 5 chunk sessions: each consuming 30K-100K input + 1K-5K output tokens
- 1 synthesis session: consuming the combined summaries + 5K-20K output tokens
- **Total**: 6 sessions, potentially 200K-600K input tokens

To monitor costs:

1. Enable verbose logging with `--verbose` to see prompt sizes and session IDs
2. Check your LLM provider's usage dashboard for per-session token counts
3. The verbose logs report prompt character counts (roughly 4 characters per
   token for English text)

### Estimating when chunking activates

| Agent | Threshold | Typical project size |
|-------|-----------|---------------------|
| Architecture | 400,000 chars | ~50+ groups with detailed findings |
| Index | 80,000 chars | ~15+ groups with detailed findings |

The index agent has a much lower threshold because its prompt includes the same
exploration findings but targets a simpler output (landing page vs. full
architecture analysis).

## Troubleshooting

### The LLM writes malformed `architecture.md`

**Symptoms**: `architecture.md` exists but contains broken Markdown, missing
sections, or truncated content.

**Cause**: The LLM may have hit its output token limit, been interrupted, or
produced content that does not match the prescribed document structure.

**Resolution**:
1. Re-run the pipeline — LLM output varies between runs
2. For large projects, check if chunked mode is activating (`--verbose` logs
   will show "switching to chunked mode")
3. If chunked mode is active, check if chunk summaries contain meaningful data
   (verbose logs show pattern and component counts per chunk)
4. Consider using a model with a larger context window

### The `<!-- TOC -->` placeholder is missing from `index.md`

**Symptoms**: The generated `index.md` has the table of contents appended at the
very end instead of appearing inline where expected.

**Cause**: The LLM did not include the `<!-- TOC -->` placeholder in its output.
The fallback behavior at `src/output.ts:220-221` appends the TOC at the end.

**Resolution**: This is a cosmetic issue — all navigation links are present. To
fix the placement, either:
1. Re-run the pipeline (the LLM may include the placeholder on retry)
2. Manually move the TOC section to the desired location in `index.md`

### Both agents fail and the pipeline falls back

**Symptoms**: `architecture.md` does not exist and `index.md` contains only a
procedural list of links with no narrative content.

**Cause**: Both LLM sessions failed. Common causes:
- Authentication expired mid-pipeline (check for `AuthExpiredError` in logs)
- Provider rate limiting or outage
- Network connectivity issues

**Resolution**:
1. Check `--verbose` output for specific error messages
2. Verify authentication with `hem auth list`
3. Re-run the pipeline after resolving the auth or connectivity issue

### Chunk summarization fails for some chunks

**Symptoms**: Verbose logs show "chunk X/Y failed" messages, but the pipeline
completes. The final `architecture.md` or `index.md` may have gaps or
less-detailed sections.

**Cause**: Individual chunk sessions can fail independently. The agent uses empty
fallback summaries for failed chunks so that the synthesis session can still run.

**Resolution**:
1. Check if the failure is auth-related (would propagate as `AuthExpiredError`)
2. Check if the LLM returned malformed JSON (verbose logs report parse failures)
3. Re-run for potentially different results
4. If consistently failing, reduce concurrency with `--concurrency` to decrease
   provider load

### Pipeline stalls during chunk summarization

**Symptoms**: The pipeline appears hung during the architecture or indexing
phase. No progress is visible.

**Cause**: A chunk session may be hanging indefinitely. p-limit does not have a
built-in timeout mechanism — a hanging session holds its concurrency slot
forever.

**Resolution**:
1. Cancel the pipeline (Ctrl+C) and re-run
2. Check your LLM provider's status page for outages
3. If the issue persists, reduce concurrency to isolate the hanging session
4. Check the provider layer for session-level timeout configuration

## Session lifecycle and cleanup

### How sessions are created

Both agents extend `BaseAgent` from `src/agents/base-agent.ts`, which provides
`createSession()` with built-in auth-error detection:

1. Calls `this.provider.createSession()`
2. If the call throws, checks `isAuthExpired(err)` from `src/auth.ts`
3. If auth is expired, wraps the error in `AuthExpiredError` and re-throws
4. Otherwise, re-throws the original error

### Session cleanup in chunked mode

In chunked mode, each chunk gets its own LLM session. These sessions are created
on demand and are not explicitly destroyed after use. Session cleanup is handled
by the provider layer when the pipeline completes — the OpenCode server process
is terminated, which implicitly cleans up all sessions.

There is no explicit `session.close()` or `session.destroy()` call in the agent
code. Memory consumed by completed sessions remains allocated until the provider
process exits. For typical chunked runs (3-8 chunks), this represents 3-8
sessions worth of accumulated state.

### Auth token lifetime

Auth tokens are validated at session creation time. If a token expires during a
long pipeline run (which can take 10-30 minutes for large projects), the
`AuthExpiredError` mechanism detects this when:

1. `createSession()` fails with an auth error
2. `provider.prompt()` fails with an auth error (checked via `isAuthExpired()`)

There is **no automatic re-authentication or token refresh** during a pipeline
run. If an auth token expires mid-pipeline, the user must restart the pipeline
after re-authenticating with `hem auth login`.

The [`isAuthExpired()`](../authentication/troubleshooting.md#auth-expiry-detection) function at `src/auth.ts:548-607` uses heuristic pattern
matching on error codes, status fields, and message strings to detect expired
tokens across different providers.

## Integration details

### BaseAgent inheritance

Both `ArchitectureAgent` and `IndexAgent` extend [`BaseAgent`](../agent-base-and-lifecycle/overview.md), which provides:

- **Constructor**: Accepts a `Provider` instance and stores it as
  `this.provider`
- **`createSession()`**: Protected method that wraps `provider.createSession()`
  with auth-error detection

The `BaseAgent` class deliberately does not define an abstract `run()` method
because the architecture and index agents have different parameter signatures
and return types.

See: `src/agents/base-agent.ts`

### Provider interface

Both agents interact with the provider through two methods:

| Method | Purpose | Called at |
|--------|---------|----------|
| `provider.createSession()` | Create a new LLM session | Via `BaseAgent.createSession()` |
| `provider.prompt(sessionId, prompt, options)` | Send a prompt and wait for response | Each single-pass, chunk, and synthesis call |

The `{ agent: "hem-arch" }` or `{ agent: "hem-index" }` option in the prompt
call routes the request to the correct permission profile in the OpenCode server
configuration.

See: `src/providers/types.ts` for the `Provider` interface definition

### ExplorationFindings data origin

The `ExplorationFindings` type is defined at `src/types.ts:290-295`:

```
interface ExplorationFindings {
  groupId: string;  // The FileGroup.id this exploration covers
  text: string;     // Natural-language exploration report
}
```

This data is produced by the exploration agent earlier in the pipeline and passed
through the orchestrator. The `text` field contains a structured report covering:
summary, questions to answer, integrations discovered, complexity signals, style
guides found, and cross-group dependencies.

See: `src/types.ts:280-295`

## Related documentation

- [Overview](./overview.md) — pipeline position, parallel execution, shared dependencies
- [Architecture Agent](./architecture-agent.md) — `architecture.md` generation details
- [Index Agent](./index-agent.md) — `index.md` generation and TOC mechanism
- [Output Management](../terminal-ui-and-progress/output-management.md) — file scanning and TOC generation
- [Session Management](../exploration-and-documentation/session-management.md) — session lifecycle
- [Shared Type Definitions](../terminal-ui-and-progress/shared-types.md) — `ExplorationFindings`, `ProgressState`
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) — where architecture
  (step 10h) and indexing (step 10i) execute in the pipeline sequence
- [Provider Abstraction Layer](../providers/overview.md) — the `Provider` interface
  used by both agents for session creation and prompting
- [Authentication Troubleshooting](../authentication/troubleshooting.md) —
  `AuthExpiredError` and `isAuthExpired()` used during session creation and prompt
  delivery in these agents
- [Agent Base Class](../agent-base-and-lifecycle/overview.md) — `BaseAgent`
  inheritance and auth-safe session creation used by both agents
- [Resource Management](../cli-and-pipeline/resource-management.md) —
  `computeMaxConcurrency()` that determines parallel chunk session limits
- [Shared Helpers](../helpers/shared-helpers-overview.md) — `extractJSON` used
  by both agents for parsing LLM chunk summaries
