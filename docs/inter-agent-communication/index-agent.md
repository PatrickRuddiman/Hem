# Index Agent

The `IndexAgent` generates a narrative `index.md` landing page for the
documentation site. It is a post-processing agent that runs after the
architecture agent, producing a project description, reading guide, and key
concepts section alongside a `<!-- TOC -->` placeholder that the pipeline
replaces with a procedurally generated table of contents.

## What it does

The index agent is the final LLM-powered step in Hem's eight-phase pipeline
(phase 8). It reads all generated documentation files and [exploration findings](../terminal-ui-and-progress/shared-types.md#explorationfindings-and-its-consumers),
then writes a single `index.md` file to the destination directory using the
OpenCode edit tool.

The generated `index.md` contains:

1. **Project title** as the single H1 heading
2. **Project description** (1-3 paragraphs derived from exploration findings)
3. **Key concepts and terminology** for domain-specific terms
4. **Reading guide** that orients readers and links to the architecture overview
5. **`<!-- TOC -->` placeholder** where the procedural link list is injected

The agent does not generate its own file-by-file navigation links. Instead,
the `<!-- TOC -->` placeholder is replaced after the agent finishes by the
output module's `replaceTocPlaceholder()` function (see
[Output Management](../terminal-ui-and-progress/output-management.md#the---toc---placeholder-mechanism)).

See: `src/agents/index-agent.ts`

## Agent identity and permissions

The `IndexAgent` does **not** have its own registered agent entry in the
OpenCode server configuration. Instead, it reuses the `hem-arch` agent
permissions by passing `agent: "hem-arch"` to `promptAndWait()`:

```
promptAndWait(client, sessionId, prompt, {
    agent: "hem-arch",
    tracker,
    label: "index-overview",
})
```

This means the index agent session inherits the same tool access and write
permissions as the architecture agent. Since both agents write to the
destination directory and need the edit tool, sharing the agent definition
avoids unnecessary configuration duplication.

The session is labeled `"index-overview"` for tracking purposes in the
`SessionTracker` (see
[Session Management](../exploration-and-documentation/session-management.md#sessionclient-interface)). The [progress dashboard](../terminal-ui-and-progress/progress-dashboard.md) renders this as the `indexing` phase row.

See: `src/agents/index-agent.ts:106-111`

## Prompt structure

The static `buildPrompt()` method constructs the full prompt from an
`IndexPromptParams` object. The prompt is divided into 10 sections:

| Section | Content |
|---------|---------|
| System instructions | Role definition, edit tool requirement, no raw Markdown output |
| Destination | Absolute path where `index.md` should be written |
| TOC placeholder | Instructions to include `<!-- TOC -->` exactly once, with example |
| Content guidelines | What to include: title, description, key concepts, reading guide |
| Quality standards | Google Markdown style guide, no verbatim source code, concise |
| Generated doc files | Full list of documentation files for the agent to read |
| Exploration findings | All `ExplorationFindings` with group IDs and summaries |
| File groups | All `ArchGroupSummary` objects (group labels and IDs) |
| How to work | Step-by-step workflow: read docs, read architecture, write index |
| When done | Stop after writing; no JSON manifest or structured output |

### Input types

The `IndexPromptParams` interface defines the required inputs:

| Field | Type | Source |
|-------|------|--------|
| `projectName` | `string` | CLI `--name` flag or inferred from directory name |
| `destinationPath` | `string` | Absolute path to the documentation output directory |
| `allDocFiles` | `string[]` | Result of `scanDocFiles()` from the [output module](../terminal-ui-and-progress/output-management.md#file-scanning) |
| `allFindings` | `ExplorationFindings[]` | Accumulated from all exploration agent runs |
| `allGroupSummaries` | `ArchGroupSummary[]` | Produced by the architecture agent |

See: `src/agents/index-agent.ts:31-37` and `src/agents/index-agent.ts:124-283`

## Execution flow

```mermaid
flowchart TD
    START["IndexAgent.run()"] --> BUILD["buildPrompt(params)"]
    BUILD --> CREATE["client.session.create()"]
    CREATE -->|error| AUTH_CHECK{"isAuthExpired?"}
    AUTH_CHECK -->|yes| THROW_AUTH["throw AuthExpiredError"]
    AUTH_CHECK -->|no| THROW_ERR["throw Error"]
    CREATE -->|success| PROMPT["promptAndWait()<br/>agent: hem-arch"]
    PROMPT --> DONE["Agent writes index.md<br/>with &lt;!-- TOC --&gt; placeholder"]
    DONE --> PIPELINE["Pipeline reads index.md"]
    PIPELINE --> REPLACE["replaceTocPlaceholder()<br/>injects link list"]
    REPLACE --> WRITE["writeTableOfContents()<br/>writes final index.md"]
```

The pipeline steps after the agent finishes (PIPELINE, REPLACE, WRITE) are
handled by the orchestrator, not by the `IndexAgent` class itself. The agent's
responsibility ends when `promptAndWait()` resolves.

See: `src/agents/index-agent.ts:61-116`

## TOC placeholder replacement

After the index agent writes `index.md`, the pipeline:

1. Reads back the file content
2. Calls `scanDocFiles()` to get the current file list
3. Calls `generateTocLinkList()` to produce the navigation links
4. Calls `replaceTocPlaceholder()` to inject the links into the content

If the agent's output contains `<!-- TOC -->`, it is replaced in place. If the
placeholder is missing (agent error or omission), the link list is appended to
the end of the file as a fallback.

If the agent fails entirely (session error, auth expiration), the pipeline falls
back to `generateTableOfContents()`, which produces a fully procedural index
with no narrative content.

See: `src/output.ts:277-287` (`replaceTocPlaceholder`) and
`src/output.ts:155-178` (`generateTableOfContents`)

## Auth error handling

The `IndexAgent` checks for authentication expiration at two points:

1. **Session creation**: If `client.session.create()` throws or returns an
   error, `isAuthExpired()` is called to detect HTTP 401/403 status codes,
   string error codes (`unauthorized`, `forbidden`, `authentication_error`,
   `invalid_api_key`, `expired_token`), and message substring matching.
2. **Error response**: If the API returns an error object instead of throwing,
   the same check is applied to the error object.

In both cases, an `AuthExpiredError` is thrown with the provider name set to
`"the configured provider"`. This error propagates up to the orchestrator,
which can then prompt the user to re-authenticate.

The `promptAndWait()` call also performs its own auth expiration checks
internally at every API boundary (see
[Session Management](../exploration-and-documentation/session-management.md)).

See: `src/agents/index-agent.ts:77-98` and `src/auth.ts`

## Failure modes

| Scenario | Behavior |
|----------|----------|
| Auth expired before session creation | `AuthExpiredError` thrown, pipeline falls back to procedural TOC |
| Session creation fails (non-auth) | Generic error thrown, pipeline falls back to procedural TOC |
| Agent does not include `<!-- TOC -->` | Link list is appended at the end of the file |
| Agent writes malformed Markdown | File is used as-is with TOC injected; no validation step |
| Agent times out (`MAX_PROMPT_TIMEOUT_MS`) | `promptAndWait` throws after 30 minutes, pipeline falls back |
| `promptAndWait` returns empty response | `index.md` may be incomplete; procedural TOC still injected |

## Relationship to other post-processing agents

The index agent is one of three post-processing agents that run after the
main documentation generation phase:

| Agent | Phase | Purpose |
|-------|-------|---------|
| [Organization Agent](organization-agent.md) | 5 | Deduplicates, restructures, and renames files |
| Cross-reference Agent | 6 | Injects cross-links between documentation pages |
| Architecture Agent | 7 | Generates the system-level `architecture.md` overview |
| **Index Agent** | **8** | Generates the `index.md` landing page |

The index agent runs last because it needs the final file list (after
organization and cross-referencing) and the architecture overview (for its
reading guide section). The [arbiter agent](arbiter-agent.md) may issue final DECISION directives during its wrap-up phase that affect the file set before the index agent runs.

## Related documentation

- [Output Management](../terminal-ui-and-progress/output-management.md) -- TOC generation, placeholder replacement, and file scanning
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAndWait()` and `SessionTracker` used by this agent
- [Organization Agent](organization-agent.md) -- upstream post-processing that restructures files before indexing
- [Arbiter Agent](arbiter-agent.md) -- coordination agent whose wrap-up may affect the file set before indexing
- [Overview](overview.md) -- inter-agent communication architecture
- [Decision Queue](decision-queue.md) -- sequencing layer for MERGE/DELETE decisions that affect the final file set
- [Broadcast MCP Server](broadcast-mcp-server.md) -- broadcast tool used by agents during the organization phase that precedes indexing
- [Incremental Generation](../incremental-generation/overview.md) -- how the pipeline determines which files need re-documentation before this agent runs
- [Exploration & Documentation Pipeline](../exploration-and-documentation/overview.md) -- the upstream generation phases whose output feeds into post-processing
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- terminal UI that renders the `indexing` phase row driven by this agent
- [Shared Type Definitions](../terminal-ui-and-progress/shared-types.md) -- `ExplorationFindings` and `ProgressState` types consumed by this agent
- [Troubleshooting](troubleshooting.md) -- debugging post-processing agents including session and auth issues
