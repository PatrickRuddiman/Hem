import { describe, it, expect, afterEach, vi } from "vitest";
import {
  createDedupIndex,
  cleanupIndex,
  contentToVector,
  hashContent,
  slugify,
  extractConcepts,
  parseSections,
  embedSections,
  findDuplicates,
} from "../../src/dedup.js";
import type { DedupIndex, DuplicateCluster } from "../../src/dedup.js";
import type { DocumentationPage } from "../../src/types.js";
import type { SessionClient } from "../../src/session.js";
import { DeduplicationAgent } from "../../src/agents/deduplication-agent.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { access, readFile, rm, mkdir } from "node:fs/promises";

/*
 * Tests for src/dedup.ts (T033 + T034)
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
 *   - slugify converts heading text to kebab-case slugs
 *   - extractConcepts finds PascalCase, camelCase, backtick, and multi-word terms
 *   - parseSections splits page content by H2 headings into PageSection[]
 *   - embedSections adds all parsed sections to the Vectra index
 */

// ── Helpers ──────────────────────────────────────────────────────────────

/** Tracked temp directories for cleanup after tests. */
const tempDirs: string[] = [];

/** Creates a unique temp dir for testing and tracks it for cleanup. */
function makeTempDir(): string {
  const dir = join(
    tmpdir(),
    `hemline-test-dedup-${randomBytes(8).toString("hex")}`,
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

  // ── slugify ──────────────────────────────────────────────────────────

  describe("slugify", () => {
    it("should convert heading to lowercase kebab-case", () => {
      expect(slugify("User Model")).toBe("user-model");
    });

    it("should handle single-word headings", () => {
      expect(slugify("Overview")).toBe("overview");
    });

    it("should replace non-alphanumeric characters with dashes", () => {
      expect(slugify("API & Configuration!")).toBe("api-configuration");
    });

    it("should strip leading and trailing dashes", () => {
      expect(slugify("  Overview  ")).toBe("overview");
    });

    it("should collapse multiple non-alphanumeric chars into a single dash", () => {
      expect(slugify("Auth -- Setup")).toBe("auth-setup");
    });

    it("should handle headings with numbers", () => {
      expect(slugify("Step 1 Configuration")).toBe("step-1-configuration");
    });

    it("should return empty string for empty input", () => {
      expect(slugify("")).toBe("");
    });
  });

  // ── extractConcepts ────────────────────────────────────────────────

  describe("extractConcepts", () => {
    it("should extract PascalCase identifiers", () => {
      const concepts = extractConcepts("The UserService handles user creation.");

      expect(concepts).toContain("UserService");
    });

    it("should extract camelCase identifiers", () => {
      const concepts = extractConcepts("Call getUser to retrieve the user.");

      expect(concepts).toContain("getUser");
    });

    it("should extract backtick-wrapped terms", () => {
      const concepts = extractConcepts("Use `AuthState` for auth detection.");

      expect(concepts).toContain("AuthState");
    });

    it("should extract capitalised multi-word terms", () => {
      const concepts = extractConcepts("The Data Model defines all entities.");

      expect(concepts).toContain("Data Model");
    });

    it("should deduplicate concepts", () => {
      const concepts = extractConcepts(
        "The UserService calls UserService again.",
      );

      const userServiceCount = concepts.filter((c) => c === "UserService").length;
      expect(userServiceCount).toBe(1);
    });

    it("should extract multiple concept types from the same content", () => {
      const concepts = extractConcepts(
        "The `AuthState` in UserService handles the handleAuth function for Data Model.",
      );

      expect(concepts).toContain("AuthState");
      expect(concepts).toContain("UserService");
      expect(concepts).toContain("handleAuth");
      expect(concepts).toContain("Data Model");
    });

    it("should return empty array when no concepts found", () => {
      const concepts = extractConcepts("simple text with no identifiers");

      expect(concepts).toEqual([]);
    });

    it("should ignore single-character backtick terms", () => {
      const concepts = extractConcepts("Use `x` for the variable.");

      expect(concepts).not.toContain("x");
    });

    it("should handle backtick terms with dots", () => {
      const concepts = extractConcepts("Call `user.getName()` to get the name.");

      expect(concepts).toContain("user.getName()");
    });
  });

  // ── parseSections ──────────────────────────────────────────────────

  describe("parseSections", () => {
    /** Helper to create a minimal DocumentationPage with the given content. */
    function makePage(content: string, topicId = "test-page"): DocumentationPage {
      return {
        topicId,
        title: "Test Page",
        content,
        outputPath: "test/page.md",
        sections: [],
        relatedFiles: [],
        crossReferences: [],
        status: "generated",
        error: undefined,
      };
    }

    it("should split content by H2 headings", () => {
      const page = makePage(
        "# Title\n\nIntro text.\n\n## Overview\n\nOverview body.\n\n## Setup\n\nSetup body.\n",
      );
      const sections = parseSections(page);

      expect(sections).toHaveLength(2);
      expect(sections[0]!.heading).toBe("Overview");
      expect(sections[1]!.heading).toBe("Setup");
    });

    it("should set id to the slugified heading", () => {
      const page = makePage("## User Model\n\nSome content.\n");
      const sections = parseSections(page);

      expect(sections).toHaveLength(1);
      expect(sections[0]!.id).toBe("user-model");
    });

    it("should set content to the section body (trimmed)", () => {
      const page = makePage("## Overview\n\n  Body text here.  \n\n## Next\n\nMore.\n");
      const sections = parseSections(page);

      expect(sections[0]!.content).toBe("Body text here.");
    });

    it("should extract concepts from section body", () => {
      const page = makePage(
        "## Auth\n\nThe `AuthState` uses UserService for handleAuth.\n",
      );
      const sections = parseSections(page);

      expect(sections[0]!.concepts).toContain("AuthState");
      expect(sections[0]!.concepts).toContain("UserService");
      expect(sections[0]!.concepts).toContain("handleAuth");
    });

    it("should set vectorId to undefined", () => {
      const page = makePage("## Section\n\nBody.\n");
      const sections = parseSections(page);

      expect(sections[0]!.vectorId).toBeUndefined();
    });

    it("should skip empty sections", () => {
      const page = makePage("## Empty\n\n\n\n## Has Content\n\nReal content.\n");
      const sections = parseSections(page);

      expect(sections).toHaveLength(1);
      expect(sections[0]!.heading).toBe("Has Content");
    });

    it("should ignore content before the first H2", () => {
      const page = makePage(
        "# Title\n\nThis is the intro. It should be ignored.\n\n## First Section\n\nBody.\n",
      );
      const sections = parseSections(page);

      expect(sections).toHaveLength(1);
      expect(sections[0]!.heading).toBe("First Section");
    });

    it("should not split on H3 or deeper headings", () => {
      const page = makePage(
        "## Top\n\nSome text.\n\n### Sub-heading\n\nSub text.\n",
      );
      const sections = parseSections(page);

      expect(sections).toHaveLength(1);
      expect(sections[0]!.heading).toBe("Top");
      expect(sections[0]!.content).toContain("### Sub-heading");
      expect(sections[0]!.content).toContain("Sub text.");
    });

    it("should handle page with no H2 headings", () => {
      const page = makePage("# Title\n\nJust some intro text.\n");
      const sections = parseSections(page);

      expect(sections).toEqual([]);
    });

    it("should handle multiple sections correctly", () => {
      const page = makePage(
        "## Alpha\n\nAlpha body.\n\n## Beta\n\nBeta body.\n\n## Gamma\n\nGamma body.\n",
      );
      const sections = parseSections(page);

      expect(sections).toHaveLength(3);
      expect(sections[0]!.heading).toBe("Alpha");
      expect(sections[0]!.content).toBe("Alpha body.");
      expect(sections[1]!.heading).toBe("Beta");
      expect(sections[1]!.content).toBe("Beta body.");
      expect(sections[2]!.heading).toBe("Gamma");
      expect(sections[2]!.content).toBe("Gamma body.");
    });

    it("should handle content with code blocks", () => {
      const page = makePage(
        "## Example\n\nHere is code:\n\n```ts\nconst x = 1;\n```\n\nAfter code.\n",
      );
      const sections = parseSections(page);

      expect(sections).toHaveLength(1);
      expect(sections[0]!.content).toContain("```ts");
      expect(sections[0]!.content).toContain("const x = 1;");
    });
  });

  // ── embedSections ──────────────────────────────────────────────────

  describe("embedSections", () => {
    let dedupIndex: DedupIndex;

    afterEach(async () => {
      if (dedupIndex) {
        await cleanupIndex(dedupIndex.tempDir);
      }
    });

    /** Helper to create a minimal DocumentationPage. */
    function makePage(
      topicId: string,
      content: string,
      outputPath = "test.md",
    ): DocumentationPage {
      return {
        topicId,
        title: `Page ${topicId}`,
        content,
        outputPath,
        sections: [],
        relatedFiles: [],
        crossReferences: [],
        status: "generated",
        error: undefined,
      };
    }

    it("should embed all sections into the index", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const page = makePage(
        "page-1",
        "## Overview\n\nOverview text.\n\n## Setup\n\nSetup text.\n",
      );

      await embedSections(dedupIndex, [page]);

      // Query for each section content
      const overviewResults = await dedupIndex.query("Overview text.", 1);
      expect(overviewResults).toHaveLength(1);
      expect(overviewResults[0]!.id).toBe("page-1::overview");

      const setupResults = await dedupIndex.query("Setup text.", 1);
      expect(setupResults).toHaveLength(1);
      expect(setupResults[0]!.id).toBe("page-1::setup");
    });

    it("should update page.sections in place", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const page = makePage(
        "page-1",
        "## Overview\n\nBody text.\n",
      );

      expect(page.sections).toHaveLength(0);

      await embedSections(dedupIndex, [page]);

      expect(page.sections).toHaveLength(1);
      expect(page.sections[0]!.heading).toBe("Overview");
      expect(page.sections[0]!.content).toBe("Body text.");
    });

    it("should set vectorId on each section", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const page = makePage(
        "my-page",
        "## Details\n\nSome details here.\n",
      );

      await embedSections(dedupIndex, [page]);

      expect(page.sections[0]!.vectorId).toBe("my-page::details");
    });

    it("should store pageId, sectionId, and concepts in metadata", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const page = makePage(
        "page-1",
        "## Auth\n\nThe UserService handles authentication.\n",
      );

      await embedSections(dedupIndex, [page]);

      const results = await dedupIndex.query(
        "The UserService handles authentication.",
        1,
      );
      expect(results).toHaveLength(1);
      expect(results[0]!.metadata.pageId).toBe("page-1");
      expect(results[0]!.metadata.sectionId).toBe("auth");
    });

    it("should handle multiple pages", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const pages = [
        makePage("page-a", "## Intro\n\nIntro for page A.\n"),
        makePage("page-b", "## Intro\n\nIntro for page B.\n"),
      ];

      await embedSections(dedupIndex, pages);

      // Both pages' sections should be in the index
      const resultsA = await dedupIndex.query("Intro for page A.", 2);
      expect(resultsA.some((r) => r.id === "page-a::intro")).toBe(true);

      const resultsB = await dedupIndex.query("Intro for page B.", 2);
      expect(resultsB.some((r) => r.id === "page-b::intro")).toBe(true);
    });

    it("should handle pages with no H2 sections (no-op)", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const page = makePage("empty-page", "# Just a Title\n\nNo H2 sections.\n");

      await embedSections(dedupIndex, [page]);

      expect(page.sections).toHaveLength(0);

      // Index should be empty
      const results = await dedupIndex.query("No H2 sections.", 5);
      expect(results).toEqual([]);
    });

    it("should handle empty pages array", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      await expect(embedSections(dedupIndex, [])).resolves.toBeUndefined();
    });
  });

  // ── findDuplicates ──────────────────────────────────────────────────

  describe("findDuplicates", () => {
    let dedupIndex: DedupIndex;

    afterEach(async () => {
      if (dedupIndex) {
        await cleanupIndex(dedupIndex.tempDir);
      }
    });

    /** Helper to create a minimal DocumentationPage. */
    function makePage(
      topicId: string,
      content: string,
      outputPath = "test.md",
    ): DocumentationPage {
      return {
        topicId,
        title: `Page ${topicId}`,
        content,
        outputPath,
        sections: [],
        relatedFiles: [],
        crossReferences: [],
        status: "generated",
        error: undefined,
      };
    }

    it("should return empty array when no duplicates exist", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const pages = [
        makePage("page-a", "## Alpha\n\nUnique content about alpha topic.\n"),
        makePage("page-b", "## Beta\n\nCompletely different content about beta.\n"),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      // With hash-based vectors, different content should not match at > 0.85
      expect(duplicates).toEqual([]);
    });

    it("should detect identical content across different pages", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const sharedContent = "The UserService handles user creation and authentication workflows.";
      const pages = [
        makePage(
          "page-a",
          `## Overview\n\n${sharedContent}\n`,
        ),
        makePage(
          "page-b",
          `## Overview\n\n${sharedContent}\n`,
        ),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      expect(duplicates.length).toBeGreaterThan(0);
      // Should have sections from both pages
      const allPageIds = duplicates.flatMap((d) =>
        d.sections.map((s) => s.pageId),
      );
      expect(allPageIds).toContain("page-a");
      expect(allPageIds).toContain("page-b");
    });

    it("should not flag sections from the same page as duplicates", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const sharedContent = "The UserService manages all user-related operations.";
      const pages = [
        makePage(
          "page-a",
          `## Section One\n\n${sharedContent}\n\n## Section Two\n\n${sharedContent}\n`,
        ),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      // Same-page duplicates should be excluded
      expect(duplicates).toEqual([]);
    });

    it("should group duplicates by shared concept", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      // Both sections discuss UserService (PascalCase concept)
      const pages = [
        makePage(
          "page-a",
          "## Auth\n\nThe UserService handles authentication flows.\n",
        ),
        makePage(
          "page-b",
          "## Auth\n\nThe UserService handles authentication flows.\n",
        ),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      expect(duplicates.length).toBeGreaterThan(0);
      // At least one cluster should reference UserService as a concept
      const conceptNames = duplicates.map((d) => d.concept);
      expect(
        conceptNames.some(
          (c) => c === "UserService" || c === "auth",
        ),
      ).toBe(true);
    });

    it("should return sections with pageId, sectionId, and content", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const content = "Identical explanation of the DataModel entity.";
      const pages = [
        makePage("page-a", `## Model\n\n${content}\n`),
        makePage("page-b", `## Model\n\n${content}\n`),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      expect(duplicates.length).toBeGreaterThan(0);
      for (const cluster of duplicates) {
        for (const section of cluster.sections) {
          expect(section).toHaveProperty("pageId");
          expect(section).toHaveProperty("sectionId");
          expect(section).toHaveProperty("content");
          expect(typeof section.pageId).toBe("string");
          expect(typeof section.sectionId).toBe("string");
          expect(typeof section.content).toBe("string");
        }
      }
    });

    it("should handle pages with no sections (no-op)", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const pages = [
        makePage("page-a", "# Just a title\n\nNo H2 sections here.\n"),
        makePage("page-b", "# Another title\n\nAlso no H2 sections.\n"),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      expect(duplicates).toEqual([]);
    });

    it("should handle empty pages array", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const duplicates = await findDuplicates(dedupIndex, []);

      expect(duplicates).toEqual([]);
    });

    it("should only include clusters with sections from at least 2 different pages", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const content = "The AuthService validates tokens and sessions.";
      const pages = [
        makePage("page-a", `## Auth\n\n${content}\n`),
        makePage("page-b", `## Auth\n\n${content}\n`),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      for (const cluster of duplicates) {
        const uniquePages = new Set(cluster.sections.map((s) => s.pageId));
        expect(uniquePages.size).toBeGreaterThanOrEqual(2);
      }
    });

    it("should detect duplicates across three pages with identical sections", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const content = "The ConfigService loads environment variables and parses configuration files.";
      const pages = [
        makePage("page-a", `## Config\n\n${content}\n`),
        makePage("page-b", `## Config\n\n${content}\n`),
        makePage("page-c", `## Config\n\n${content}\n`),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      expect(duplicates.length).toBeGreaterThan(0);
      // At least one cluster should have sections from all 3 pages
      const maxPages = Math.max(
        ...duplicates.map(
          (d) => new Set(d.sections.map((s) => s.pageId)).size,
        ),
      );
      expect(maxPages).toBe(3);
    });

    it("should use section heading as fallback concept when no shared concepts exist", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      // Content with no extractable concepts (no PascalCase, camelCase, backticks, or multi-word capitalised terms)
      const content = "a simple explanation of how things work in this system with no special terms.";
      const pages = [
        makePage("page-a", `## Details\n\n${content}\n`),
        makePage("page-b", `## Details\n\n${content}\n`),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      expect(duplicates.length).toBeGreaterThan(0);
      // The concept should be the section id (heading slug) since there are no shared concepts
      const concepts = duplicates.map((d) => d.concept);
      expect(concepts).toContain("details");
    });

    it("should handle mixed pages — some with duplicates, some without", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

      const sharedContent = "The LoggingService records all application events.";
      const pages = [
        makePage("page-a", `## Logging\n\n${sharedContent}\n`),
        makePage("page-b", `## Logging\n\n${sharedContent}\n`),
        makePage(
          "page-c",
          "## Database\n\nThe database layer uses connection pooling.\n",
        ),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      // Should find duplicates between page-a and page-b
      expect(duplicates.length).toBeGreaterThan(0);
      const pagesInClusters = new Set(
        duplicates.flatMap((d) => d.sections.map((s) => s.pageId)),
      );
      expect(pagesInClusters.has("page-a")).toBe(true);
      expect(pagesInClusters.has("page-b")).toBe(true);
    });
  });

  // ── DeduplicationAgent.buildPrompt ──────────────────────────────────────────

  describe("DeduplicationAgent.buildPrompt", () => {
    it("should include concept name in the prompt", () => {
      const pagesContent = new Map([
        ["page-b", { content: "## Overview\n\nSome content.", outputPath: "features/page-b.md" }],
      ]);

      const prompt = DeduplicationAgent.buildPrompt(
        "UserService",
        "page-a",
        "features/page-a.md",
        "auth",
        pagesContent,
      );

      expect(prompt).toContain("UserService");
    });

    it("should include canonical page reference", () => {
      const pagesContent = new Map([
        ["page-b", { content: "content", outputPath: "features/page-b.md" }],
      ]);

      const prompt = DeduplicationAgent.buildPrompt(
        "UserService",
        "page-a",
        "features/page-a.md",
        "auth",
        pagesContent,
      );

      expect(prompt).toContain("page-a");
      expect(prompt).toContain("features/page-a.md");
      expect(prompt).toContain("#auth");
    });

    it("should include cross-reference link format", () => {
      const pagesContent = new Map([
        ["page-b", { content: "content", outputPath: "features/page-b.md" }],
      ]);

      const prompt = DeduplicationAgent.buildPrompt(
        "UserService",
        "page-a",
        "features/page-a.md",
        "auth",
        pagesContent,
      );

      expect(prompt).toContain("[See: UserService](features/page-a.md#auth)");
    });

    it("should include all affected pages' content", () => {
      const pagesContent = new Map([
        ["page-b", { content: "Page B content here.", outputPath: "features/page-b.md" }],
        ["page-c", { content: "Page C content here.", outputPath: "features/page-c.md" }],
      ]);

      const prompt = DeduplicationAgent.buildPrompt(
        "AuthState",
        "page-a",
        "features/page-a.md",
        "overview",
        pagesContent,
      );

      expect(prompt).toContain("Page B content here.");
      expect(prompt).toContain("Page C content here.");
      expect(prompt).toContain("page-b");
      expect(prompt).toContain("page-c");
    });

    it("should include output format instructions with ---PAGE--- delimiters", () => {
      const pagesContent = new Map([
        ["page-b", { content: "content", outputPath: "test.md" }],
      ]);

      const prompt = DeduplicationAgent.buildPrompt(
        "concept",
        "page-a",
        "path.md",
        "section",
        pagesContent,
      );

      expect(prompt).toContain("---PAGE:");
    });
  });

  // ── DeduplicationAgent.parseResponse ────────────────────────────────────────

  describe("DeduplicationAgent.parseResponse", () => {
    it("should parse a single page response", () => {
      const response = `---PAGE: page-b---
## Overview

Rewritten content for page-b with [See: UserService](features/page-a.md#auth).
`;
      const result = DeduplicationAgent.parseResponse(response);

      expect(result.size).toBe(1);
      expect(result.has("page-b")).toBe(true);
      expect(result.get("page-b")).toContain("Rewritten content for page-b");
    });

    it("should parse multiple page responses", () => {
      const response = `---PAGE: page-b---
Content for page B.
---PAGE: page-c---
Content for page C.
`;
      const result = DeduplicationAgent.parseResponse(response);

      expect(result.size).toBe(2);
      expect(result.get("page-b")).toContain("Content for page B.");
      expect(result.get("page-c")).toContain("Content for page C.");
    });

    it("should return empty map for empty response", () => {
      const result = DeduplicationAgent.parseResponse("");

      expect(result.size).toBe(0);
    });

    it("should return empty map when no delimiters found", () => {
      const result = DeduplicationAgent.parseResponse("Just some random text without delimiters.");

      expect(result.size).toBe(0);
    });

    it("should strip markdown fences from page content", () => {
      const response = `---PAGE: page-b---
\`\`\`markdown
## Overview

Clean content.
\`\`\`
`;
      const result = DeduplicationAgent.parseResponse(response);

      expect(result.has("page-b")).toBe(true);
      const content = result.get("page-b")!;
      expect(content).toContain("Clean content.");
      expect(content).not.toContain("```markdown");
    });

    it("should trim whitespace from parsed content", () => {
      const response = `---PAGE: page-b---

  Content with surrounding whitespace.

`;
      const result = DeduplicationAgent.parseResponse(response);

      expect(result.get("page-b")).toBe("Content with surrounding whitespace.");
    });
  });

  // ── DeduplicationAgent.run ─────────────────────────────────────────────

  describe("DeduplicationAgent.run", () => {
    /** Tracked temp directories for cleanup. */
    const consolidateTempDirs: string[] = [];

    afterEach(async () => {
      for (const dir of consolidateTempDirs) {
        try {
          await rm(dir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
      consolidateTempDirs.length = 0;
    });

    /** Creates a unique temp dir for test output. */
    function makeOutputDir(): string {
      const dir = join(
        tmpdir(),
        `hemline-test-output-${randomBytes(8).toString("hex")}`,
      );
      consolidateTempDirs.push(dir);
      return dir;
    }

    /** Helper to create a minimal DocumentationPage. */
    function makePage(
      topicId: string,
      content: string,
      outputPath = "test.md",
    ): DocumentationPage {
      return {
        topicId,
        title: `Page ${topicId}`,
        content,
        outputPath,
        sections: [],
        relatedFiles: [],
        crossReferences: [],
        status: "generated",
        error: undefined,
      };
    }

    /** Creates a mock SessionClient. */
    function mockClient(
      responseText: string,
    ): SessionClient {
      return {
        session: {
          create: vi.fn().mockResolvedValue({
            data: { id: "session-123" },
            error: undefined,
          }),
          prompt: vi.fn().mockResolvedValue({
            data: {
              info: { role: "assistant" },
              parts: [{ type: "text", text: responseText }],
            },
            error: undefined,
          }),
          messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
        },
      };
    }

    it("should return pages unchanged when duplicates array is empty", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Overview\n\nContent A.\n", "page-a.md"),
      ];
      const client = mockClient("");

      const result = await new DeduplicationAgent(client).run(
        pages,
        [],
        outputDir,
      );

      expect(result).toEqual(pages);
      expect(client.session.create).not.toHaveBeenCalled();
    });

    it("should create a session for each duplicate cluster", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nThe UserService handles auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nThe UserService handles auth.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "UserService",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "The UserService handles auth." },
            { pageId: "page-b", sectionId: "auth", content: "The UserService handles auth." },
          ],
        },
      ];

      const client = mockClient(
        "---PAGE: page-b---\n## Auth\n\n[See: UserService](page-a.md#auth)\n",
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      expect(client.session.create).toHaveBeenCalledTimes(1);
      expect(client.session.create).toHaveBeenCalledWith({
        body: { title: "hemline: dedup — UserService" },
      });
    });

    it("should send a prompt with the affected pages' content", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nLong detailed explanation of auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Long detailed explanation of auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const client = mockClient(
        "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n",
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      expect(client.session.prompt).toHaveBeenCalledTimes(1);
      const promptCall = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(promptCall.path.id).toBe("session-123");
      expect(promptCall.body.parts[0].text).toContain("page-b");
    });

    it("should select the canonical page based on longest section content", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const shortContent = "Short.";
      const longContent = "This is a much longer and more detailed explanation of the concept that should be the canonical version.";

      const pages = [
        makePage("page-a", `## Auth\n\n${shortContent}\n`, "page-a.md"),
        makePage("page-b", `## Auth\n\n${longContent}\n`, "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: shortContent },
            { pageId: "page-b", sectionId: "auth", content: longContent },
          ],
        },
      ];

      // page-b has the longest content, so page-a should be rewritten
      const client = mockClient(
        "---PAGE: page-a---\n## Auth\n\n[See: auth](page-b.md#auth)\n",
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      // The prompt should contain page-a (the non-canonical page) but NOT page-b content
      const promptCall = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(promptCall.body.parts[0].text).toContain("page-a");
    });

    it("should update page content with the LLM response", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth content.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nDetailed auth content.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth content." },
            { pageId: "page-b", sectionId: "auth", content: "Detailed auth content." },
          ],
        },
      ];

      const rewrittenContent = "## Auth\n\n[See: auth](page-a.md#auth)";
      const client = mockClient(
        `---PAGE: page-b---\n${rewrittenContent}\n`,
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      // page-b should have updated content
      expect(pages[1]!.content).toBe(rewrittenContent);
      // page-a (canonical) should be unchanged
      expect(pages[0]!.content).toBe("## Auth\n\nDetailed auth content.\n");
    });

    it("should set status to 'deduped' on modified pages", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const client = mockClient(
        "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n",
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      expect(pages[1]!.status).toBe("deduped");
      expect(pages[0]!.status).toBe("generated"); // canonical unchanged
    });

    it("should add CrossReference entries to modified pages", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "UserService",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const client = mockClient(
        "---PAGE: page-b---\n## Auth\n\n[See: UserService](page-a.md#auth)\n",
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      expect(pages[1]!.crossReferences).toHaveLength(1);
      expect(pages[1]!.crossReferences[0]).toEqual({
        fromPageId: "page-b",
        toPageId: "page-a",
        concept: "UserService",
        anchor: "#auth",
      });
    });

    it("should not add duplicate CrossReference entries", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
      ];

      // Pre-add a cross-reference
      pages[1]!.crossReferences.push({
        fromPageId: "page-b",
        toPageId: "page-a",
        concept: "UserService",
        anchor: "#auth",
      });

      const duplicates: DuplicateCluster[] = [
        {
          concept: "UserService",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const client = mockClient(
        "---PAGE: page-b---\n## Auth\n\n[See: UserService](page-a.md#auth)\n",
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      // Should still have only 1 cross-reference (no duplicates)
      expect(pages[1]!.crossReferences).toHaveLength(1);
    });

    it("should write modified pages to disk", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const newContent = "## Auth\n\n[See: auth](page-a.md#auth)";
      const client = mockClient(
        `---PAGE: page-b---\n${newContent}\n`,
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      // Verify file was written to disk
      const filePath = join(outputDir, "page-b.md");
      const fileContent = await readFile(filePath, "utf-8");
      expect(fileContent).toBe(newContent);
    });

    it("should re-parse sections after updating content", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n\n## Other\n\nOther content.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const client = mockClient(
        "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n\n## Other\n\nOther content.\n",
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      // Sections should be re-parsed from the new content
      expect(pages[1]!.sections).toHaveLength(2);
      expect(pages[1]!.sections[0]!.heading).toBe("Auth");
      expect(pages[1]!.sections[1]!.heading).toBe("Other");
    });

    it("should continue gracefully when session creation fails", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const client: SessionClient = {
        session: {
          create: vi.fn().mockResolvedValue({
            data: undefined,
            error: "Session creation failed",
          }),
          prompt: vi.fn(),
          messages: vi.fn(),
        },
      };

      const result = await new DeduplicationAgent(client).run(
        pages,
        duplicates,
        outputDir,
      );

      // Should return pages unchanged
      expect(result).toEqual(pages);
      expect(pages[1]!.content).toBe("## Auth\n\nShort auth.\n");
      expect(client.session.prompt).not.toHaveBeenCalled();
    });

    it("should continue gracefully when prompt fails", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const client: SessionClient = {
        session: {
          create: vi.fn().mockResolvedValue({
            data: { id: "session-123" },
            error: undefined,
          }),
          prompt: vi.fn().mockRejectedValue(new Error("Prompt failed")),
          messages: vi.fn(),
        },
      };

      const result = await new DeduplicationAgent(client).run(
        pages,
        duplicates,
        outputDir,
      );

      // Should return pages unchanged
      expect(result).toEqual(pages);
      expect(pages[1]!.content).toBe("## Auth\n\nShort auth.\n");
    });

    it("should skip empty LLM responses for individual pages", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      // Response with empty content for page-b
      const client = mockClient("---PAGE: page-b---\n\n");

      const result = await new DeduplicationAgent(client).run(
        pages,
        duplicates,
        outputDir,
      );

      // page-b should remain unchanged because the response was empty
      expect(pages[1]!.content).toBe("## Auth\n\nShort auth.\n");
      expect(pages[1]!.status).toBe("generated");
    });

    it("should handle multiple duplicate clusters", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nAuth details.\n\n## Config\n\nConfig details.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nAuth details.\n", "page-b.md"),
        makePage("page-c", "## Config\n\nConfig details.\n", "page-c.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Auth details." },
            { pageId: "page-b", sectionId: "auth", content: "Auth details." },
          ],
        },
        {
          concept: "config",
          sections: [
            { pageId: "page-a", sectionId: "config", content: "Config details." },
            { pageId: "page-c", sectionId: "config", content: "Config details." },
          ],
        },
      ];

      let callCount = 0;
      const client: SessionClient = {
        session: {
          create: vi.fn().mockImplementation(() => {
            callCount++;
            return Promise.resolve({
              data: { id: `session-${callCount}` },
              error: undefined,
            });
          }),
          prompt: vi.fn()
            .mockResolvedValueOnce({
              data: {
                info: { role: "assistant" },
                parts: [{ type: "text", text: "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n" }],
              },
              error: undefined,
            })
            .mockResolvedValueOnce({
              data: {
                info: { role: "assistant" },
                parts: [{ type: "text", text: "---PAGE: page-c---\n## Config\n\n[See: config](page-a.md#config)\n" }],
              },
              error: undefined,
            }),
          messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
        },
      };

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      // Should have created 2 sessions (one per cluster)
      expect(client.session.create).toHaveBeenCalledTimes(2);

      // Both pages should be updated
      expect(pages[1]!.status).toBe("deduped");
      expect(pages[2]!.status).toBe("deduped");
    });

    it("should write files to correct subdirectories", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth.\n", "features/page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "features/page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const newContent = "## Auth\n\n[See: auth](features/page-a.md#auth)";
      const client = mockClient(
        `---PAGE: page-b---\n${newContent}\n`,
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      // File should be written at the features subdirectory
      const filePath = join(outputDir, "features", "page-b.md");
      const fileContent = await readFile(filePath, "utf-8");
      expect(fileContent).toBe(newContent);
    });

    it("should return all pages including unmodified ones", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
        makePage("page-c", "## Other\n\nUnrelated content.\n", "page-c.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const client = mockClient(
        "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n",
      );

      const result = await new DeduplicationAgent(client).run(
        pages,
        duplicates,
        outputDir,
      );

      // Should return all 3 pages
      expect(result).toHaveLength(3);
      expect(result[0]!.topicId).toBe("page-a");
      expect(result[1]!.topicId).toBe("page-b");
      expect(result[2]!.topicId).toBe("page-c");
    });
  });
});
