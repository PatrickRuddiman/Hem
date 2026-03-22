# Exploration Agent

The ExplorationAgent (`src/agents/exploration-agent.ts`) is a read-only LLM agent that discovers what questions the code asks. It analyzes a file group using tools (file read, grep, bash, webfetch) and produces a natural-language exploration report that informs the subsequent documentation phase. The agent operates under the `hem-explore` identity with restricted permissions that prevent it from modifying any files.

## What is the hem-explore agent?

`hem-explore` is a custom agent registered with the OpenCode server via the agent permission configuration in `createOrchestrator()`. When the ExplorationAgent sends a prompt with `agent: "hem-explore"`, the Provider routes the session to use the permissions defined for that agent identity. For how the OpenCode server is started and configured, see [Pipeline Overview -- OpenCode Server Integration](./overview.md#opencode-server-integration).

The agent's purpose is to implement:

- **FR-002**: Answer the questions code asks -- discover operational, conceptual, and architectural questions.
- **FR-013**: Tool-based exploration -- the agent reads files using tools rather than receiving file contents in the prompt.
- **FR-014**: Read-only plan mode -- the agent cannot modify files.

## Agent permissions

The `hem-explore` agent has the following permissions configured in `src/providers/opencode.ts:306-311`:

| Permission | Value | Effect |
|---|---|---|
| `edit` | `"deny"` | Cannot create, modify, or delete files |
| `bash` | `READ_ONLY_BASH` | Can run: `cat`, `head`, `tail`, `grep`, `find`, `ls`, `wc`, `file`, `tree`, `du`, `git status`, `git diff`. All other commands denied. |
| `webfetch` | `"allow"` | Can fetch external URLs (for looking up official documentation) |

Compared to the [`hem-doc` agent](./documentation-agent.md#agent-permissions), `hem-explore` lacks `edit` and `external_directory` permissions. This enforces the read-only guarantee at the server level -- even if the LLM attempts to write files, the OpenCode server rejects the tool call.

The `READ_ONLY_BASH` permission set uses glob-based matching where the last matching rule wins. The catch-all `"*": "deny"` at the end denies any command not explicitly allowed.

## How the agent works

The `ExplorationAgent.run()` method (`src/agents/exploration-agent.ts:44-78`) executes a three-step pipeline:

1. **Build prompt**: `ExplorationAgent.buildPrompt()` constructs the exploration prompt with file paths, instructions, and the expected natural-language report structure.
2. **Create session**: Calls `this.provider.createSession()` (inherited from `BaseAgent`) which internally calls `this.provider.createSession()` with auth-error handling.
3. **Send prompt and return text**: Calls `this.provider.prompt(sessionId, prompt, { agent: "hem-explore" })` and returns the raw response text wrapped in an `ExplorationFindings` object: `{ groupId: group.id, text: response }`.

There is no JSON parsing, no response validation, and no `parseResponse()` step. The exploration agent returns the LLM's natural-language text directly. This is a deliberate simplification -- the `ExplorationFindings` type (`src/types.ts:290-295`) contains only `groupId` (string) and `text` (string). Downstream consumers (primarily `DocumentationAgent.formatFindings()`) embed the text as-is into their prompts.

### Provider dispatch

The `this.provider.prompt()` call (`src/agents/exploration-agent.ts:69`) delegates to the Provider interface (`src/providers/types.ts:107-111`). The Provider internally handles:

- Sending the prompt asynchronously to the OpenCode server
- Tracking session completion (polling + SSE subagent detection)
- Reading the response messages and extracting text

Concrete implementations include `OpenCodeProvider` and [`CopilotProvider`](../providers/copilot-provider.md). The agent is decoupled from the session tracking mechanics documented in [Session Management](./session-management.md).

## buildPrompt() structure

The prompt assembled by `buildPrompt()` (`src/agents/exploration-agent.ts:93-291`) contains these sections in order:

1. **System instructions** (`exploration-agent.ts:101-129`): Explains the agent's role as a code exploration agent that discovers questions. Includes the quality standard requiring operational, conceptual, and architectural question discovery with at least 2 operational questions per integration.
2. **FR-006 (no verbatim source code)** (`exploration-agent.ts:132-150`): Strict rules that references must use file path and line number, not code snippets. Identifiers may be mentioned by name but implementations must not be reproduced.
3. **Task description** (`exploration-agent.ts:153-166`): The group label, ID, and file paths to explore. File paths only -- file contents are NOT embedded in the prompt.
4. **How to explore** (`exploration-agent.ts:169-205`): Seven-step instruction set covering file reading, integration identification, question discovery, operational question generation, complexity signal detection, style guide discovery, and cross-group dependency noting.
5. **Webfetch policy** (`exploration-agent.ts:208-219`): Rules for fetching external documentation -- only official/authoritative sources, no blog posts or Stack Overflow.
6. **Other groups** (`exploration-agent.ts:222-232`): List of all other groups (label, ID, file paths) for cross-reference awareness.
7. **Style guide reference** (`exploration-agent.ts:235-245`): Google Markdown style guide rules (ATX headings, informative links, 4-space indent, Markdown over HTML).
8. **Output format** (`exploration-agent.ts:248-288`): Expected natural-language report structure with sections for Summary, Questions to Answer, Integrations Discovered, Complexity Signals, Style Guides Found, and Cross-Group Dependencies. The prompt explicitly states: "Write clear, concise prose. Do not use JSON."

The prompt deliberately sends file paths rather than file contents. The agent is expected to use its tools (file read, grep, bash) to read files during the session. This keeps the initial prompt size small and lets the agent explore related files it discovers during analysis.

## Natural-language output format

The exploration agent produces a structured natural-language report (not JSON). The prompt instructs the LLM to organize its response into these sections:

- **Summary**: One paragraph explaining what the group does and why it exists.
- **Questions to Answer**: Key questions a reader would have, classified as operational/conceptual/architectural, with source file references and suggested answer sources.
- **Integrations Discovered**: External services, libraries, databases, APIs, or cloud services found, with type classification, source locations, official docs URLs, and at least 2 operational questions each.
- **Complexity Signals**: Patterns warranting diagrams or deeper architectural explanation, with suggested diagram types (flowchart, sequence, er, c4, or state).
- **Style Guides Found**: Linting, formatting, brand, or design system artifacts.
- **Cross-Group Dependencies**: Group IDs this code depends on or shares entities with.

The `ExplorationFindings` type (`src/types.ts:290-295`) that wraps this output is minimal:

- **`groupId`**: The `FileGroup.id` this exploration covers.
- **`text`**: The full natural-language exploration report.

There are no structured fields for questions, integrations, or complexity signals. The documentation agent receives and processes the text as-is.

## FR-006 enforcement

FR-006 (no verbatim source code in findings) is enforced **purely through prompt instructions** (`src/agents/exploration-agent.ts:132-150`). The prompt explicitly tells the agent:

- Reference code by file path and line number, NOT by embedding code snippets.
- Use prose descriptions instead of code reproduction.
- Identifiers (function names, class names) may be mentioned by name but not have their implementation reproduced.

**There is no runtime validation of FR-006 compliance.** Since the response is unstructured natural-language text, there is no programmatic way to detect embedded code. This means:

- A well-prompted model will comply because the instructions are detailed and prominent.
- A poorly-prompted or non-compliant model could return code snippets, and these would propagate to the documentation agent's prompt.
- The documentation agent has its own FR-006/FR-007 instructions that further reinforce the no-code policy. See [Documentation Agent -- Quality Standards](./documentation-agent.md#buildprompt-data-flow).

This prompt-driven approach was chosen over runtime regex-based code detection because reliably distinguishing code snippets from legitimate file path references or prose descriptions is error-prone.

## Webfetch policy

The exploration agent's prompt includes a webfetch policy section (`src/agents/exploration-agent.ts:208-219`) that governs how the agent may use the webfetch tool:

- **Allowed**: Fetching from official/authoritative sources (official documentation sites, GitHub repos of discovered integrations).
- **Allowed**: First discovering the official docs URL, then fetching it.
- **Denied**: Random blog posts, Stack Overflow, unofficial sources.
- **Fallback**: If the official source cannot be determined, note the integration without a URL.

The `hem-explore` agent has `webfetch: "allow"` at the permission level, so the policy is enforced by prompt instructions rather than tool restrictions.

## Related documentation

- [Pipeline Overview](./overview.md) -- End-to-end pipeline and how exploration feeds into documentation
- [Session Management](./session-management.md) -- SessionClient, SessionTracker, timeout handling (used internally by Provider)
- [Documentation Agent](./documentation-agent.md) -- How exploration findings are consumed by the doc agent
- [Merge Utilities](./merge-utils.md) -- How parallel exploration findings are merged
- [File Discovery & Grouping](../discovery-and-grouping/overview.md) -- How FileGroups are constructed before exploration
- [Shared Types (Discovery)](../discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` interfaces
- [Shared Types (UI)](../terminal-ui-and-progress/shared-types.md) -- `ExplorationFindings` type
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- `ExplorationDashboard` component that renders exploration progress
- [Incremental Generation](../incremental-generation/overview.md) -- How diff-scoping narrows the file set that enters exploration
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- Post-processing agent that restructures the documentation produced from exploration findings
- [LLM Grouping Agent](../discovery-and-grouping/llm-grouping-agent.md) -- Upstream agent that produces the `FileGroup[]` consumed by this agent
- [Provider Contract](../agent-base-and-lifecycle/provider-contract.md) -- The `Provider` interface that this agent consumes for session creation and prompting
- [BaseAgent Class](../agent-base-and-lifecycle/base-agent.md) -- The base class providing `createSession()` with auth-error handling
