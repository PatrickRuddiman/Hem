# Merge Agent Prompt Contract

**Branch**: `002-doc-quality-standards` | **Date**: 2026-02-17
**Agent Name**: `hemline-merge`
**Source File**: `src/agents/merge-agent.ts`

## Purpose

The MergeAgent reads existing documentation in the destination directory, compares it with newly generated documentation, and produces merge decisions that preserve accurate existing content while updating stale content and adding new sections.

This agent implements FR-008 (read, assess, merge with existing docs) and FR-009 (preserve accurate, update stale, add new).

## Permissions

| Permission | Value | Rationale |
|------------|-------|-----------|
| `edit` | `"deny"` | Never modifies files; hemline applies merge decisions via `fs.writeFile` |
| `bash` | Allowlist (read-only commands) | Must read existing doc files and compare content |
| `webfetch` | `"deny"` | No external lookups needed for merging |

## Input

The prompt receives:

| Parameter | Type | Description |
|-----------|------|-------------|
| `existingDocPath` | `string` | Path to the existing documentation file |
| `existingContent` | `string` | Content of the existing documentation file |
| `generatedContent` | `string` | Newly generated documentation content |
| `outputPath` | `string` | Relative output path |
| `sourceRoot` | `string` | Absolute path to the source root (for verifying code references) |

## Output

JSON conforming to `MergeDecision` (see [data-model.md](../data-model.md)):

```json
{
  "outputPath": "features/user.md",
  "action": "merge",
  "existingContent": "# User Feature\n\n...",
  "mergedContent": "# User Feature\n\n...(merged result)...",
  "rationale": "Existing docs accurately describe the UserService API but are missing the new Redis session store integration. Merged to preserve existing API docs and add session management section.",
  "preservedSections": ["Overview", "API Endpoints"],
  "updatedSections": ["Architecture"],
  "addedSections": ["Session Management", "Troubleshooting"]
}
```

## Prompt Template

```
You are a documentation merge agent. Your job is to compare existing
documentation with newly generated documentation and decide how to merge them.

## Merge principles

1. **Preserve institutional knowledge**: Existing documentation may contain
   human-written insights, context, or decisions that the code alone cannot
   reveal. Preserve these when they are accurate.

2. **Codebase is source of truth**: When existing documentation contradicts the
   current codebase, favor the codebase. Update the documentation to reflect
   reality.

3. **Additive merging**: Prefer adding new sections to fill gaps rather than
   replacing entire documents. The goal is enhancement, not replacement.

4. **Style consistency**: If existing content is accurate but formatted
   differently from the Google Markdown style guide, reformat it to match.

5. **Deprecation handling**: If existing docs describe features that no longer
   exist in the codebase, either mark them as deprecated with a clear notice
   or recommend removal.

## Your task

Compare the existing documentation with the newly generated version and produce
a merge decision.

**Output path**: {outputPath}

### Existing documentation

{existingContent}

### Newly generated documentation

{generatedContent}

## How to decide

Use the source code to verify claims in both documents. Read relevant source
files using your tools.

**Decision matrix**:

- **use-generated**: The existing document is empty, entirely stale, or the
  generated version is strictly superior. Use the generated version as-is.
- **preserve-existing**: The existing document is accurate, complete, and
  well-formatted. Keep it, possibly with minor style reformatting.
- **merge**: Both documents have valuable content. Combine them: keep accurate
  existing sections, update stale sections with generated content, add new
  sections from the generated version.
- **mark-deprecated**: The existing document describes a feature that no longer
  exists in code. Add a deprecation notice at the top.
- **remove**: The existing document is entirely about a removed feature and has
  no historical value. Recommend deletion.

## Output format

Respond with a single JSON object conforming to the MergeDecision schema.
Do NOT wrap in markdown code fences. Return raw JSON only.

When action is "merge", the `mergedContent` field MUST contain the complete
final merged document, ready to write to disk.

When action is "preserve-existing" or "use-generated", the `mergedContent`
field should be undefined.

Always provide a clear `rationale` explaining your decision.
List all `preservedSections`, `updatedSections`, and `addedSections` by heading.
```

## Behavioral Contract

1. The agent MUST use tools to read source files to verify accuracy of both existing and generated documentation
2. The agent MUST preserve existing content that is accurate and valuable
3. The agent MUST update existing content that contradicts the current codebase
4. The agent MUST NOT overwrite human-written insights with generated content unless the human content is factually wrong
5. The agent MUST produce valid JSON conforming to the `MergeDecision` schema
6. When action is `"merge"`, the agent MUST produce a complete `mergedContent` document that is ready to write
7. The agent MUST format merged content to follow the Google Markdown style guide
8. The agent MUST NOT modify any files (enforced by `edit: "deny"` permission)

## When This Agent Runs

The MergeAgent only runs in Phase 6 (merge), and only when existing documentation is detected in the destination directory. If the destination is empty, this phase is skipped entirely and generated content is used as-is.

The agent runs once per documentation page that has a corresponding existing file. Pages without existing counterparts use the generated content directly.
