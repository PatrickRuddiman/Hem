# Research: Documentation Quality Standards & Agent Prompt System

**Branch**: `002-doc-quality-standards` | **Date**: 2026-02-17
**Prerequisites**: [plan.md](./plan.md)

## Research 1: OpenCode Per-Agent Permission Model

**Decision**: Configure per-agent permissions via `Config.agent` in `createOpencode()`, giving each agent class its own permission profile (bash allowlist, webfetch policy, edit deny).

**Rationale**:
- The SDK's `Config.agent` field accepts a record of agent names → `AgentConfig` objects
- Each `AgentConfig` supports: `model`, `temperature`, `prompt`, `tools`, `maxSteps`, and `permission`
- The `permission` field on `AgentConfig` uses the same `PermissionRuleset` as the global config, allowing granular per-agent overrides
- This means `hemline-explore` can have `bash: { "cat *": "allow", ... }` while `hemline-dedup` has `bash: "deny"` — no shared global permission needed
- Agent selection happens at prompt time via `session.prompt({ body: { agent: "hemline-explore" } })`, not at session creation
- Session creation (`session.create()`) only accepts `title` and `parentID` in v1; the agent is specified per-prompt

**Alternatives considered**:
- **Single global permission with prompt-based guardrails**: Rejected. The user explicitly requires per-agent permissions enforced at the SDK level ("I don't want to trust the LLM to not be destructive"). Prompt-level instructions alone are insufficient for safety.
- **V2 session-level permissions**: V2 SDK adds `SessionCreate.body.permission` with `PermissionRuleset` (array of `{ permission, pattern, action }` rules). However, this requires SDK v2 and changes the session creation API. Using `Config.agent` works in v1 today.

## Research 2: Bash Permission Allowlist Pattern

**Decision**: Use glob-based bash permission patterns with an explicit deny-all default and granular read-only command allowlist.

**Rationale**:
- The SDK's bash permission supports an object syntax with glob patterns: `{ "grep *": "allow", "*": "deny" }`
- Pattern evaluation uses last-matching-rule-wins semantics
- The allowlist pattern for read-only agents:
  ```typescript
  bash: {
    "cat *": "allow",
    "head *": "allow",
    "tail *": "allow",
    "grep *": "allow",
    "find *": "allow",
    "ls *": "allow",
    "wc *": "allow",
    "file *": "allow",
    "tree *": "allow",
    "du *": "allow",
    "*": "deny"
  }
  ```
- This allows agents to read file contents and explore directory structure without any write capability
- Confirmed working via OpenCode documentation found in `.tmp/repomix-output.md`
- The `*` catch-all deny at the end ensures any command not explicitly allowlisted is blocked

**Alternatives considered**:
- **`bash: "deny"` with prompt instructions to use built-in tools only**: Rejected. Some exploration patterns (e.g., `wc -l`, `file --mime-type`, `tree`) are not available as built-in OpenCode tools. Restricting bash entirely limits code exploration capability.
- **`bash: "allow"` with prompt guardrails**: Rejected. The user explicitly said "I don't want to trust the LLM to not be destructive."

## Research 3: Webfetch Permission Strategy

**Decision**: Allow webfetch for exploration and documentation agents with prompt-level guardrails restricting fetches to official/authoritative sources. Deny webfetch for grouping, dedup, and merge agents.

**Rationale**:
- The ExplorationAgent and DocumentationAgent need to look up official documentation for integrations discovered in the codebase (FR-002: "answer the questions the code asks")
- For example, if code uses `AddApplicationInsights()`, the agent should be able to fetch Microsoft's official Application Insights docs to answer operational questions
- The user confirmed: "allow looking up the official source of something" — the agent can discover the official docs URL before fetching
- Prompt-level guardrails are acceptable here because the risk is wasted context window (fetching irrelevant content), not destructive action
- GroupingAgent, DeduplicationAgent, and MergeAgent operate on local data only and have no need for web access

**Alternatives considered**:
- **URL allowlist at SDK level**: Not supported by the current SDK. Webfetch permission is binary (allow/deny) or glob-pattern-based on URLs. Prompt guardrails are the practical choice.
- **Deny webfetch for all agents**: Rejected. This would prevent agents from answering operational questions about integrations, which is the core value proposition of FR-002.

## Research 4: Two-Phase Generation Pipeline

**Decision**: Split generation into Phase A (all ExplorationAgents in parallel) and Phase B (all DocumentationAgents in parallel), rather than running exploration and documentation sequentially per group.

**Rationale**:
- Context windows may not support running exploration + documentation sequentially within a single session for complex groups
- Running all exploration first collects cross-group context (e.g., shared services, common integrations) before any documentation is written
- Phase B receives ALL exploration findings, enabling each DocumentationAgent to understand cross-group relationships
- Both phases use the existing `p-limit` concurrency control (default: 5 parallel sessions)
- `Promise.allSettled()` ensures one failed exploration doesn't block others

