import { describe, it, expect, afterEach } from "vitest";
import {
  createDedupIndex,
  cleanupIndex,
  hashContent,
} from "../../../src/dedup.js";
import type { DedupIndex } from "../../../src/dedup.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { access } from "node:fs/promises";
import { makeTempDir, tempDirs, cleanupTempDirs } from "./_helpers.js";

afterEach(cleanupTempDirs);

describe("dedup", () => {
  // ── createDedupIndex ────────────────────────────────────────────────

  describe("createDedupIndex", () => {
    it("should create an index in the specified temp directory", async () => {
      const tempDir = makeTempDir();
      const dedupIndex = await createDedupIndex(tempDir);

      expect(dedupIndex.index).toBeDefined();
      expect(dedupIndex.tempDir).toBe(tempDir);

      await expect(access(tempDir)).resolves.toBeUndefined();
    });

    it("should create an index in an auto-generated temp directory", async () => {
      const dedupIndex = await createDedupIndex();
      tempDirs.push(dedupIndex.tempDir);

      expect(dedupIndex.tempDir).toContain("hemline-dedup-");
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

      await expect(access(tempDir)).resolves.toBeUndefined();

      await cleanupIndex(dedupIndex.tempDir);

      await expect(access(tempDir)).rejects.toThrow();
    });

    it("should not throw when directory does not exist", async () => {
      const fakePath = join(
        tmpdir(),
        `hemline-nonexistent-${randomBytes(8).toString("hex")}`,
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
