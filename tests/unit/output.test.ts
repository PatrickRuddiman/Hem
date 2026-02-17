import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdir, rm, stat, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import {
  ensureDestinationDir,
  resolveOutputPath,
  validateDestinationPath,
  generateTableOfContents,
  writeTableOfContents,
} from "../../src/output.js";
import type {
  DocumentationPlan,
  DocumentationPage,
  HierarchyNode,
  FileGroup,
  PlannedTopic,
} from "../../src/types.js";

/*
 * Tests for src/output.ts (T028, T038)
 *
 * Verifies:
 *   - ensureDestinationDir() creates destination + features/ + layers/ subdirs
 *   - ensureDestinationDir() handles already-existing directories idempotently
 *   - ensureDestinationDir() resolves relative paths to absolute
 *   - resolveOutputPath() resolves valid relative paths within destination
 *   - resolveOutputPath() rejects paths that escape the destination
 *   - resolveOutputPath() rejects paths with ".." traversal
 *   - validateDestinationPath() logs when destination is inside source
 *   - validateDestinationPath() stays silent when destination is outside source
 *   - generateTableOfContents() produces correct Markdown structure from hierarchy
 *   - generateTableOfContents() marks failed/missing pages
 *   - generateTableOfContents() handles flat hierarchy fallback
 *   - writeTableOfContents() writes content to index.md in destination
 */

// ── Test fixture paths ───────────────────────────────────────────────────

const FIXTURES_ROOT = resolve("tests/fixtures/output");

// ── Setup / Teardown ─────────────────────────────────────────────────────

beforeAll(async () => {
  await rm(FIXTURES_ROOT, { recursive: true, force: true });
  await mkdir(FIXTURES_ROOT, { recursive: true });
});

afterAll(async () => {
  await rm(FIXTURES_ROOT, { recursive: true, force: true });
});

// ── Helper ───────────────────────────────────────────────────────────────

async function dirExists(path: string): Promise<boolean> {
  try {
    const s = await stat(path);
    return s.isDirectory();
  } catch {
    return false;
  }
}

// ── Tests ────────────────────────────────────────────────────────────────

