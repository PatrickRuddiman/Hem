# Exploration Agent Prompt Contract

**Branch**: `002-doc-quality-standards` | **Date**: 2026-02-17
**Agent Name**: `hemline-explore`
**Source File**: `src/agents/exploration-agent.ts`

## Purpose

The ExplorationAgent is a read-only agent that discovers what questions the code asks. It explores a file group using tools (file read, grep, bash) and webfetch, and outputs structured findings that inform the DocumentationAgent.

This agent implements FR-002 (answer the questions code asks), FR-013 (tool-based exploration), and FR-014 (read-only plan mode).

## Permissions

| Permission | Value | Rationale |
|------------|-------|-----------|
| `edit` | `"deny"` | Read-only agent, never modifies files |
| `bash` | Allowlist (read-only commands) | Enables `cat`, `grep`, `find`, `ls`, `wc`, `file`, `tree`, `head`, `tail`, `du` |
| `webfetch` | `"allow"` | Must look up official docs for integrations discovered in code |

## Input

The prompt receives:

| Parameter | Type | Description |
|-----------|------|-------------|
| `groupId` | `string` | The file group identifier |
| `groupLabel` | `string` | Human-readable group name |
| `filePaths` | `string[]` | Paths of files in this group (NOT file contents) |
| `sourceRoot` | `string` | Absolute path to the source root directory |
| `allGroupSummaries` | `{ id: string; label: string; files: string[] }[]` | Summaries of all groups for cross-group awareness |

## Output

JSON conforming to `ExplorationFindings` (see [data-model.md](../data-model.md)):

```json
{
  "groupId": "user-feature",
  "questions": [
    {
      "question": "Where is user session data stored and how long are sessions valid?",
      "context": "Call to `redis.setex()` with TTL in `src/user/session-store.ts:34`",
      "category": "operational",
      "suggestedSource": "Redis documentation on key expiration"
    }
  ],
  "integrations": [
    {
      "name": "Redis",
      "type": "database",
      "sourceLocations": ["src/user/session-store.ts"],
      "officialDocsUrl": "https://redis.io/docs/",
      "operationalQuestions": [
        "How to monitor cache hit rates?",
        "How to flush user sessions?"
      ]
    }
  ],
  "complexitySignals": [
    {
      "type": "data-flow",
      "description": "User registration involves 3 services: AuthService, UserService, NotificationService",
      "involvedFiles": ["src/user/auth.ts", "src/user/service.ts", "src/notification/service.ts"],
      "diagramType": "sequence"
    }
  ],
  "crossGroupDependencies": ["notification-feature", "auth-feature"],
  "styleGuides": [],
  "summary": "The user feature handles registration, authentication, and session management. It integrates with Redis for session storage and sends notifications via the NotificationService."
}
```

## Prompt Template

The prompt sent to OpenCode when using the `hemline-explore` agent:

```
You are a code exploration agent. Your job is to discover what questions the code
asks — the operational, conceptual, and architectural questions that a reader
would naturally have after reading this code.

## Your task

Explore the following file group and produce structured findings.

**Group**: {groupLabel} (ID: {groupId})
**Files to explore**:
{filePaths — one per line}

**Source root**: {sourceRoot}

## How to explore

Use your tools to read and analyze the source files. Do NOT ask me to provide
file contents — read them yourself using the file read tool, grep, or bash
commands.

For each file in the group:

1. **Read the file** using the file read tool
2. **Identify integrations**: Look for imports, API calls, database connections,
   cloud service SDKs, message queue producers/consumers, HTTP clients, and any
   external dependency
3. **Ask "what questions does this raise?"**: For each integration or complex
   pattern, think about what a reader would need to know:
   - Where is data stored? How do I access it?
   - How do I query/monitor/troubleshoot this?
   - What happens when this fails?
   - How do I rotate credentials for this?
   - What are the performance characteristics?
4. **Detect complexity signals**: Look for patterns that warrant diagrams:
   - 3+ services interacting in a flow
   - 5+ database tables with relationships
   - Complex state machines or workflows
   - Cloud infrastructure configuration
5. **Find style guides**: Look for `.editorconfig`, linter configs, brand assets,
   design tokens, or style guide files
6. **Note cross-group dependencies**: If this code depends on or shares entities
   with files in other groups, note which groups

## Webfetch policy

You MAY use webfetch to look up official documentation for integrations you
discover. Rules:
- Only fetch from official/authoritative sources (e.g., official docs sites,
  GitHub repos of the integration)
- You may first discover what the official docs URL is, then fetch it
- Do NOT fetch random blog posts, Stack Overflow, or unofficial sources
- If you cannot determine the official source, note the integration without a URL

## Other groups in this project (for cross-reference awareness)

{allGroupSummaries — formatted as a list}

## Output format

Respond with a single JSON object conforming to the ExplorationFindings schema.
Do NOT wrap in markdown code fences. Return raw JSON only.

Key rules:
- Questions should be phrased as a reader would ask them, not as code comments
- Every integration must have at least 2 operational questions
- Complexity signals should suggest a specific Mermaid diagram type
- The summary should be one paragraph explaining WHAT the group does and WHY
```

## Behavioral Contract

1. The agent MUST use tools to read files — it MUST NOT ask for file contents to be provided
2. The agent MUST identify at least one question per file in the group
3. The agent MUST categorize questions as operational, conceptual, architectural, or troubleshooting
4. The agent SHOULD use webfetch to look up official docs for discovered integrations, but MUST only fetch authoritative sources
5. The agent MUST output valid JSON conforming to the `ExplorationFindings` schema
6. The agent MUST NOT modify any files (enforced by `edit: "deny"` permission)
7. The agent MUST NOT run destructive bash commands (enforced by read-only allowlist)
