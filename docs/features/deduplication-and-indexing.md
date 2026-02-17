# Deduplication & Cross-Reference Indexing

## Overview

The deduplication and cross-reference indexing subsystem detects redundant explanations across generated documentation pages and consolidates them into canonical references. It operates in three phases: (1) embedding page sections into an ephemeral Vectra vector index using content-derived fingerprints, (2) querying for cross-page similarity to identify duplicate concept clusters, and (3) using an LLM agent to rewrite affected pages so that redundant sections are replaced with brief summaries and cross-reference links to the canonical source. A companion topic index generator aggregates all extracted concepts into an alphabetical lookup document.

## Related Files

- **`dedup.ts`** — Core deduplication module. Creates an ephemeral Vectra `LocalIndex`, converts content to deterministic vectors via SHA-256 hashing, parses page sections from Markdown headings, extracts concepts (PascalCase, camelCase, backtick-wrapped, and capitalised multi-word terms), embeds sections into the index, and queries for cross-page duplicates above a similarity threshold.

- **`agents/deduplication-agent.ts`** — LLM-assisted agent that consumes duplicate clusters from `dedup.ts`, selects a canonical page per cluster, builds a consolidation prompt, sends it to an OpenCode session, parses the rewritten pages from the response, updates page content and cross-references, and writes modified pages back to disk.

- **`agents/architecture-agent.ts`** — LLM-assisted agent that generates the top-level `architecture.md` document. Relevant here because it consumes the same `DocumentationPage` and `DocumentationPlan` structures and demonstrates the shared session/prompt/extract pattern used by the deduplication agent.

- **`output.ts`** — Destination directory management and structural document generation. Contains `generateTopicIndex()` which aggregates concepts from `PageSection.concepts` and `CrossReference` entries into an alphabetical topic index, and `generateTableOfContents()` which renders the navigation hierarchy. Both consume the cross-reference data produced by the deduplication pipeline.

## Detailed Explanation

### Content Fingerprinting and Vector Representation

The system does not use a full embedding model. Instead, `dedup.ts` implements a deterministic content-to-vector transformation based on SHA-256 hashing. The `contentToVector()` function hashes the input text with multiple round-specific salts (`"0:content"`, `"1:content"`, etc.), producing a 128-dimensional vector where each byte of each hash digest is mapped from `[0, 255]` to `[-1, 1]`. This means identical content always produces the same vector (cosine similarity ~1.0), while different content produces divergent vectors. This is a fingerprint, not a semantic embedding — the LLM handles actual semantic comparison downstream.

### Ephemeral Index Lifecycle

`createDedupIndex()` provisions a Vectra `LocalIndex` in a randomly-named subdirectory under `os.tmpdir()`. The returned `DedupIndex` object exposes `addItem()` and `query()` closures that handle vector generation and metadata flattening internally. After the deduplication pipeline completes, `cleanupIndex()` removes the temporary directory. This ephemeral design means no persistent state leaks between runs.

### Section Parsing and Concept Extraction

`parseSections()` splits a `DocumentationPage` on H2 headings (`## ...`), producing `PageSection` objects with a slugified `id`, the heading text, body content, and extracted concepts. Content before the first H2 (typically the page title) is discarded.

`extractConcepts()` identifies four categories of terms:
1. **Backtick-wrapped identifiers** — e.g., `` `AuthState` ``, `` `user.getName()` ``
2. **PascalCase identifiers** — e.g., `UserService`, `DocumentationPage`
3. **camelCase identifiers** — e.g., `getUser`, `handleAuth`
4. **Capitalised multi-word terms** — e.g., "Data Model", "User Service" (leading articles like "The" are stripped)

These concepts serve as the grouping key when clustering duplicates.

### Embedding Pipeline

`embedSections()` iterates all pages, calls `parseSections()` on each, then adds every section to the Vectra index via `dedupIndex.addItem()`. The vector ID follows the convention `{pageTopicId}::{sectionSlug}` (e.g., `auth-module::token-refresh`). After embedding, each page's `sections` field is updated in place with the parsed sections including their `vectorId`.

### Duplicate Detection

`findDuplicates()` queries the index for each embedded section, retrieving the top 5 most similar items. It filters out self-matches, same-page matches, and matches below the 0.85 similarity threshold. Remaining pairs are grouped by shared concepts: if two similar sections from different pages share at least one extracted concept, they are clustered under that concept name. If no concepts overlap, the section heading slug is used as the cluster key. Only clusters spanning two or more distinct pages are returned.

### LLM-Assisted Consolidation

The `DeduplicationAgent` processes each `DuplicateCluster`:

1. **Canonical selection** — The section with the longest content becomes the canonical source for that concept.
2. **Prompt construction** — `buildPrompt()` produces a structured prompt that identifies the canonical page/section and provides the full Markdown content of each affected page. The prompt instructs the LLM to replace duplicate explanations with a 1–2 sentence summary followed by a cross-reference link in the format `[See: concept](path#section)`.
3. **Response parsing** — `parseResponse()` splits the LLM's response on `---PAGE: <pageId>---` delimiters to extract each rewritten page's content, stripping any wrapping Markdown code fences.
4. **Page update** — Updated content is written back to the page object, the page status is set to `"deduped"`, sections are re-parsed, and a `CrossReference` record is added (with deduplication to avoid duplicate entries).
5. **Disk write** — Modified pages are written back to the destination directory.

Error handling is deliberately lenient: session creation and prompt failures for individual clusters are logged but do not halt the pipeline, since deduplication is a best-effort enhancement. However, `AuthExpiredError` is always re-thrown to surface authentication issues.

### Topic Index Generation

