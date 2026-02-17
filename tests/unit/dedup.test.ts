import { describe, it, expect, afterEach } from "vitest";
import {
  createDedupIndex,
  cleanupIndex,
  contentToVector,
  hashContent,
} from "../../src/dedup.js";
import type { DedupIndex } from "../../src/dedup.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { access } from "node:fs/promises";

/*
 * Tests for src/dedup.ts (T033)
 *
 * Verifies that:
 *   - createDedupIndex creates an ephemeral Vectra LocalIndex in a temp dir
 *   - addItem stores items with content-derived vectors and metadata
 *   - query retrieves items sorted by similarity score
 *   - Identical content produces score ~1.0
 *   - Different content produces lower scores
 *   - cleanupIndex removes the temp directory
 *   - contentToVector produces deterministic, fixed-length vectors
 *   - hashContent produces consistent SHA-256 hex digests
 */

// ── Helpers ──────────────────────────────────────────────────────────────

/** Tracked temp directories for cleanup after tests. */
const tempDirs: string[] = [];

/** Creates a unique temp dir for testing and tracks it for cleanup. */
function makeTempDir(): string {
  const dir = join(
    tmpdir(),
    `docgen-ai-test-dedup-${randomBytes(8).toString("hex")}`,
  );
  tempDirs.push(dir);
  return dir;
}

// ── Cleanup ──────────────────────────────────────────────────────────────

afterEach(async () => {
  for (const dir of tempDirs) {
    try {
      await cleanupIndex(dir);
    } catch {
      // ignore
    }
  }
  tempDirs.length = 0;
});

// ── Tests ────────────────────────────────────────────────────────────────