**Pipeline**:
```
Phase A: All ExplorationAgents run in parallel (bounded by concurrency limit)
  → All groups explored concurrently
  → Findings collected: questions the code asks, integrations, dependencies, complexity signals

Phase B: All DocumentationAgents run in parallel
  → Each receives its group's exploration findings + ALL exploration findings for cross-group context
  → Uses tools to read files (NOT embedded in prompt per FR-013)
  → Fetches official docs for integration questions
```

**Alternatives considered**:
- **Sequential per-group (explore → document for each group)**: Rejected. The user said "context windows may not support sequential." Also loses cross-group context.
- **Single agent that both explores and documents**: Rejected. Separation of concerns — the exploration agent is read-only with strict permissions, the documentation agent has different constraints.

## Research 5: Agent Taxonomy and Roles

**Decision**: Six-agent taxonomy with two new agents (ExplorationAgent, MergeAgent) and four revised agents.

**Rationale**:
- **ExplorationAgent (NEW, `hemline-explore`)**: Read-only agent that discovers what questions the code asks. Uses bash allowlist for code exploration, webfetch for official docs lookup. Outputs structured findings (questions, integrations, complexity signals). Implements FR-002, FR-013, FR-014.
- **DocumentationAgent (REVISED, `hemline-doc`)**: Generates doc pages using exploration findings and tool-based file reading. No longer receives full file contents in prompt (FR-013). Webfetch allowed for official doc lookup. Template revised per FR-016.
- **ArchitectureAgent (REVISED, `hemline-arch`)**: Generates architecture overview + Mermaid diagrams (FR-011, FR-017). Bash allowlist for exploring project structure.
- **GroupingAgent (KEEP, `hemline-group`)**: Analyzes files for semantic grouping. Minimal changes — only permission model updated.
- **DeduplicationAgent (REVISED, `hemline-dedup`)**: Consolidates duplicates across pages. No bash, no webfetch.
- **MergeAgent (NEW, `hemline-merge`)**: Reads existing documentation, compares with generated content, merges cohesively (FR-008, FR-009). Bash allowlist for reading existing docs.

**Permission matrix**:

| Agent | edit | bash | webfetch |
|-------|------|------|----------|
| `hemline-explore` | deny | allowlist (read-only) | allow |
| `hemline-doc` | deny | allowlist (read-only) | allow |
| `hemline-arch` | deny | allowlist (read-only) | allow |
| `hemline-group` | deny | allowlist (read-only) | deny |
| `hemline-dedup` | deny | deny | deny |
| `hemline-merge` | deny | allowlist (read-only) | deny |

All agents have `edit: "deny"` — hemline writes output files via `fs.writeFile`, not through OpenCode edit tools.

**Alternatives considered**:
- **Single agent with different prompt templates**: Rejected. Different agents need different permissions (exploration needs webfetch + bash, dedup needs neither). Per-agent permissions require separate agent configs.
- **Three-agent model (explore + document + merge)**: Rejected. Architecture overview and dedup have sufficiently different concerns to warrant dedicated agents.

## Research 6: Existing Agent Architecture Patterns

**Decision**: Follow the established agent pattern (constructor takes `SessionClient`, `run()` builds prompt → creates session → sends prompt → parses response) for new agents.

**Rationale**:
- All 4 existing agents follow the same pattern:
  - Constructor receives a `SessionClient` (which wraps the OpenCode SDK client)
  - Static `buildPrompt()` method is a pure function (easy to unit test)
  - `run()` method creates a session, sends the prompt, and parses the response
  - Response parsing uses `JSON.parse()` on the last text part of the response
- Test pattern uses vitest with a mock `SessionClient` via `makeClient()` helper
- The `SessionClient` interface (`src/session.ts:27-54`) provides `createSession()` and `sendPrompt()`
- New agents (ExplorationAgent, MergeAgent) should follow this exact pattern for consistency
- The key change: `sendPrompt()` needs to accept an `agent` parameter to select the correct agent config

**Current SessionClient.sendPrompt signature**:
```typescript
sendPrompt(sessionId: string, prompt: string): Promise<SessionResponse>
```

**Needed signature** (to support agent selection):
```typescript
sendPrompt(sessionId: string, prompt: string, options?: { agent?: string }): Promise<SessionResponse>
```

## Research 7: Template Revision Requirements

**Decision**: Replace the current page template with a WHAT/WHY/HOW structure, remove the "Usage Examples" code block section, add TSG link sections and diagram placeholders.

**Rationale**:
- Current template (`src/templates.ts:50-70`) has a "Usage Examples" section with a TypeScript code block — this violates FR-006 (no verbatim source code)
- The current template structure is: Title → Overview → Related Files → Detailed Explanation → Usage Examples → Cross-References
- New structure should be: Title → Overview (WHAT/WHY) → Source Files → Architecture/Design (HOW, with optional Mermaid diagrams) → Key Concepts → Integration Details → Troubleshooting → Related Documentation
- TSG links should appear in feature pages, pointing to `tsgs/` folder entries
- Diagram placeholders should appear in the Architecture/Design section for complex topics
- The `PageTemplateData` interface needs to be updated to match the new template structure
