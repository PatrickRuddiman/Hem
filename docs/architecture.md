# src — Architecture Overview

Hem is an AI-powered documentation generator that scans a source codebase and
produces a complete, cross-referenced documentation site. It exists because
writing comprehensive documentation manually is slow and inconsistent — Hem
automates the process by using LLM agents to discover what questions the code
raises and then generating documentation that answers those questions.

This page provides a system-level mental model of Hem's architecture. It covers
the pipeline stages, agent coordination model, shared infrastructure, and
cross-cutting concerns. For detailed information on any component, follow the
links to the relevant feature pages.

## System topology

The following diagram shows every major component in Hem and how they interact
during a documentation generation run.

```mermaid
graph TB
    subgraph CLI["CLI Layer"]
        Entry["index.ts<br/>Commander.js CLI"]
        AuthCmd["hem auth<br/>login / list / logout"]
    end

    subgraph Auth["Authentication"]
        AuthMod["auth.ts<br/>Credential detection<br/>First-run onboarding"]
        Prefs["~/.config/hem/<br/>preferences.json"]
        Zen["OpenCode Zen<br/>Model Catalog"]
    end

    subgraph Pipeline["Documentation Pipeline"]
        Discovery["discovery.ts<br/>File scanning"]
        Grouping["grouping.ts<br/>Heuristic grouper"]
        GroupAgent["GroupingAgent<br/>LLM grouper"]
        ExploreAgent["ExplorationAgent<br/>Question discovery"]
        DocAgent["DocumentationAgent<br/>File generation"]
    end

    subgraph PostProc["Post-Processing Agents"]
        OrgAgent["OrganizationAgent<br/>Dedup & restructure"]
        XrefAgent["CrossRefAgent<br/>Inter-doc links"]
        ArchAgent["ArchitectureAgent<br/>System overview"]
        IdxAgent["IndexAgent<br/>Landing page + TOC"]
    end

    subgraph Coordination["Parallel Coordination"]
        Arbiter["ArbiterAgent<br/>Decision coordinator"]
        Workers["N Worker Sessions"]
        BroadcastMCP["broadcast-mcp.ts<br/>MCP broadcast tool"]
        DecQueue["DecisionQueue<br/>MERGE/DELETE sequencing"]
    end

    subgraph Infra["Shared Infrastructure"]
        Session["session.ts<br/>SessionTracker<br/>promptAndWait()"]
        Types["types.ts<br/>Shared data model"]
        Resources["resources.ts<br/>Concurrency limits"]
        ServerUtils["server-utils.ts<br/>Port discovery & cleanup"]
        Orchestrator["orchestrator.ts<br/>Server lifecycle<br/>Permission model"]
        OutputMod["output.ts<br/>TOC, path safety,<br/>disk scanning"]
    end

    subgraph External["External Services"]
        SDK["OpenCode SDK<br/>@opencode-ai/sdk"]
        SSE["SSE Event Stream"]
        FastGlob["fast-glob"]
        FSWatch["Node.js fs.watch"]
    end

    Entry --> AuthMod
    Entry --> Discovery
    AuthCmd --> AuthMod
    AuthMod --> SDK
    AuthMod --> Zen
    AuthMod --> Prefs

    Discovery --> FastGlob
    Entry --> Grouping
    Entry --> GroupAgent
    GroupAgent --> Session

    Entry --> Orchestrator
    Orchestrator --> SDK
    Orchestrator --> BroadcastMCP
    Orchestrator --> Resources
    Orchestrator --> ServerUtils

    ExploreAgent --> Session
    DocAgent --> Session
    Session --> SDK

    Entry --> OrgAgent
    OrgAgent --> Arbiter
    OrgAgent --> Workers
    OrgAgent --> SSE
    Workers --> BroadcastMCP
    Arbiter --> BroadcastMCP
    OrgAgent --> DecQueue
    DecQueue --> FSWatch

    Entry --> XrefAgent
    Entry --> ArchAgent
    Entry --> IdxAgent
    IdxAgent --> OutputMod
    OutputMod --> FastGlob

    XrefAgent --> Session
    ArchAgent --> Session
    IdxAgent --> Session
```

## Pipeline data flow

Hem's pipeline executes ten phases in a strict order. Some phases overlap
(exploration and documentation run concurrently via per-group promise gates),
while post-processing phases are strictly sequential. Every phase is designed
to degrade gracefully on failure — only `AuthExpiredError` causes an immediate
abort.