describe("output", () => {
  // ────────────────────────────────────────────────────────────────────
  // ensureDestinationDir
  // ────────────────────────────────────────────────────────────────────
  describe("ensureDestinationDir", () => {
    it("should create the destination directory if it does not exist", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-new");
      expect(await dirExists(destDir)).toBe(false);

      await ensureDestinationDir(destDir);

      expect(await dirExists(destDir)).toBe(true);
    });

    it("should create the features/ subdirectory", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-features");
      await ensureDestinationDir(destDir);

      expect(await dirExists(join(destDir, "features"))).toBe(true);
    });

    it("should create the layers/ subdirectory", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-layers");
      await ensureDestinationDir(destDir);

      expect(await dirExists(join(destDir, "layers"))).toBe(true);
    });

    it("should create all three directories in a single call", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-all");
      await ensureDestinationDir(destDir);

      expect(await dirExists(destDir)).toBe(true);
      expect(await dirExists(join(destDir, "features"))).toBe(true);
      expect(await dirExists(join(destDir, "layers"))).toBe(true);
    });

    it("should be idempotent — no error when directories already exist", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-idempotent");
      await ensureDestinationDir(destDir);
      // Call again — should not throw
      await expect(ensureDestinationDir(destDir)).resolves.toBeUndefined();
    });

    it("should resolve relative paths to absolute", async () => {
      // Use a relative path and verify the directories are created
      // at the correct absolute location.
      const relativeDest = join("tests/fixtures/output", "dest-relative");
      await ensureDestinationDir(relativeDest);

      const absoluteDest = resolve(relativeDest);
      expect(await dirExists(absoluteDest)).toBe(true);
      expect(await dirExists(join(absoluteDest, "features"))).toBe(true);
      expect(await dirExists(join(absoluteDest, "layers"))).toBe(true);
    });

    it("should create nested destination paths", async () => {
      const destDir = join(FIXTURES_ROOT, "deep", "nested", "path");
      await ensureDestinationDir(destDir);

      expect(await dirExists(destDir)).toBe(true);
      expect(await dirExists(join(destDir, "features"))).toBe(true);
      expect(await dirExists(join(destDir, "layers"))).toBe(true);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // resolveOutputPath
  // ────────────────────────────────────────────────────────────────────
  describe("resolveOutputPath", () => {
    it("should resolve a simple relative path within destination", () => {
      const dest = "/project/docs";
      const result = resolveOutputPath(dest, "index.md");
      expect(result).toBe(join(resolve(dest), "index.md"));
    });

    it("should resolve a nested relative path within destination", () => {
      const dest = "/project/docs";
      const result = resolveOutputPath(dest, "features/user.md");
      expect(result).toBe(join(resolve(dest), "features", "user.md"));
    });

    it("should resolve paths in the layers/ subdirectory", () => {
      const dest = "/project/docs";
      const result = resolveOutputPath(dest, "layers/controllers.md");
      expect(result).toBe(join(resolve(dest), "layers", "controllers.md"));
    });

    it("should reject paths with '..' that escape the destination", () => {
      const dest = "/project/docs";
      expect(() => resolveOutputPath(dest, "../secret.txt")).toThrow(
        /escapes the destination directory/,
      );
    });

    it("should reject paths with nested '..' that escape the destination", () => {
      const dest = "/project/docs";
      expect(() => resolveOutputPath(dest, "features/../../secret.txt")).toThrow(
        /escapes the destination directory/,
      );
    });

    it("should reject paths with deep '..' traversal", () => {
      const dest = "/project/docs";
      expect(() =>
        resolveOutputPath(dest, "a/b/../../../../etc/passwd"),
      ).toThrow(/escapes the destination directory/);
    });

    it("should allow '..' segments that stay within the destination", () => {
      const dest = "/project/docs";
      // features/../layers/file.md resolves to layers/file.md (still in dest)
      const result = resolveOutputPath(dest, "features/../layers/file.md");
      expect(result).toBe(join(resolve(dest), "layers", "file.md"));
    });

    it("should handle relative destination paths by resolving them", () => {
      const dest = "docs/output";
      const result = resolveOutputPath(dest, "index.md");
      expect(result).toBe(join(resolve(dest), "index.md"));
    });

    it("should handle paths with redundant separators", () => {
      const dest = "/project/docs";
      const result = resolveOutputPath(dest, "features//user.md");
      expect(result).toBe(join(resolve(dest), "features", "user.md"));
    });

    it("should handle current directory segment '.'", () => {
      const dest = "/project/docs";
      const result = resolveOutputPath(dest, "./features/user.md");
      expect(result).toBe(join(resolve(dest), "features", "user.md"));
    });

    it("should reject absolute paths that differ from destination", () => {
      const dest = "/project/docs";
      // An absolute path is resolved as-is; if it doesn't fall within dest,
      // it must be rejected
      expect(() => resolveOutputPath(dest, "/etc/passwd")).toThrow(
        /escapes the destination directory/,
      );
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // validateDestinationPath
  // ────────────────────────────────────────────────────────────────────
  describe("validateDestinationPath", () => {
    it("should log a note when destination is inside source", () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      validateDestinationPath("/project/src/docs", "/project/src");

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("inside source");
      expect(logSpy.mock.calls[0][0]).toContain("excluded from scanning");

      logSpy.mockRestore();
    });

    it("should log a note when destination equals source", () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      validateDestinationPath("/project/src", "/project/src");

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("inside source");

      logSpy.mockRestore();
    });

    it("should not log when destination is outside source", () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      validateDestinationPath("/project/docs", "/project/src");

      expect(logSpy).not.toHaveBeenCalled();

      logSpy.mockRestore();
    });

    it("should not log when destination is a sibling directory", () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      validateDestinationPath("/project/docs", "/project/data");

      expect(logSpy).not.toHaveBeenCalled();

      logSpy.mockRestore();
    });

    it("should not log when destination starts with same prefix but is not a child", () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      // /project/srcExtra is NOT inside /project/src
      validateDestinationPath("/project/srcExtra", "/project/src");

      expect(logSpy).not.toHaveBeenCalled();

      logSpy.mockRestore();
    });

    it("should handle relative paths by resolving them", () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      // Both resolve to the same dir, so destination === source
      validateDestinationPath(".", ".");

      expect(logSpy).toHaveBeenCalledOnce();

      logSpy.mockRestore();
    });

    it("should log when destination is deeply nested inside source", () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      validateDestinationPath(
        "/project/src/deep/nested/docs",
        "/project/src",
      );

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("inside source");

      logSpy.mockRestore();
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // generateTableOfContents
  // ────────────────────────────────────────────────────────────────────
  describe("generateTableOfContents", () => {
    // Shared helpers to build test fixtures
    function makePage(overrides: Partial<DocumentationPage> = {}): DocumentationPage {
      return {
        topicId: "topic-1",
        title: "Test Page",
        content: "# Test\n\nContent here.",
        outputPath: "features/test.md",
        sections: [],
        relatedFiles: ["src/test.ts"],
        crossReferences: [],
        status: "generated",
        error: undefined,
        ...overrides,
      };
    }

    function makeGroup(overrides: Partial<PlannedTopic> = {}): PlannedTopic {
      return {
        id: "topic-1",
        title: "Test Page",
        group: {
          id: "group-1",
          label: "Test Group",
          type: "vertical",
          files: [],
          directory: "src",
        },
        outputPath: "features/test.md",
        level: "module",
        dependsOn: [],
        ...overrides,
      };
    }

    function makePlan(overrides: Partial<DocumentationPlan> = {}): DocumentationPlan {
      return {
        title: "MyProject",
        groups: [makeGroup()],
        hierarchy: {
          id: "root",
          label: "Root",
          children: [
            {
              id: "features",
              label: "Features",
              children: [
                {
                  id: "topic-1",
                  label: "Test Page",
                  children: [],
                  outputPath: "features/test.md",
                },
              ],
              outputPath: null,
            },
          ],
          outputPath: null,
        },
        totalFiles: 3,
        ...overrides,
      };
    }

    it("should include the project title as H1", () => {
      const plan = makePlan({ title: "Acme Corp" });
      const pages = [makePage()];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("# Acme Corp Documentation");
    });

    it("should include an intro paragraph with file and page counts", () => {
      const plan = makePlan({ totalFiles: 10 });
      const pages = [
        makePage({ topicId: "t1", status: "generated" }),
        makePage({ topicId: "t2", status: "generated" }),
        makePage({ topicId: "t3", status: "failed" }),
      ];

      const toc = generateTableOfContents(plan, pages);

      // 2 successful pages out of 3
      expect(toc).toContain("10 source files");
      expect(toc).toContain("2 documentation pages");
    });

    it("should include links to architecture.md and topic-index.md", () => {
      const plan = makePlan();
      const pages = [makePage()];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("[Architecture Overview](./architecture.md)");
      expect(toc).toContain("[Topic Index](./topic-index.md)");
    });

    it("should include a Quick Navigation section", () => {
      const plan = makePlan();
      const pages = [makePage()];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("## Quick Navigation");
    });

    it("should include a Contents section", () => {
      const plan = makePlan();
      const pages = [makePage()];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("## Contents");
    });

    it("should render hierarchy nodes with relative links", () => {
      const plan = makePlan();
      const pages = [makePage()];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("[Test Page](./features/test.md)");
    });

    it("should render non-leaf nodes as bold text without links", () => {
      const plan = makePlan();
      const pages = [makePage()];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("**Features**");
    });

    it("should render nested children with indentation", () => {
      const plan = makePlan({
        hierarchy: {
          id: "root",
          label: "Root",
          children: [
            {
              id: "features",
              label: "Features",
              children: [
                {
                  id: "topic-1",
                  label: "User",
                  children: [],
                  outputPath: "features/user.md",
                },
                {
                  id: "topic-2",
                  label: "Order",
                  children: [],
                  outputPath: "features/order.md",
                },
              ],
              outputPath: null,
            },
          ],
          outputPath: null,
        },
      });
      const pages = [
        makePage({ topicId: "topic-1", title: "User Feature", outputPath: "features/user.md" }),
        makePage({ topicId: "topic-2", title: "Order Feature", outputPath: "features/order.md" }),
      ];

      const toc = generateTableOfContents(plan, pages);

      // Top-level non-leaf node
      expect(toc).toContain("- **Features**");
      // Indented children
      expect(toc).toContain("  - [User](./features/user.md)");
      expect(toc).toContain("  - [Order](./features/order.md)");
    });

    it("should mark failed pages with a not-generated note", () => {
      const plan = makePlan();
      const pages = [
        makePage({ status: "failed", outputPath: "features/test.md" }),
      ];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("*(not generated)*");
    });

    it("should mark missing pages (in hierarchy but not in pages array) with a note", () => {
      const plan = makePlan();
      // No matching page for the hierarchy node
      const pages: DocumentationPage[] = [];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("*(not generated)*");
    });

    it("should handle a flat hierarchy (no children on root) by listing topics directly", () => {
      const plan = makePlan({
        hierarchy: {
          id: "root",
          label: "Root",
          children: [],
          outputPath: null,
        },
        groups: [
          makeGroup({ id: "t1", title: "Page One", outputPath: "features/one.md" }),
          makeGroup({ id: "t2", title: "Page Two", outputPath: "layers/two.md" }),
        ],
      });
      const pages = [
        makePage({ topicId: "t1", title: "Page One", outputPath: "features/one.md" }),
        makePage({ topicId: "t2", title: "Page Two", outputPath: "layers/two.md" }),
      ];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("[Page One](./features/one.md)");
      expect(toc).toContain("[Page Two](./layers/two.md)");
    });

    it("should handle both features and layers sections", () => {
      const plan = makePlan({
        hierarchy: {
          id: "root",
          label: "Root",
          children: [
            {
              id: "features",
              label: "Features",
              children: [
                { id: "t1", label: "User", children: [], outputPath: "features/user.md" },
              ],
              outputPath: null,
            },
            {
              id: "layers",
              label: "Layers",
              children: [
                { id: "t2", label: "Controllers", children: [], outputPath: "layers/controllers.md" },
              ],
              outputPath: null,
            },
          ],
          outputPath: null,
        },
      });
      const pages = [
        makePage({ topicId: "t1", title: "User Feature", outputPath: "features/user.md" }),
        makePage({ topicId: "t2", title: "Controllers Layer", outputPath: "layers/controllers.md" }),
      ];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("**Features**");
      expect(toc).toContain("**Layers**");
      expect(toc).toContain("[User](./features/user.md)");
      expect(toc).toContain("[Controllers](./layers/controllers.md)");
    });

    it("should include the page title as a description after the link", () => {
      const plan = makePlan();
      const pages = [
        makePage({ title: "User Feature Documentation", outputPath: "features/test.md" }),
      ];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("— User Feature Documentation");
    });

    it("should use relative paths (starting with ./)", () => {
      const plan = makePlan();
      const pages = [makePage()];

      const toc = generateTableOfContents(plan, pages);

      // All doc links should start with ./
      const linkPattern = /\]\(\.\//g;
      const matches = toc.match(linkPattern);
      // At least architecture.md, topic-index.md, and the test page
      expect(matches).not.toBeNull();
      expect(matches!.length).toBeGreaterThanOrEqual(3);
    });

    it("should handle an empty pages array gracefully", () => {
      const plan = makePlan({ totalFiles: 0 });
      const pages: DocumentationPage[] = [];

      const toc = generateTableOfContents(plan, pages);

      expect(toc).toContain("# MyProject Documentation");
      expect(toc).toContain("0 documentation pages");
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // writeTableOfContents
  // ────────────────────────────────────────────────────────────────────
  describe("writeTableOfContents", () => {
    it("should write content to index.md in the destination directory", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-toc-write");
      await mkdir(destDir, { recursive: true });

      const content = "# Test TOC\n\nSome content.\n";
      await writeTableOfContents(destDir, content);

      const written = await readFile(join(destDir, "index.md"), "utf-8");
      expect(written).toBe(content);
    });

    it("should overwrite existing index.md", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-toc-overwrite");
      await mkdir(destDir, { recursive: true });

      await writeTableOfContents(destDir, "old content");
      await writeTableOfContents(destDir, "new content");

      const written = await readFile(join(destDir, "index.md"), "utf-8");
      expect(written).toBe("new content");
    });

    it("should resolve relative destination paths", async () => {
      const relativeDest = join("tests/fixtures/output", "dest-toc-relative");
      await mkdir(resolve(relativeDest), { recursive: true });

      const content = "# Relative TOC\n";
      await writeTableOfContents(relativeDest, content);

      const written = await readFile(
        join(resolve(relativeDest), "index.md"),
        "utf-8",
      );
      expect(written).toBe(content);
    });
  });
});
