# Page Template Contract

**Branch**: `002-doc-quality-standards` | **Date**: 2026-02-17
**Source File**: `src/templates.ts`

## Purpose

Defines the revised documentation page template that replaces the current template. The new template follows a WHAT/WHY/HOW structure, prohibits verbatim source code, includes integration details, Mermaid diagram placeholders, and TSG links.

This contract implements FR-004 (WHAT/WHY/HOW structure), FR-006 (no verbatim source code), FR-007 (reference by path), FR-010 (Google style guide), FR-011 (Mermaid diagrams), FR-016 (revised template), FR-018 (readable structure).

## Template Comparison

### Current Template (001)

```markdown
# {Title}

## Overview
{overview}

## Related Files
{relatedFiles}

## Detailed Explanation
{explanation}

## Usage Examples
```typescript
{examples}                    ← VIOLATES FR-006: verbatim source code
```

## Cross-References
{crossReferences}
```

### New Template (002)

```markdown
# {Title}

## Overview

{overview — WHAT this is and WHY it exists. One to three paragraphs.}

## Source Files

{sourceFiles — bullet list of paths with descriptions. No code, just paths.}

## Architecture and Design

{architectureDesign — HOW this works. Design decisions, patterns, data flow.}

{diagrams — Mermaid diagram block if complexity warrants it, with prose description.}

## Key Concepts

{keyConcepts — Domain terminology, entities, and concepts a reader needs to understand.}

## Integration Details

{integrationDetails — Answers to operational questions about integrations:
how to access dashboards, how to query data, how to rotate credentials, etc.
Only present if integrations were discovered.}

## Troubleshooting

{tsgLinks — Links to related TSG pages in the tsgs/ folder.
Only present if TSG pages exist for this topic.}

## Related Documentation

{crossReferences — Links to related feature, layer, and architecture pages.}
```

## Section Specifications

### Overview (WHAT/WHY)

- MUST be the first section after the H1 title
- MUST explain WHAT this module/feature/layer does
- MUST explain WHY it exists (what problem it solves)
- SHOULD be 1-3 paragraphs, accessible to readers unfamiliar with the codebase
- MUST NOT contain code

### Source Files

- MUST list all source files documented on this page
- Each entry: `- \`path/to/file.ts\` — brief description of the file's role`
- MUST NOT include file contents or code snippets (FR-007)

### Architecture and Design (HOW)

- MUST explain HOW the code works: design patterns, data flow, key algorithms
- SHOULD reference source files by path when explaining specific design decisions
- MAY include Mermaid diagrams when complexity warrants it
- Every Mermaid diagram MUST be accompanied by a prose description (FR-011)
- MUST NOT include verbatim source code (FR-006)

### Key Concepts

- MUST define domain terminology, entities, and concepts used in the code
- SHOULD be a list or series of short definitions
- Helps readers build a mental model before diving into implementation details

### Integration Details

- CONDITIONAL: Only present when integrations are discovered during exploration
- MUST answer operational questions about each integration (FR-002):
  - Where is data stored? How to access it?
  - How to query/monitor it?
  - How to troubleshoot it?
  - How to rotate credentials?
- SHOULD link to official documentation (URLs from exploration findings)

### Troubleshooting

- CONDITIONAL: Only present when TSG pages exist for related topics
- MUST contain links to TSG pages using relative paths (FR-005)
- Links should include a brief description of what the TSG covers

### Related Documentation

- MUST link to related feature, layer, and architecture pages
- Each entry: `- [Page Title](relative/path.md) — description of relationship`
- MUST use informative link titles, never "click here" (FR-010)

## Template Data Interface

The revised `PageTemplateData` interface in `src/templates.ts`:

```typescript
export interface PageTemplateData {
  /** Page title rendered as H1. */
  title: string;
  /** WHAT this is and WHY it exists. 1-3 paragraphs. */
  overview: string;
  /** Source files documented on this page. */
  sourceFiles: Array<{ path: string; description: string }>;
  /** HOW it works: design patterns, data flow, architecture. */
  architectureDesign: string;
  /** Mermaid diagram blocks, if complexity warrants. */
  diagrams: string | undefined;
  /** Domain terminology, entities, and key concepts. */
  keyConcepts: string;
  /** Answers to operational questions about integrations. */
  integrationDetails: string | undefined;
  /** Links to TSG pages. */
  tsgLinks: Array<{ title: string; path: string; description: string }>;
  /** Links to related documentation pages. */
  crossReferences: Array<{
    title: string;
    path: string;
    description: string;
  }>;
}
```

## TSG Page Template

TSG pages follow a different template:

```markdown
# {Title} — Troubleshooting Guide

## Symptoms

{symptoms — bullet list of observable problems that lead a reader to this guide}

## Diagnosis

{diagnosis — step-by-step instructions to identify the root cause.
MAY include diagnostic commands, queries, and scripts.}

## Resolution

{resolution — step-by-step instructions to fix the issue.
MAY include operational commands and configuration changes.}

## Prevention

{prevention — how to prevent this issue from recurring.
Links to relevant feature documentation for context.}

## Related Documentation

{crossReferences — links back to feature/layer pages}
```

### TSG Template Data Interface

```typescript
export interface TSGTemplateData {
  /** TSG title (e.g., "Database Connectivity Issues"). */
  title: string;
  /** Observable problems that lead to this guide. */
  symptoms: string[];
  /** Step-by-step diagnosis instructions (may include commands). */
  diagnosis: string;
  /** Step-by-step resolution instructions (may include commands). */
  resolution: string;
  /** How to prevent recurrence. */
  prevention: string;
  /** Links back to related feature/layer pages. */
  crossReferences: Array<{
    title: string;
    path: string;
    description: string;
  }>;
}
```

## Style Guide Rules Embedded in Template

The template and all content generated within it MUST follow:

1. **ATX headings only** — `#`, `##`, `###` syntax
2. **Single H1** — only the document title
3. **Informative link text** — `[User Feature](./features/user.md)` not `[click here](./features/user.md)`
4. **4-space nested lists** — consistent indentation
5. **Markdown over HTML** — no `<br>`, `<b>`, `<table>` where Markdown suffices
6. **No trailing whitespace** — clean line endings
7. **Blank line before and after fenced code blocks** — proper block separation
8. **Blank line before and after headings** — proper section separation