```mermaid
flowchart LR
    P1["1. Parse CLI"]
    P2["2. Load preferences"]
    P3["3. Resolve model"]
    P4["4. Auth detection<br/>& first-run flow"]
    P5["5. File discovery"]
    P6["6. Grouping<br/>(LLM → heuristic fallback)"]
    P7["7. Exploration<br/>(parallel per group)"]
    P8["8. Documentation<br/>(parallel, streamed)"]
    P9["9. Post-processing<br/>(org → xref → arch → index)"]
    P10["10. Exit"]

    P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
    P7 -.->|"per-group gates"| P8
    P8 --> P9 --> P10
```

**Key pipeline behaviors:**

- **Streaming overlap**: Exploration and documentation run concurrently. Each
  group's doc agent launches as soon as its exploration finishes, receiving a
  snapshot of all accumulated findings at launch time. See
  [exploration data pipeline](exploration-and-documentation/data-pipeline.md).
- **LLM-with-fallback**: Grouping attempts the LLM path first and falls back
  to a deterministic heuristic. See
  [file discovery & grouping](file-discovery-and-grouping.md).
- **Graceful degradation**: Each post-processing phase (organization,
  cross-references, architecture, index) runs in a `try/catch` — failures
  produce warnings but do not block subsequent phases. See
  [agent failures and fallbacks](tsgs/agent-failures-and-fallbacks.md).

## Agent permission model

Hem configures seven named agent identities on the OpenCode server, each with
distinct capability profiles. A deny-all global baseline ensures any unlisted
agent has no access.

| Agent | Identity | Edit | Bash | Webfetch | Purpose |
|-------|----------|------|------|----------|---------|
| Exploration | `hem-explore` | deny | read-only | allow | Discovers questions without modifying files |
| Grouping | `hem-group` | deny | read-only | deny | Classifies files into groups |
| Documentation | `hem-doc` | allow | read-only | allow | Writes documentation files |
| Organization | `hem-org` | allow | read-only + `rm` | allow | Restructures and deduplicates docs |
| Cross-reference | `hem-xref` | allow | read-only | allow | Adds inter-document navigation links |
| Architecture | `hem-arch` | allow | read-only | allow | Generates architecture overview |
| Index | `hem-doc` | allow | read-only | allow | Generates landing page with TOC |

Writing agents are granted `external_directory: "allow"` and instructed via
prompt to only write within the destination directory. The permission
configuration is defined in `src/orchestrator.ts:144-238`.

## OpenCode server lifecycle

Hem starts **two** separate OpenCode server instances during a run, each on an
ephemeral port discovered via `findFreePort()`:

1. **Auth server** — Started at the beginning to detect credentials, inject API
   keys, and run the first-run onboarding flow. Shut down before the generation
   pipeline begins (`src/index.ts:230-291`).
2. **Generation server** — Started by `createOrchestrator()` with model
   configuration, per-agent permissions, and the broadcast MCP server
   registered. Runs for the entire pipeline duration
   (`src/orchestrator.ts:117-262`).

Both servers register a cleanup function via `trackServer()` that ensures
`server.close()` is called on `SIGINT`, `SIGTERM`, and normal process exit,
preventing zombie child processes. See
[session infrastructure](exploration-and-documentation/session-infrastructure.md)
for details on how sessions interact with servers.

## Session infrastructure

All agent-to-LLM communication flows through a shared session layer defined
in `src/session.ts`. The key components are:

- **`SessionClient` interface**: A mockable subset of the OpenCode SDK client
  used by every agent class. Defined at `src/session.ts:70-117`.
- **`SessionTracker`**: A centralized poll-based completion monitor. It polls
  `GET /session/status` once per second and resolves individual session
  promises when sessions disappear from the status map (meaning they completed).
  Handles auth expiry by rejecting all tracked sessions simultaneously.
- **`promptAndWait()`**: The async prompt helper used by every agent. Fires a
  prompt via `promptAsync()`, registers with the tracker, waits for completion,
  then reads messages to extract the response.
- **Extraction utilities**: `extractJSON()`, `extractMarkdown()`, and
  `parseRelatedFiles()` handle the messy reality of LLM responses that may
  contain preamble text, code fences, or commentary.

For the full session lifecycle and state machine, see
[session infrastructure](exploration-and-documentation/session-infrastructure.md)
and [session timeout troubleshooting](tsgs/session-timeout-and-completion.md).

## Parallel organization architecture

When the organization phase encounters more than 8 documentation files, it
switches from single-agent mode to a parallel multi-worker architecture:

