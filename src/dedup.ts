/**
 * Vectra embedding index and deduplication module for docgen-ai.
 *
 * Creates an ephemeral Vectra `LocalIndex` in a temp directory, provides
 * functions for adding items and querying for similar content. Since the
 * LLM handles actual semantic comparison (Option A from plan.md), the
 * vector representation is a content fingerprint (SHA-256 hash expanded
 * to a fixed-length vector) used for fast similarity lookup.
 *
 * Reference: FR-011, plan.md lines 276-287, data-model.md lines 175-181.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { LocalIndex } from "vectra";
import type { DocumentationPage, PageSection } from "./types.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Metadata stored with each item in the Vectra index. */
export interface DedupItemMetadata {
  /** The content hash (hex) for fast dedup detection. */
  contentHash: string;
  [key: string]: string | number | boolean;
}

/** Result of creating a dedup index. */
export interface DedupIndex {
  /** The underlying Vectra LocalIndex instance. */
  index: LocalIndex;
  /** The temp directory path where the index is stored. */
  tempDir: string;
  /**
   * Adds an item to the index with a content-based vector.
   *
   * @param id       - Unique identifier for the item.
   * @param content  - The text content to hash into a vector.
   * @param metadata - Additional metadata to store with the item.
   */
  addItem: (
    id: string,
    content: string,
    metadata: Record<string, unknown>,
  ) => Promise<void>;
  /**
   * Queries the index for items similar to the given content.
   *
   * @param content - The text content to search for.
   * @param topK    - Maximum number of results to return.
   * @returns An array of matches sorted by similarity score (descending).
   */
  query: (
    content: string,
    topK: number,
  ) => Promise<
    Array<{ id: string; score: number; metadata: Record<string, unknown> }>
  >;
}

// ── Constants ───────────────────────────────────────────────────────────

/**
 * Length of the vector representation derived from content hashes.
 * Using 128 dimensions gives a reasonable balance between vector size
 * and collision avoidance for cosine similarity.
 */
const VECTOR_DIMENSIONS = 128;

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Creates a deterministic vector from text content using SHA-256 hashing.
 *
 * The SHA-256 hash (32 bytes) is expanded to `VECTOR_DIMENSIONS` by using
 * multiple rounds of hashing with different salts. The resulting vector
 * values are normalised to the range [-1, 1] so that cosine similarity
 * produces meaningful scores: identical content yields score ~1.0, while
 * different content yields lower scores.
 *
 * @param content - The text content to vectorise.
 * @returns A numeric vector of length `VECTOR_DIMENSIONS`.
 */
export function contentToVector(content: string): number[] {
  const vector: number[] = [];
  const numRounds = Math.ceil(VECTOR_DIMENSIONS / 32);

  for (let round = 0; round < numRounds; round++) {
    const hash = createHash("sha256")
      .update(`${round}:${content}`)
      .digest();

    for (let i = 0; i < 32 && vector.length < VECTOR_DIMENSIONS; i++) {
      // Map byte [0, 255] to [-1, 1]
      vector.push((hash[i]! / 127.5) - 1);
    }
  }

  return vector;
}

/**
 * Creates a SHA-256 hex digest of content for dedup detection.
 *
 * @param content - The text content to hash.
 * @returns Hex string of the SHA-256 hash.
 */
export function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

// ── Main ────────────────────────────────────────────────────────────────

/**
 * Creates an ephemeral Vectra `LocalIndex` for dedup analysis.
 *
 * The index is stored in a temporary directory (under `os.tmpdir()`) with
 * a random subfolder name. Use `cleanupIndex()` to remove the directory
 * after dedup is complete.
 *
 * @param tempDir - Optional custom temp directory path. If not provided,
 *                  a random subdirectory under `os.tmpdir()` is used.
 * @returns A `DedupIndex` with `index`, `tempDir`, `addItem`, and `query`.
 */
