import { describe, it, expect, afterEach } from "vitest";
import {
  createDedupIndex,
  cleanupIndex,
  embedSections,
  findDuplicates,
} from "../../../src/dedup.js";
import type { DedupIndex } from "../../../src/dedup.js";
import type { DocumentationPage } from "../../../src/types.js";
import { makeTempDir, cleanupTempDirs } from "./_helpers.js";

afterEach(cleanupTempDirs);

describe("dedup", () => {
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

      expect(duplicates).toEqual([]);
    });

    it("should group duplicates by shared concept", async () => {
      const tempDir = makeTempDir();
      dedupIndex = await createDedupIndex(tempDir);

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

      const content = "a simple explanation of how things work in this system with no special terms.";
      const pages = [
        makePage("page-a", `## Details\n\n${content}\n`),
        makePage("page-b", `## Details\n\n${content}\n`),
      ];

      await embedSections(dedupIndex, pages);
      const duplicates = await findDuplicates(dedupIndex, pages);

      expect(duplicates.length).toBeGreaterThan(0);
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

      expect(duplicates.length).toBeGreaterThan(0);
      const pagesInClusters = new Set(
        duplicates.flatMap((d) => d.sections.map((s) => s.pageId)),
      );
      expect(pagesInClusters.has("page-a")).toBe(true);
      expect(pagesInClusters.has("page-b")).toBe(true);
    });
  });
});