```mermaid
sequenceDiagram
    participant Orch as OrganizationAgent
    participant Arb as ArbiterAgent
    participant W1 as Worker 1
    participant W2 as Worker N
    participant MCP as Broadcast MCP
    participant DQ as DecisionQueue
    participant FS as fs.watch

    Orch->>DQ: start() filesystem watcher
    Orch->>Arb: create session (file manifest)
    Orch->>W1: create session (file subset)
    Orch->>W2: create session (file subset)

    W1->>MCP: broadcast(SUGGESTION: merge A into B)
    Note over Orch: SSE intercepts broadcast
    Orch->>Arb: relay SUGGESTION from Worker 1

    Arb->>MCP: broadcast(DECISION: @org-worker-1 MERGE A INTO B)
    Note over Orch: SSE intercepts DECISION
    Orch->>DQ: handleDecision(MERGE)
    DQ->>W1: relay MERGE immediately
    DQ-->>DQ: record pending read for A

    Arb->>MCP: broadcast(DECISION: @org-worker-1 DELETE A)
    Orch->>DQ: handleDecision(DELETE)
    DQ-->>DQ: queue DELETE (blocked by MERGE)

    FS-->>DQ: file B written detected
    DQ->>W1: release queued DELETE A
```

The `DecisionQueue` solves a critical race condition: when the arbiter issues
a MERGE and DELETE for the same file, the DELETE must wait until the merge
target has been written. Three release triggers prevent permanent blocking:
filesystem watcher detection, worker completion, and a 60-second timeout.

For complete details, see [parallel coordination overview](parallel-coordination/overview.md),
[arbiter agent](parallel-coordination/arbiter-agent.md), and
[decision queue](parallel-coordination/decision-queue.md).

## Resource-aware concurrency

Hem inspects system resources at runtime to prevent overwhelming the OpenCode
server. The computation in `src/resources.ts` uses two constraints:

- **Memory**: 1 session per 512 MB of free system memory
- **CPU**: 1 session per 2 CPU cores
- **Effective limit**: `min(memoryLimit, cpuLimit)`, at least 1

The user's `--concurrency` flag is clamped to this ceiling. This limit applies
to both the exploration phase and the documentation phase via `p-limit`.

> **Container environments**: `os.freemem()` reports host memory, not cgroup
> limits. In Docker or Kubernetes, the computed limit may be higher than
> what the container can safely use.

## Key design decisions

| Decision | Rationale |
|----------|-----------|
| **OpenCode bundled as npm dependency** | Users do not need to install OpenCode globally — `npm install` is sufficient |
| **Two-phase exploration → documentation** | Question-driven docs cover operational concerns, not just surface-level descriptions |
| **Agents write files directly via edit tool** | No intermediate data format — agents have full autonomy over file naming and structure |
| **Pipeline discovers results by scanning disk** | Decouples agent output format from pipeline expectations; tolerates partial writes |
| **Free models fetched dynamically from Zen catalog** | Never hardcoded; model availability changes are handled automatically |
| **Deny-all permission baseline** | Agents only get the access they need; unlisted agents cannot modify files |
| **Two separate OpenCode servers** | Auth server is short-lived; generation server has different config (permissions, MCP) |
| **Per-group promise gates for streaming** | Exploration and documentation overlap without waiting for all explorations to finish |

## Cross-cutting concerns

### Authentication and credential management

Authentication flows through `src/auth.ts` with four possible paths: OAuth,
API key injection, free Zen models, and pre-existing credentials. The
resolved `ModelSelection` is threaded into the pipeline and consumed by
`createOrchestrator()` to configure the OpenCode server.

`AuthExpiredError` is the only error that causes immediate pipeline abort —
it propagates through the `SessionTracker` to reject all tracked sessions
simultaneously, then bubbles up through `Promise.allSettled` to the top-level
handler. All other errors degrade gracefully.

For details, see [authentication](authentication-and-preferences/authentication.md)
and [auth troubleshooting](tsgs/auth-troubleshooting.md).

### Error handling and graceful degradation

Hem uses a two-tier error strategy:

1. **Fatal errors** (`AuthExpiredError`): Immediately abort the pipeline and
   exit with code 2. User-facing messages explain what happened.
2. **Recoverable errors**: Caught per-phase, logged as warnings, and the
   pipeline continues. Failed groups produce degraded output rather than
   no output.

Exit codes: `0` = all groups succeeded, `1` = some groups failed, `2` = all
groups failed or fatal error (`src/orchestrator.ts:894-899`).

For troubleshooting specific failure modes, see:
- [agent failures and fallbacks](tsgs/agent-failures-and-fallbacks.md)
- [worker session failures](tsgs/worker-session-failures.md)
- [authentication failures during sessions](tsgs/authentication-failures-during-sessions.md)

### Filesystem path safety

All file operations enforce path safety through multiple layers:

- **Discovery**: `isPathWithin()` in `src/discovery.ts:26-39` prevents the
  destination directory from appearing in scan results, using both fast-glob
  ignore patterns and a post-hoc filter.
- **Output**: `src/output.ts` validates that write targets are within the
  destination directory before any I/O.
