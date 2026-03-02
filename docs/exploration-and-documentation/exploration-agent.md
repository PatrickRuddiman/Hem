# Exploration Agent

The ExplorationAgent (`src/agents/exploration-agent.ts`) is a read-only LLM agent that discovers what questions the code asks. It analyzes a file group using tools (file read, grep, bash, webfetch) and produces structured `ExplorationFindings` that inform the subsequent documentation phase. The agent operates under the `hem-explore` identity with restricted permissions that prevent it from modifying any files.

## What is the hem-explore agent?

`hem-explore` is a custom agent registered with the OpenCode server via the `config.agent` block in `createOrchestrator()` (`src/orchestrator.ts:211-217`). When the ExplorationAgent sends a prompt with `agent: "hem-explore"`, the OpenCode server routes the session to use the permissions and configuration defined for that agent identity. For how the OpenCode server is started and configured, see [Pipeline Overview -- OpenCode Server Integration](./overview.md#opencode-server-integration).

The agent's purpose is to implement:

- **FR-002**: Answer the questions code asks -- discover operational, conceptual, and architectural questions.
- **FR-013**: Tool-based exploration -- the agent reads files using tools rather than receiving file contents in the prompt.
- **FR-014**: Read-only plan mode -- the agent cannot modify files.

## Agent permissions

The `hem-explore` agent has the following permissions configured in `src/orchestrator.ts:212-217`:

| Permission | Value | Effect |
|---|---|---|
| `edit` | `"deny"` | Cannot create, modify, or delete files |
| `bash` | `READ_ONLY_BASH` | Can run: `cat`, `head`, `tail`, `grep`, `find`, `ls`, `wc`, `file`, `tree`, `du`, `git status`, `git diff`. All other commands denied. |
| `webfetch` | `"allow"` | Can fetch external URLs (for looking up official documentation) |

Compared to the [`hem-doc` agent](./documentation-agent.md#agent-permissions), `hem-explore` lacks `edit` and `external_directory` permissions. This enforces the read-only guarantee at the server level -- even if the LLM attempts to write files, the OpenCode server rejects the tool call.

The `READ_ONLY_BASH` permission set (`src/orchestrator.ts:51-65`) uses glob-based matching where the last matching rule wins. The catch-all `"*": "deny"` at the end denies any command not explicitly allowed.

## How the agent works

The `ExplorationAgent.run()` method (`src/agents/exploration-agent.ts:45-133`) executes a five-step pipeline:

1. **Build prompt**: `ExplorationAgent.buildPrompt()` constructs the exploration prompt with file paths, instructions, and the expected JSON schema.
2. **Create session**: Calls `session.create()` with title `"Hem: explore — {group.label}"`.
3. **Send prompt and wait**: Calls `promptAndWait()` with `agent: "hem-explore"` and registers with the centralized `SessionTracker`. See [Session Management -- promptAndWait()](./session-management.md#promptandwait).
4. **Extract text**: Filters response parts for `type === "text"` and joins them.
5. **Parse JSON**: Calls `parseResponse()` to validate and extract `ExplorationFindings`. Throws if parsing fails.

## buildPrompt() structure

The prompt assembled by `buildPrompt()` (`src/agents/exploration-agent.ts:148-427`) contains these sections in order:

1. **System instructions**: Explains the agent's role as a code exploration agent that discovers questions.
2. **Quality standard**: Detailed requirements for question discovery -- operational, conceptual, and architectural categories. Requires at least 2 operational questions per integration.
3. **FR-006 (no verbatim source code)**: Strict rules that `context` fields must reference code by file path and line number, not by embedding snippets. `sourceLocations` must be file paths, not code excerpts.
4. **Task description**: The group label, ID, and file paths to explore. File paths only -- file contents are NOT embedded in the prompt.
5. **How to explore**: Seven-step instruction set covering file reading, integration identification, question discovery, operational question generation, complexity signal detection, style guide discovery, and cross-group dependency noting.
6. **Webfetch policy**: Rules for fetching external documentation -- only official/authoritative sources, no blog posts or Stack Overflow.
7. **Other groups**: List of all other groups (label, ID, file paths) for cross-reference awareness.
8. **Style guide reference**: Google Markdown style guide rules (ATX headings, single H1, informative links, 4-space indent, Markdown over HTML).
9. **Output format**: Expected JSON structure with inline documentation of each field. Includes a complete example JSON object serialized via `JSON.stringify()`.

The prompt deliberately sends file paths rather than file contents. The agent is expected to use its tools (file read, grep, bash) to read files during the session. This keeps the initial prompt size small and lets the agent explore related files it discovers during analysis.

## parseResponse() validation

The `parseResponse()` method (`src/agents/exploration-agent.ts:439-537`) performs strict structural validation of the LLM's JSON response:

### Extraction

First, it calls `extractJSON()` to isolate the JSON payload from any preamble text or code fences. See [Session Management -- extractJSON()](./session-management.md#extractjson).

### Required fields

All of the following must be present and correctly typed:

- `questions` -- array
- `integrations` -- array
- `complexitySignals` -- array
- `crossGroupDependencies` -- array
- `styleGuides` -- array
- `summary` -- string

### Category validation

Each question's `category` field is validated against a fixed allowlist (`src/agents/exploration-agent.ts:467-473`):

```
validCategories = ["operational", "conceptual", "architectural"]
```

**If any single question has an unrecognized category, `parseResponse()` returns `null` and the entire parse fails.** This is a strict all-or-nothing validation -- there is no partial extraction or category fallback. The rationale is that category accuracy is essential for the documentation agent to prioritize and structure its output.

### Integration type validation

Each integration's `type` field is validated against (`src/agents/exploration-agent.ts:482-491`):

```
validTypes = ["cloud-service", "database", "messaging", "auth", "monitoring", "storage", "other"]
```

Same strict behavior: one invalid type fails the entire parse.

### Other validations

- Each question must have `question` (string), `context` (string), and `category` (string).
- Each integration must have `name` (string), `type` (string), `sourceLocations` (array), and `operationalQuestions` (array).
- Each complexity signal must have `type` (string), `description` (string), `involvedFiles` (array), and `diagramType` (string).
- Each style guide must have `name` (string), `filePath` (string), `type` (string), and `description` (string).
- Cross-group dependencies must all be strings.

### groupId fallback

The `groupId` in the response is optional. If present and a string, it is used; otherwise, the `groupId` parameter passed to `parseResponse()` is used as a fallback (`src/agents/exploration-agent.ts:522-523`).

### Failure modes

| Scenario | Behavior |
|---|---|
| LLM returns non-JSON text | `extractJSON()` returns full string, `JSON.parse()` throws, catch returns `null` |
| LLM returns valid JSON missing required fields | Field check returns `null` |
| One question has `category: "performance"` | Category validation fails, returns `null` for entire response |
| One integration has `type: "api"` | Type validation fails, returns `null` for entire response |
| LLM wraps JSON in `` ```json ``` `` fences | `extractJSON()` strips fences, parse succeeds |
| LLM prepends "Here are the findings:" before JSON | `extractJSON()` strategy 2 (brace matching) isolates the JSON |

## FR-006 enforcement

FR-006 (no verbatim source code in findings) is enforced **purely through prompt instructions** (`src/agents/exploration-agent.ts:191-216`). The prompt explicitly tells the agent:

- `context` fields must be file path + line number references, not code snippets.
- `sourceLocations` must be file paths, not code excerpts.
- Prose descriptions should replace code reproduction.
- Identifiers (function names, class names) may be mentioned by name but not have their implementation reproduced.

**There is no runtime validation of FR-006 compliance.** The `parseResponse()` method validates JSON structure and category/type enums but does not inspect `context` or `sourceLocations` values for embedded code. This means:

- A well-prompted model will comply because the instructions are detailed and prominent.
- A poorly-prompted or non-compliant model could return code snippets in `context` fields, and these would pass validation and propagate to the documentation agent's prompt.
- The documentation agent has its own FR-006/FR-007 instructions that further reinforce the no-code policy. See [Documentation Agent -- Quality Standards](./documentation-agent.md#buildprompt-data-flow).

This prompt-driven approach was chosen over runtime regex-based code detection because reliably distinguishing code snippets from legitimate file path references or prose descriptions is error-prone.

## Webfetch policy

The exploration agent's prompt includes a webfetch policy section (`src/agents/exploration-agent.ts:308-319`) that governs how the agent may use the webfetch tool:

- **Allowed**: Fetching from official/authoritative sources (official documentation sites, GitHub repos of discovered integrations).
- **Allowed**: First discovering the official docs URL, then fetching it.
- **Denied**: Random blog posts, Stack Overflow, unofficial sources.
- **Fallback**: If the official source cannot be determined, note the integration without a URL.

The `hem-explore` agent has `webfetch: "allow"` at the permission level, so the policy is enforced by prompt instructions rather than tool restrictions.

## ExplorationFindings output

The parsed output conforms to the [`ExplorationFindings`](../terminal-ui-and-progress/shared-types.md#explorationfindings-and-its-consumers) type defined in `src/types.ts`. Key fields:

- **`questions`**: Array of `CodeQuestion` objects with `question`, `context`, `category`, and optional `suggestedSource`.
- **`integrations`**: Array of `IntegrationDiscovery` objects with `name`, `type`, `sourceLocations`, optional `officialDocsUrl`, and `operationalQuestions`.
- **`complexitySignals`**: Array of `ComplexitySignal` objects with `type`, `description`, `involvedFiles`, and `diagramType`. These inform the documentation agent about where Mermaid diagrams should be generated.
- **`crossGroupDependencies`**: Array of group ID strings identifying other groups this code depends on.
- **`styleGuides`**: Array of `StyleGuideReference` objects for discovered style guides, linters, formatters, and brand assets.
- **`summary`**: Single paragraph explaining what the group does and why.

## Related documentation

- [Pipeline Overview](./overview.md) -- End-to-end pipeline and how exploration feeds into documentation
- [Session Management](./session-management.md) -- SessionClient, promptAndWait(), extractJSON()
- [Documentation Agent](./documentation-agent.md) -- How exploration findings are consumed by the doc agent
- [File Discovery & Grouping](../discovery-and-grouping/overview.md) -- How FileGroups are constructed before exploration
- [Shared Types (Discovery)](../discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` interfaces
- [Shared Types (UI)](../terminal-ui-and-progress/shared-types.md) -- `ExplorationFindings` type hierarchy and consumers
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- `ExplorationDashboard` component that renders exploration progress
- [Incremental Generation](../incremental-generation/overview.md) -- how diff-scoping narrows the file set that enters exploration
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- post-processing agent that restructures the documentation produced from exploration findings
- [LLM Grouping Agent](../discovery-and-grouping/llm-grouping-agent.md) -- upstream agent that produces the `FileGroup[]` consumed by this agent
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- debugging the parallel organization pass that processes doc output downstream
- [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md) -- broadcast tool used in the downstream organization phase
