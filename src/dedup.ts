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