- **Agents**: Writing agents receive `external_directory: "allow"` but are
  instructed via prompt to confine writes to the destination directory.

See [filesystem and path safety](tsgs/filesystem-and-path-safety.md).

### Shared type system

The `src/types.ts` module defines the canonical data model consumed by every
pipeline stage. Key type relationships:

- `FileInfo` → produced by discovery, consumed by grouping
- `FileGroup` → produced by grouping, consumed by exploration and documentation
- `ExplorationFindings` → produced by exploration, consumed by documentation
  and post-processing agents
- `GenerationContext` → assembled per-group by the orchestrator, passed to each
  doc agent
- `ProgressState` → consumed by the Ink terminal dashboard and the log fallback

See [shared types](shared-types.md) and
[type reference](authentication-and-preferences/type-reference.md).

### Terminal UI

The progress dashboard (`src/progress.tsx`) has dual-mode rendering:

- **TTY environments**: Interactive Ink React component tree with spinner
  animations and per-group status rows.
- **Non-TTY / CI**: `LogDashboard` fallback that writes structured log lines
  to stdout.

Both modes consume the same `ProgressState` shape. See
[terminal UI](authentication-and-preferences/terminal-ui.md) and
[terminal UI issues](tsgs/terminal-ui-issues.md).

### User preferences persistence

Preferences are stored in `~/.config/hem/preferences.json` and contain the
selected model, free model terms acknowledgment, and last-used timestamp.
The file is read with `JSON.parse` wrapped in a try/catch — corrupted files
return `null`, triggering the first-run flow. There is no file locking
mechanism; concurrent Hem invocations could race. See
[authentication overview](authentication-and-preferences/overview.md).

## Component index

### Feature documentation

| Feature area | Overview page | Detail pages |
|---|---|---|
| File Discovery & Grouping | [Overview](file-discovery-and-grouping.md) | [Discovery](file-discovery.md), [Grouping](file-grouping.md), [LLM Grouping](llm-grouping-agent.md) |
| Exploration & Documentation | [Overview](exploration-and-documentation/overview.md) | [Exploration agent](exploration-and-documentation/exploration-agent.md), [Documentation agent](exploration-and-documentation/documentation-agent.md), [Data pipeline](exploration-and-documentation/data-pipeline.md), [Session infrastructure](exploration-and-documentation/session-infrastructure.md) |
| Authentication & Preferences | [Overview](authentication-and-preferences/overview.md) | [Authentication](authentication-and-preferences/authentication.md), [Terminal UI](authentication-and-preferences/terminal-ui.md), [Integrations](authentication-and-preferences/integrations.md), [Type reference](authentication-and-preferences/type-reference.md) |
| Parallel Coordination | [Overview](parallel-coordination/overview.md) | [Arbiter agent](parallel-coordination/arbiter-agent.md), [Organization agent](parallel-coordination/organization-agent.md), [Broadcast MCP](parallel-coordination/broadcast-mcp-server.md), [Decision queue](parallel-coordination/decision-queue.md) |
| Output & Navigation | [Overview](output-and-navigation/overview.md) | [Architecture agent](output-and-navigation/architecture-agent.md), [Index agent](output-and-navigation/index-agent.md), [Output module](output-and-navigation/output-module.md) |

### Shared infrastructure

| Module | Page |
|---|---|
| Shared types (`types.ts`) | [Shared types](shared-types.md) |
| OpenCode Session API | [Integration reference](integrations/opencode-session-api.md) |
| fast-glob | [Integration reference](integrations/fast-glob.md) |

### Troubleshooting guides

| Topic | Page |
|---|---|
| Agent failures and fallbacks | [TSG](tsgs/agent-failures-and-fallbacks.md) |
| Auth troubleshooting | [TSG](tsgs/auth-troubleshooting.md) |
| Authentication failures during sessions | [TSG](tsgs/authentication-failures-during-sessions.md) |
| Decision queue timeouts | [TSG](tsgs/decision-queue-timeouts.md) |
| File discovery issues | [TSG](tsgs/file-discovery-issues.md) |
| Filesystem and path safety | [TSG](tsgs/filesystem-and-path-safety.md) |
| JSON extraction and parse failures | [TSG](tsgs/json-extraction-and-parse-failures.md) |
| LLM grouping failures | [TSG](tsgs/llm-grouping-failures.md) |
| Session timeout and completion | [TSG](tsgs/session-timeout-and-completion.md) |
| SSE stream disconnection | [TSG](tsgs/sse-stream-disconnection.md) |
| Terminal UI issues | [TSG](tsgs/terminal-ui-issues.md) |
| Worker session failures | [TSG](tsgs/worker-session-failures.md) |
| Zen catalog failures | [TSG](tsgs/zen-catalog-failures.md) |