describe("dedup", () => {
  // ── contentToVector ─────────────────────────────────────────────────

  describe("contentToVector", () => {
    it("should produce a vector of 128 dimensions", () => {
      const vector = contentToVector("hello world");

      expect(vector).toHaveLength(128);
    });

    it("should produce values in range [-1, 1]", () => {
      const vector = contentToVector("test content");

      for (const value of vector) {
        expect(value).toBeGreaterThanOrEqual(-1);
        expect(value).toBeLessThanOrEqual(1);
      }
    });

    it("should produce deterministic vectors for identical content", () => {
      const v1 = contentToVector("same content");
      const v2 = contentToVector("same content");

      expect(v1).toEqual(v2);
    });

    it("should produce different vectors for different content", () => {
      const v1 = contentToVector("content A");
      const v2 = contentToVector("content B");

      expect(v1).not.toEqual(v2);
    });
  });

  // ── hashContent ─────────────────────────────────────────────────────

  describe("hashContent", () => {
    it("should return a hex string", () => {
      const hash = hashContent("hello");

      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it("should produce consistent hashes", () => {
      const h1 = hashContent("test");
      const h2 = hashContent("test");

      expect(h1).toBe(h2);
    });

    it("should produce different hashes for different content", () => {
      const h1 = hashContent("content A");
      const h2 = hashContent("content B");

      expect(h1).not.toBe(h2);
    });
  });

  // ── createDedupIndex ────────────────────────────────────────────────

  describe("createDedupIndex", () => {
    it("should create an index in the specified temp directory", async () => {
      const tempDir = makeTempDir();
      const dedupIndex = await createDedupIndex(tempDir);

      expect(dedupIndex.index).toBeDefined();
      expect(dedupIndex.tempDir).toBe(tempDir);

      // Verify the directory was created on disk
      await expect(access(tempDir)).resolves.toBeUndefined();
    });

    it("should create an index in an auto-generated temp directory", async () => {
      const dedupIndex = await createDedupIndex();
      tempDirs.push(dedupIndex.tempDir);

      expect(dedupIndex.tempDir).toContain("docgen-ai-dedup-");
      await expect(access(dedupIndex.tempDir)).resolves.toBeUndefined();
    });

    it("should provide addItem and query functions", async () => {
      const tempDir = makeTempDir();
      const dedupIndex = await createDedupIndex(tempDir);

      expect(typeof dedupIndex.addItem).toBe("function");
      expect(typeof dedupIndex.query).toBe("function");
    });
  });

  // ── addItem ─────────────────────────────────────────────────────────

  describe("addItem", () => {
    let dedupIndex: DedupIndex;

    afterEach(async () => {
      if (dedupIndex) {
        await cleanupIndex(dedupIndex.tempDir);
      }
    });

    it("should add an item to the index without error", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      await expect(
        dedupIndex.addItem("item-1", "test content", { pageId: "page-1" }),
      ).resolves.toBeUndefined();
    });

    it("should add multiple items to the index", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      await dedupIndex.addItem("item-1", "content A", { pageId: "page-1" });
      await dedupIndex.addItem("item-2", "content B", { pageId: "page-2" });
      await dedupIndex.addItem("item-3", "content C", { pageId: "page-3" });

      // Should be queryable
      const results = await dedupIndex.query("content A", 3);
      expect(results.length).toBeGreaterThan(0);
    });

    it("should store metadata with the item", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      await dedupIndex.addItem("item-1", "test content", {
        pageId: "page-1",
        sectionId: "overview",
        concepts: ["UserService"],
      });

      const results = await dedupIndex.query("test content", 1);
      expect(results).toHaveLength(1);
      expect(results[0]!.metadata.pageId).toBe("page-1");
      expect(results[0]!.metadata.sectionId).toBe("overview");
    });

    it("should include contentHash in metadata", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      await dedupIndex.addItem("item-1", "test content", {});

      const results = await dedupIndex.query("test content", 1);
      expect(results).toHaveLength(1);
      expect(results[0]!.metadata.contentHash).toBe(
        hashContent("test content"),
      );
    });

    it("should handle complex metadata by serializing to JSON", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      await dedupIndex.addItem("item-1", "test", {
        concepts: ["A", "B"],
        nested: { key: "value" },
      });

      const results = await dedupIndex.query("test", 1);
      expect(results).toHaveLength(1);
      // Complex values are JSON-stringified
      expect(results[0]!.metadata.concepts).toBe(JSON.stringify(["A", "B"]));
    });
  });

  // ── query ───────────────────────────────────────────────────────────

  describe("query", () => {
    let dedupIndex: DedupIndex;

    afterEach(async () => {
      if (dedupIndex) {
        await cleanupIndex(dedupIndex.tempDir);
      }
    });

    it("should return identical content with score ~1.0", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const content = "The UserService manages user creation and authentication.";
      await dedupIndex.addItem("item-1", content, { pageId: "page-1" });

      const results = await dedupIndex.query(content, 1);

      expect(results).toHaveLength(1);
      expect(results[0]!.id).toBe("item-1");
      expect(results[0]!.score).toBeCloseTo(1.0, 1);
    });

    it("should return results sorted by similarity score descending", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      await dedupIndex.addItem("exact", "exact match content", { pageId: "p1" });
      await dedupIndex.addItem("different", "completely unrelated text about something else", { pageId: "p2" });

      const results = await dedupIndex.query("exact match content", 2);

      expect(results).toHaveLength(2);
      // The exact match should have a higher score
      expect(results[0]!.id).toBe("exact");
      expect(results[0]!.score).toBeGreaterThanOrEqual(results[1]!.score);
    });

    it("should respect the topK parameter", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      await dedupIndex.addItem("item-1", "content A", { pageId: "p1" });
      await dedupIndex.addItem("item-2", "content B", { pageId: "p2" });
      await dedupIndex.addItem("item-3", "content C", { pageId: "p3" });

      const results = await dedupIndex.query("content A", 2);

      expect(results).toHaveLength(2);
    });

    it("should return empty array for empty index", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const results = await dedupIndex.query("any content", 5);

      expect(results).toEqual([]);
    });

    it("should include item id, score, and metadata in results", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      await dedupIndex.addItem("item-1", "test content", {
        pageId: "page-1",
        sectionId: "overview",
      });

      const results = await dedupIndex.query("test content", 1);

      expect(results).toHaveLength(1);
      expect(results[0]).toHaveProperty("id", "item-1");
      expect(results[0]).toHaveProperty("score");
      expect(typeof results[0]!.score).toBe("number");
      expect(results[0]).toHaveProperty("metadata");
      expect(results[0]!.metadata.pageId).toBe("page-1");
      expect(results[0]!.metadata.sectionId).toBe("overview");
    });
  });

  // ── cleanupIndex ────────────────────────────────────────────────────

  describe("cleanupIndex", () => {
    it("should remove the temp directory", async () => {
      const tempDir = makeTempDir();
      const dedupIndex = await createDedupIndex(tempDir);

      // Verify index exists
      await expect(access(tempDir)).resolves.toBeUndefined();

      await cleanupIndex(dedupIndex.tempDir);

      // Verify directory was removed
      await expect(access(tempDir)).rejects.toThrow();
    });

    it("should not throw when directory does not exist", async () => {
      const fakePath = join(
        tmpdir(),
        `docgen-ai-nonexistent-${randomBytes(8).toString("hex")}`,
      );

      await expect(cleanupIndex(fakePath)).resolves.toBeUndefined();
    });

    it("should not throw when called twice on the same directory", async () => {
      const tempDir = makeTempDir();
      await createDedupIndex(tempDir);

      await cleanupIndex(tempDir);
      await expect(cleanupIndex(tempDir)).resolves.toBeUndefined();
    });
  });
});