`generateTopicIndex()` in `output.ts` aggregates all concepts from two sources:
- `PageSection.concepts` arrays (extracted during section parsing)
- `CrossReference` entries (produced by the deduplication agent)

Cross-references associate concepts with both the source and target pages. The result is an alphabetically sorted Markdown list where each concept links to every page that discusses it, using first-seen casing as the display name.

### Design Patterns

- **Agent pattern** — Both `DeduplicationAgent` and `ArchitectureAgent` follow the same structure: constructor accepts a `SessionClient`, `run()` orchestrates the pipeline, and static helper methods (`buildPrompt`, `parseResponse`/`extractMarkdown`) are pure functions suitable for unit testing.
- **Ephemeral infrastructure** — The Vectra index is created and destroyed within a single run, avoiding persistent state management.
- **Graceful degradation** — Dedup failures are non-fatal; the pipeline continues with un-deduplicated pages.
- **In-place mutation** — Pages are updated in place via the `pageMap` lookup, and the same array reference is returned to the caller.

## Usage Examples

```typescript
import {
  createDedupIndex,
  embedSections,
  findDuplicates,
  cleanupIndex,
  parseSections,
  extractConcepts,
} from "./dedup.js";
import { DeduplicationAgent } from "./agents/deduplication-agent.js";
import { generateTopicIndex, writeTopicIndex } from "./output.js";
import type { DocumentationPage } from "./types.js";

// ── Full deduplication pipeline ─────────────────────────────────────

async function runDeduplication(
  client: SessionClient,
  pages: DocumentationPage[],
  destinationPath: string,
): Promise<DocumentationPage[]> {
  // 1. Create an ephemeral vector index
  const dedupIndex = await createDedupIndex();

  try {
    // 2. Embed all page sections into the index
    await embedSections(dedupIndex, pages);

    // 3. Detect cross-page duplicate clusters
    const duplicates = await findDuplicates(dedupIndex, pages);
    console.log(`Found ${duplicates.length} duplicate clusters`);

    // 4. Run the LLM agent to consolidate duplicates
    if (duplicates.length > 0) {
      const agent = new DeduplicationAgent(client);
      pages = await agent.run(pages, duplicates, destinationPath, (msg) =>
        console.error(msg),
      );
    }

    // 5. Generate and write the topic index from extracted concepts
    const topicIndexContent = generateTopicIndex(pages);
    await writeTopicIndex(destinationPath, topicIndexContent);

    return pages;
  } finally {
    // 6. Clean up the temporary index directory
    await cleanupIndex(dedupIndex.tempDir);
  }
}

// ── Standalone section parsing and concept extraction ───────────────

const page: DocumentationPage = {
  topicId: "auth-module",
  title: "Authentication Module",
  outputPath: "features/auth.md",
  content: `# Authentication Module\n\n## Token Refresh\n\nThe \`AuthService\` handles token refresh using the OAuth2 protocol.\nSee the User Service for session management.\n\n## Error Handling\n\nWhen authentication fails, the \`AuthExpiredError\` is thrown.\n`,
  status: "generated",
  sections: [],
  crossReferences: [],
  sourceFiles: [],
};

// Parse sections from the page content
const sections = parseSections(page);
// sections[0] => { id: "token-refresh", heading: "Token Refresh", ... }
// sections[1] => { id: "error-handling", heading: "Error Handling", ... }

// Extract concepts from a section body
const concepts = extractConcepts(sections[0].content);
// => ["AuthService", "OAuth2", "User Service"]

// ── Using the dedup index directly ──────────────────────────────────

async function queryForSimilarSections(content: string) {
  const dedupIndex = await createDedupIndex();

  // Add some items
  await dedupIndex.addItem("page-a::overview", content, {
    pageId: "page-a",
    sectionId: "overview",
  });

  // Query for similar content
  const results = await dedupIndex.query(content, 5);
  for (const result of results) {
    console.log(`Match: ${result.id} (score: ${result.score})`);
  }

  await cleanupIndex(dedupIndex.tempDir);
}
```

## Cross-References

- **[CLI Entry Point & Pipeline Orchestration](./cli-entry-point-and-pipeline.md)** — The orchestrator invokes the deduplication pipeline as a post-processing step after all documentation pages are generated. `index.ts` wires the dedup index creation, embedding, duplicate detection, and agent execution into the main CLI flow.

- **[Authentication & User Preferences](./authentication-and-preferences.md)** — The `DeduplicationAgent` imports `isAuthExpired` and `AuthExpiredError` from `auth.ts` to detect and propagate expired credentials during OpenCode session creation and prompting.

- **[Documentation Generation](./documentation-generation.md)** — The documentation agent (`agents/documentation-agent.ts`) produces the `DocumentationPage` objects that serve as input to the deduplication pipeline. The `session.ts` module provides `promptAndWait()` and `extractMarkdown()` used by both the documentation and deduplication agents.

- **[Shared Types & Utilities](./shared-types-and-utilities.md)** — `types.ts` defines `DocumentationPage`, `PageSection`, `CrossReference`, `HierarchyNode`, and `DocumentationPlan` — all core data structures consumed and mutated by the dedup pipeline. `session.ts` provides the `SessionClient` type and session interaction utilities.

- **[File Discovery & Grouping](./file-discovery-and-grouping.md)** — The `DocumentationPlan` and its `groups` field, produced by the grouping pipeline, define the page structure that the dedup system operates on. `output.ts` imports `isPathWithin` from `discovery.ts` for destination path validation.

- **[Terminal UI & Progress Display](./terminal-ui-and-progress.md)** — The `progress.tsx` Ink components display real-time status updates during the deduplication phase, including cluster processing progress and page rewrite counts.