export async function createDedupIndex(
  tempDir?: string,
): Promise<DedupIndex> {
  const indexDir =
    tempDir ?? join(tmpdir(), `docgen-ai-dedup-${randomBytes(8).toString("hex")}`);

  const index = new LocalIndex(indexDir);

  // Create the index on disk
  await index.createIndex({ version: 1 });

  const addItem = async (
    id: string,
    content: string,
    metadata: Record<string, unknown>,
  ): Promise<void> => {
    const vector = contentToVector(content);
    const contentHash = hashContent(content);

    // Vectra requires metadata values to be string | number | boolean.
    // Convert the metadata to a flat structure with a content hash.
    const flatMetadata: Record<string, string | number | boolean> = {
      contentHash,
    };
    for (const [key, value] of Object.entries(metadata)) {
      if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        flatMetadata[key] = value;
      } else if (value !== null && value !== undefined) {
        // Serialize complex values to JSON strings
        flatMetadata[key] = JSON.stringify(value);
      }
    }

    await index.insertItem({
      id,
      vector,
      metadata: flatMetadata,
    });
  };

  const query = async (
    content: string,
    topK: number,
  ): Promise<
    Array<{ id: string; score: number; metadata: Record<string, unknown> }>
  > => {
    const vector = contentToVector(content);

    const results = await index.queryItems(vector, content, topK);

    return results.map((result) => ({
      id: result.item.id,
      score: result.score,
      metadata: result.item.metadata as Record<string, unknown>,
    }));
  };

  return { index, tempDir: indexDir, addItem, query };
}

// ── Cleanup ─────────────────────────────────────────────────────────────

/**
 * Removes the temporary directory used by a dedup index.
 *
 * Called after dedup is complete to clean up the ephemeral index storage.
 * Safe to call even if the directory doesn't exist (e.g., on cleanup
 * after a partial failure).
 *
 * @param tempDir - The temp directory path returned by `createDedupIndex()`.
 */
