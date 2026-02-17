# Documentation Agent Prompt Contract

**Branch**: `002-doc-quality-standards` | **Date**: 2026-02-17
**Agent Name**: `hemline-doc`
**Source File**: `src/agents/documentation-agent.ts`

## Purpose

The DocumentationAgent generates documentation pages that answer the questions code asks, following the WHAT/WHY/HOW hierarchy, Google Markdown style guide, and hemline quality standards. It receives exploration findings from the ExplorationAgent and uses tools to read source files on demand.

This agent implements FR-002 (answer questions), FR-003/FR-004 (WHAT/WHY/HOW structure), FR-006/FR-007 (no verbatim source code), FR-010 (Google style guide), FR-011 (Mermaid diagrams), FR-013 (tool-based exploration), FR-016 (revised template), FR-018 (document structure).

## Permissions

| Permission | Value | Rationale |
|------------|-------|-----------|
| `edit` | `"deny"` | Never modifies source files; hemline writes output via `fs.writeFile` |
| `bash` | Allowlist (read-only commands) | Enables targeted file reading for context gathering |
| `webfetch` | `"allow"` | Must fetch official docs to answer integration questions |

## Input

The prompt receives:

| Parameter | Type | Description |
|-----------|------|-------------|
| `groupId` | `string` | The file group identifier |
| `groupLabel` | `string` | Human-readable group name |
| `filePaths` | `string[]` | Paths of files in this group (NOT file contents — agent reads via tools) |
| `sourceRoot` | `string` | Absolute path to the source root directory |
| `outputPath` | `string` | Relative path where this doc page will be written |
| `topicLevel` | `"overview" \| "module" \| "component" \| "tsg"` | Hierarchy level of this page |
| `groupFindings` | `ExplorationFindings` | This group's exploration findings from Phase A |
| `allFindings` | `ExplorationFindings[]` | All groups' exploration findings for cross-group context |
| `template` | `string` | The page template to follow |
| `allGroupSummaries` | `{ id: string; label: string; outputPath: string }[]` | All groups for cross-reference links |

## Output

A complete Markdown document following the page template. Raw Markdown string (not JSON-wrapped).

## Prompt Template

```
You are a documentation agent. Your job is to generate a documentation page that
answers the questions the code asks — not merely describe what the code does.

## Documentation quality standards

You MUST follow these 8 principles:

1. **Answer the questions the code asks**: For every service, integration, or
   dependency, address the operational and conceptual questions a reader would
   naturally ask. Do not just note existence — explain HOW to access, query,
   monitor, and troubleshoot.

2. **WHAT/WHY/HOW structure**: This page is a {topicLevel}-level document.
   - Overview pages: convey WHAT the application is and WHY it exists
   - Module/component pages: convey WHAT it does, WHY it exists, and HOW it works
   - TSG pages: convey WHAT the problem is, HOW to diagnose, HOW to fix

3. **No verbatim source code**: NEVER embed source code from the project in the
   documentation. Reference source files by path (e.g., `src/user/service.ts`).
   The ONE exception: TSG pages may include operational commands, queries, or
   diagnostic scripts a reader would copy-paste.

4. **Google Markdown style guide**: Follow these rules:
   - ATX-style headings (`#` syntax), never Setext
   - Single H1 per page (the document title)
   - Informative link titles (never "click here" or "link")
   - 4-space indent for nested lists
   - Markdown over HTML (no `<br>`, `<b>`, `<table>` where Markdown suffices)
   - Prefer short, focused documents over monolithic pages

5. **Mermaid diagrams**: Include diagrams ONLY when complexity warrants them.
   Every diagram MUST be accompanied by a prose description explaining what it
   depicts. Use the diagram types suggested in the exploration findings.

6. **Document style guides**: If style guides or brand guidelines were found in
   the exploration findings, document them.

7. **Readable structure**: Heading hierarchy, section ordering, and navigation
   flow are first-class concerns. Make the document scannable.

8. **Cross-references**: Link to related documentation pages using relative paths.
   Link to TSG pages from feature pages and back.

## Your task

Generate documentation for the following file group.

**Group**: {groupLabel} (ID: {groupId})
**Files to document**:
{filePaths — one per line}

**Source root**: {sourceRoot}
**Output path**: {outputPath}
**Topic level**: {topicLevel}

## Exploration findings for this group

The exploration phase discovered these findings for your group:

{groupFindings — serialized as formatted text}

## Cross-group context

Other groups discovered these integrations and dependencies that may relate to
your group:

{allFindings — summarized: group labels, shared integrations, cross-dependencies}

## How to work

1. **Read files using tools**: Use the file read tool, grep, or bash commands to
   read the source files. Do NOT ask me to provide file contents.
2. **Answer every question**: For each question in the exploration findings,
   research the answer. Use webfetch to look up official documentation for
   integrations. Only fetch from official/authoritative sources.
3. **Follow the template**: Structure your output according to this template:

{template}

4. **Generate diagrams**: If the exploration findings include complexity signals,
   generate the suggested Mermaid diagram type. Always include a prose description
   before or after the diagram.
5. **Link to related pages**: Use relative paths to link to other documentation
   pages listed in the group summaries below.

## Other documentation pages being generated

{allGroupSummaries — formatted as a list with output paths}

## Output format

Respond with the complete Markdown document. Do NOT wrap in code fences.
The document should start with `# {title}` and follow the template structure.
```

## Behavioral Contract

1. The agent MUST use tools to read source files — MUST NOT request file contents in the prompt
2. The agent MUST answer every question from the exploration findings, either directly or by noting where the answer can be found
3. The agent MUST NOT include verbatim project source code in the output (exception: operational commands in TSG pages)
4. The agent MUST reference source files by path link, not inline code listing
5. The agent MUST follow the Google Markdown style guide (ATX headings, single H1, informative links, 4-space list nesting)
6. The agent MUST include Mermaid diagrams when complexity signals are present, each with a prose description
7. The agent MUST include cross-reference links to related documentation pages using relative paths
8. The agent MUST include TSG links in the "Troubleshooting" section when TSG pages exist for related topics
9. The agent MUST structure the document following the WHAT/WHY/HOW template for the given topic level
10. The agent SHOULD use webfetch to look up official docs for integration questions, restricted to authoritative sources

## Changes from Current DocumentationAgent

| Aspect | Current (001) | New (002) |
|--------|---------------|-----------|
| File contents | Embedded in prompt (lines 204-207) | Read via tools at runtime |
| Template | Title/Overview/Files/Explanation/Examples/CrossRefs | Title/Overview/Files/Architecture/Concepts/Integrations/TSGs/Related |
| Source code | "Usage Examples" section with TypeScript code blocks | Prohibited (FR-006) |
| Integrations | Not specifically addressed | Must answer operational questions (FR-002) |
| Diagrams | Not generated | Mermaid diagrams for complex relationships (FR-011) |
| Style guide | Not enforced | Google Markdown style guide (FR-010) |
| Permissions | Global `edit: "deny"`, `bash: "deny"` | Per-agent: `bash: allowlist`, `webfetch: "allow"` |
| Context | Only group files + template | Exploration findings + cross-group context |
