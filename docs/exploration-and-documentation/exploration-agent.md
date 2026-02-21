# Exploration Agent

The ExplorationAgent uses an LLM via an OpenCode session to discover what
questions source code raises. It produces structured `ExplorationFindings` that
drive the subsequent documentation phase.

## What it does

For each file group, the ExplorationAgent:

1. Builds a structured prompt containing file paths (not file contents).
2. Sends the prompt to an OpenCode session using the `hem-explore` agent.
3. The LLM reads file contents itself via tools (read, glob, grep, bash).
4. Parses the JSON response into validated `ExplorationFindings`.

The agent discovers:

- **Questions** categorized as operational, conceptual, architectural, or
    troubleshooting.
- **Integrations** with external services, databases, and libraries.
- **Complexity signals** indicating where Mermaid diagrams would be valuable.
- **Cross-group dependencies** linking related file groups.
- **Style guides** found in the codebase (linters, formatters, brand guides).

## Why file paths instead of file contents?

The prompt contains file paths but NOT file contents (noted at
`exploration-agent.ts:10-11`). This is by design:

- **Context window efficiency**: File contents would consume most of the LLM's
    context window, leaving little room for the system prompt and output.
- **Tool-based exploration**: The `hem-explore` agent has access to file reading
    tools (read, glob, grep, bash via `READ_ONLY_BASH`). The LLM reads files
    on-demand and can selectively explore related files not in the group.
- **Deeper analysis**: The LLM can follow imports, search for related patterns,
    and explore the codebase dynamically rather than being limited to a static
    snapshot.

## The hem-explore agent

`hem-explore` is a custom OpenCode agent configured at server startup in
`src/orchestrator.ts:211-217`. It is defined in the `config.agent` section
passed to `createOpencode()`:

```text
Agent name:    hem-explore
Permissions:
  edit:        deny          (read-only — cannot modify files)
  bash:        READ_ONLY_BASH (cat, head, tail, grep, find, ls, wc, file, tree, du, git status, git diff)
  webfetch:    allow         (can fetch official documentation URLs)
```

OpenCode custom agents are configured via the `config.agent` section in the
SDK's `createOpencode()` call or in `opencode.json`. Each agent gets a unique
name, a mode (primary or subagent), and per-agent permission overrides. The
`hem-explore` agent is a subagent that inherits the global deny-all permission
baseline and receives only the specific permissions listed above.

Key differences from `hem-doc`:
- Cannot edit or write files (`edit: "deny"`).
- Cannot run arbitrary bash commands (only read-only commands allowed).
- Same webfetch access for fetching official documentation.

## How to configure tool permissions

Agent permissions are configured in the `config.agent` block when calling
`createOpencode()` from `@opencode-ai/sdk`. The structure is:

```text
config.agent["hem-explore"] = {
  permission: {
    edit: "allow" | "ask" | "deny",
    bash: "allow" | "deny" | { "pattern *": "allow" | "deny" },
    webfetch: "allow" | "ask" | "deny",
    external_directory: "allow" | "ask" | "deny"
  }
}
```

The global `config.permission` block sets a deny-all baseline. Per-agent
overrides in `config.agent` take precedence. See the
[OpenCode permissions documentation](https://opencode.ai/docs/permissions/) for
the full pattern-matching syntax.

To verify that an agent has the correct tool access before running the pipeline,
enable `--verbose` mode. The orchestrator logs the OpenCode server startup
configuration. You can also call `GET /agent` on the running OpenCode server to
list all configured agents and their permissions.

Where agent definitions are stored: In Hem's case, agents are defined
programmatically via the SDK's `config.agent` parameter at
`src/orchestrator.ts:211-237`. They are not stored as markdown files on disk.
The OpenCode server creates these agents dynamically at startup.

## Pipeline execution

The exploration phase is orchestrated by `runExploration()` in
`src/orchestrator.ts:354-491`:

1. Each group runs as an independent async task via `p-limit` for concurrency
   control.
2. All groups execute in parallel up to the configured concurrency limit.
3. Results are collected via `Promise.allSettled` — failed explorations produce
   warnings but do not abort the pipeline.
4. An `onGroupComplete` callback fires as each group finishes, enabling the
   streaming pipeline to launch doc agents eagerly.

## ExplorationFindings schema

The output is an `ExplorationFindings` object defined in `src/types.ts:326-341`:

| Field | Type | Description |
|-------|------|-------------|
| `groupId` | `string` | The FileGroup.id this exploration covers |
| `questions` | `CodeQuestion[]` | Questions the code raises |
| `integrations` | `IntegrationDiscovery[]` | External services and dependencies |
| `complexitySignals` | `ComplexitySignal[]` | Indicators for diagrams |
| `crossGroupDependencies` | `string[]` | IDs of related file groups |
| `styleGuides` | `StyleGuideReference[]` | Style/brand guides found |
| `summary` | `string` | One-paragraph summary |

Each `CodeQuestion` includes:
- `question`: The question phrased as a reader would ask it.
- `context`: File path + line number reference (no verbatim code per FR-006).
- `category`: One of `operational`, `conceptual`, `architectural`, `troubleshooting`.
- `suggestedSource`: Where the answer might be found.

Each `IntegrationDiscovery` includes:
- `name`, `type`, `sourceLocations`, `officialDocsUrl`, `operationalQuestions`.

## Response parsing and validation

The static `parseResponse()` method at `exploration-agent.ts:439-537` validates
the LLM's JSON response with strict type checking. It returns `null` (causing
the pipeline to throw) if any of the following are true:

- The response is not valid JSON (after extraction via `extractJSON()`).
- The parsed object is not a non-null object.
- Any required array field (`questions`, `integrations`, `complexitySignals`,
    `crossGroupDependencies`, `styleGuides`) is missing or not an array.
- The `summary` field is missing or not a string.
- Any question lacks `question`, `context`, or `category` fields.
- Any question's `category` is not one of the four valid values.
- Any integration lacks `name`, `type`, `sourceLocations`, or
    `operationalQuestions`.
- Any integration's `type` is not one of the seven valid values.
- Any complexity signal lacks `type`, `description`, `involvedFiles`, or
    `diagramType`.
- Any cross-group dependency is not a string.
- Any style guide lacks `name`, `filePath`, `type`, or `description`.

If the LLM's `groupId` field differs from the expected value, the parser uses
the LLM's value (trusting the response). If no `groupId` is present, it falls
back to the expected group ID.

For JSON extraction strategy details, see the
[JSON extraction TSG](../tsgs/json-extraction-and-parse-failures.md).

## Error handling

- **AuthExpiredError**: Checked at session creation (`exploration-agent.ts:71-76`)
    and during prompting. Auth failures propagate immediately and abort the
    entire pipeline.
- **Session creation failure**: Throws with a descriptive error including the
    group ID.
- **Parse failure**: Throws with a message indicating the model did not return
    valid JSON.
- **Transient errors**: Handled at the orchestrator level — individual group
    failures are logged as warnings and the pipeline continues.

## Related pages

- [Overview](./overview.md) — high-level pipeline description
- [Documentation Agent](./documentation-agent.md) — consumes ExplorationFindings
- [Session Infrastructure](./session-infrastructure.md) — promptAndWait and JSON extraction
- [Data Pipeline & Architecture](./data-pipeline.md) — sequence diagrams
- [JSON Extraction & Parse Failures TSG](../tsgs/json-extraction-and-parse-failures.md)
- [Authentication Failures TSG](../tsgs/authentication-failures-during-sessions.md)