export async function cleanupIndex(tempDir: string): Promise<void> {
  try {
    await rm(tempDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup — temp directories are cleaned up by the OS
    // eventually anyway.
  }
}

// ── Section Parsing ─────────────────────────────────────────────────────

/**
 * Slugifies a heading text for use as a section identifier.
 *
 * Converts to lowercase, replaces whitespace/non-alphanumeric runs with
 * dashes, and strips leading/trailing dashes.
 *
 * @param heading - The heading text to slugify.
 * @returns A kebab-case slug (e.g., "User Model" → "user-model").
 */
export function slugify(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Extracts key concepts from a section's content.
 *
 * Identifies:
 *   - Capitalized multi-word terms (e.g., "User Service", "Data Model")
 *   - Code identifiers in PascalCase or camelCase (e.g., "UserService", "getUser")
 *   - Terms wrapped in backticks (e.g., `AuthState`)
 *
 * @param content - The section body text to scan.
 * @returns Deduplicated array of concept strings.
 */
export function extractConcepts(content: string): string[] {
  const concepts = new Set<string>();

  // 1. Backtick-wrapped terms: `SomeTerm`, `user.getName()`
  const backtickRe = /`([A-Za-z][A-Za-z0-9_.#()\[\]-]*)`/g;
  let match: RegExpExecArray | null;
  while ((match = backtickRe.exec(content)) !== null) {
    if (match[1] && match[1].length >= 2) {
      concepts.add(match[1]);
    }
  }

  // 2. PascalCase identifiers (e.g., UserService, DocumentationPage)
  // Must start with uppercase, followed by lowercase, then another uppercase.
  const pascalRe = /\b([A-Z][a-z]+(?:[A-Z][a-z0-9]*)+)\b/g;
  while ((match = pascalRe.exec(content)) !== null) {
    if (match[1]) {
      concepts.add(match[1]);
    }
  }

  // 3. camelCase identifiers (e.g., getUser, handleAuth)
  // Must start with lowercase, then have an uppercase letter.
  const camelRe = /\b([a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+)\b/g;
  while ((match = camelRe.exec(content)) !== null) {
    if (match[1]) {
      concepts.add(match[1]);
    }
  }

  // 4. Capitalised multi-word terms (e.g., "User Service", "Data Model")
  // Two or more adjacent capitalised words. Leading common articles/
  // prepositions (The, A, An, In, On, etc.) are stripped so that
  // "The Data Model" produces "Data Model".
  const multiWordRe = /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)\b/g;
  const leadingArticleRe = /^(?:The|A|An|In|On|At|By|To|Of|For|And|Or|But|As)\s+/;
  while ((match = multiWordRe.exec(content)) !== null) {
    if (match[1]) {
      const cleaned = match[1].replace(leadingArticleRe, "");
      // After stripping, must still be multi-word (at least 2 capitalised words).
      if (/[A-Z][a-z]+\s+[A-Z][a-z]+/.test(cleaned)) {
        concepts.add(cleaned);
      }
    }
  }

  return [...concepts];
}

/**
 * Parses a `DocumentationPage` into `PageSection[]` by splitting on H2
 * headings (`## ...`).
 *
 * Each section gets:
 *   - `id`       — The heading slugified (lowercase, spaces to dashes).
 *   - `heading`  — The heading text.
 *   - `content`  — The section body (everything until the next H2 or EOF).
 *   - `concepts` — Extracted concepts (PascalCase, camelCase, backtick terms,
 *                  capitalised multi-word terms).
 *   - `vectorId` — `undefined` (set later during embedding).
 *
 * Empty sections (no body text after trimming) are skipped.
 *
 * @param page - The documentation page to parse.
 * @returns An array of `PageSection` objects.
 */
export function parseSections(page: DocumentationPage): PageSection[] {
  const sections: PageSection[] = [];
  const lines = page.content.split("\n");

  let currentHeading: string | null = null;
  let currentBody: string[] = [];

  const flush = () => {
    if (currentHeading !== null) {
      const body = currentBody.join("\n").trim();
      if (body.length > 0) {
        sections.push({
          id: slugify(currentHeading),
          heading: currentHeading,
          content: body,
          concepts: extractConcepts(body),
          vectorId: undefined,
        });
      }
    }
  };

  for (const line of lines) {
    // Match H2: lines starting with "## " (but not "### " or deeper)
    const h2Match = line.match(/^##\s+(.+)$/);
    if (h2Match && !line.startsWith("###")) {
      flush();
      currentHeading = h2Match[1]!.trim();
      currentBody = [];
    } else if (currentHeading !== null) {
      currentBody.push(line);
    }
    // Lines before the first H2 are ignored (typically the H1 title).
  }

  // Flush the last section
  flush();

  return sections;
}

// ── Duplicate Detection ─────────────────────────────────────────────────

/** A cluster of sections that discuss the same concept across different pages. */
export interface DuplicateCluster {
  /** The shared concept name. */
  concept: string;
  /** All sections that discuss this concept across different pages. */
  sections: Array<{
    pageId: string;
    sectionId: string;
    content: string;
  }>;
}

/**
 * Detects duplicate concepts across documentation pages by querying the
 * Vectra index for similar sections.
 *
 * For each section across all pages, queries the index for the top 5
 * similar sections. Matches from the **same** page are discarded, and
 * only cross-page matches with a similarity score > 0.85 are kept.
 * Duplicate pairs are then grouped by shared concept: if two similar
 * sections share at least one concept, they are clustered together under
 * that concept.
 *
 * @param dedupIndex - The dedup index returned by `createDedupIndex()`.
 * @param pages      - The documentation pages (with sections populated
 *                     by `embedSections()`).
 * @returns An array of `DuplicateCluster` objects, one per shared concept.
 *
 * Reference: FR-009, plan.md line 281.
 */
export async function findDuplicates(
  dedupIndex: DedupIndex,
  pages: DocumentationPage[],
): Promise<DuplicateCluster[]> {
  /** Minimum cosine similarity to consider two sections as duplicates. */
  const SIMILARITY_THRESHOLD = 0.85;
  /** Maximum number of similar results to retrieve per query. */
  const TOP_K = 5;

  // Build a lookup map: sectionVectorId → { pageId, sectionId, content, concepts }
  const sectionMap = new Map<
    string,
    {
      pageId: string;
      sectionId: string;
      content: string;
      concepts: string[];
    }
  >();

  for (const page of pages) {
    for (const section of page.sections) {
      if (section.vectorId) {
        sectionMap.set(section.vectorId, {
          pageId: page.topicId,
          sectionId: section.id,
          content: section.content,
          concepts: section.concepts,
        });
      }
    }
  }

  // Track duplicate pairs per concept to avoid duplicates.
  // Key: concept name, Value: Set of section vectorIds that discuss it.
  const conceptSections = new Map<string, Set<string>>();

  // Query each section against the index and collect cross-page matches.
  for (const [vectorId, sectionInfo] of sectionMap) {
    const results = await dedupIndex.query(sectionInfo.content, TOP_K);

    for (const result of results) {
      // Skip self-match
      if (result.id === vectorId) continue;

      // Skip same-page matches
      const matchInfo = sectionMap.get(result.id);
      if (!matchInfo) continue;
      if (matchInfo.pageId === sectionInfo.pageId) continue;

      // Skip low similarity
      if (result.score < SIMILARITY_THRESHOLD) continue;

      // Find shared concepts between the two sections
      const sharedConcepts = sectionInfo.concepts.filter((c) =>
        matchInfo.concepts.includes(c),
      );

      // If no shared concepts, use the section heading as the concept name
      // (the sections are similar but don't share an extracted concept).
      const conceptKeys =
        sharedConcepts.length > 0 ? sharedConcepts : [sectionInfo.sectionId];

      for (const concept of conceptKeys) {
        if (!conceptSections.has(concept)) {
          conceptSections.set(concept, new Set<string>());
        }
        const sectionSet = conceptSections.get(concept)!;
        sectionSet.add(vectorId);
        sectionSet.add(result.id);
      }
    }
  }

  // Build the result clusters
  const clusters: DuplicateCluster[] = [];

  for (const [concept, vectorIds] of conceptSections) {
    const sections: DuplicateCluster["sections"] = [];

    for (const vid of vectorIds) {
      const info = sectionMap.get(vid);
      if (info) {
        sections.push({
          pageId: info.pageId,
          sectionId: info.sectionId,
          content: info.content,
        });
      }
    }

    // Only include clusters with sections from at least 2 different pages
    const uniquePages = new Set(sections.map((s) => s.pageId));
    if (uniquePages.size >= 2) {
      clusters.push({ concept, sections });
    }
  }

  return clusters;
}

// ── Section Embedding ───────────────────────────────────────────────────

/**
 * Embeds all sections of all pages into the Vectra dedup index.
 *
 * Iterates through each page, parses it into sections via `parseSections`,
 * and adds each section to the index. The item ID follows the format
 * `{pageTopicId}::{sectionId}`. Metadata contains `pageId`, `sectionId`,
 * and `concepts` for later duplicate grouping.
 *
 * After embedding, each page's `sections` field is updated in place with
 * the parsed sections (including `vectorId`).
 *
 * @param dedupIndex - The dedup index returned by `createDedupIndex()`.
 * @param pages      - The documentation pages to embed.
 */
export async function embedSections(
  dedupIndex: DedupIndex,
  pages: DocumentationPage[],
): Promise<void> {
  for (const page of pages) {
    const sections = parseSections(page);

    for (const section of sections) {
      const vectorId = `${page.topicId}::${section.id}`;
      section.vectorId = vectorId;

      await dedupIndex.addItem(vectorId, section.content, {
        pageId: page.topicId,
        sectionId: section.id,
        concepts: section.concepts,
      });
    }

    // Update the page's sections in place.
    page.sections = sections;
  }
}
