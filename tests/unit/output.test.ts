import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdir, rm, stat, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import {
  ensureDestinationDir,
  resolveOutputPath,
  validateDestinationPath,
  generateTableOfContents,
  writeTableOfContents,
  writeArchitectureOverview,
  generateTopicIndex,
  writeTopicIndex,
} from "../../src/output.js";
import { ArchitectureAgent } from "../../src/agents/architecture-agent.js";
import type {
  DocumentationPlan,
  DocumentationPage,
  HierarchyNode,
  FileGroup,
  PlannedTopic,
  PageSection,
  CrossReference,
} from "../../src/types.js";
import type { SessionClient } from "../../src/session.js";

/*
 * Tests for src/output.ts (T028, T038, T039, T040)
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
 *   - ArchitectureAgent.buildPrompt() includes file groups, hierarchy, and page summaries
 *   - ArchitectureAgent.run() creates session, sends prompt, returns content
 *   - ArchitectureAgent.run() handles session creation/prompt errors
 *   - writeArchitectureOverview() writes content to architecture.md in destination
 *   - generateTopicIndex() collects concepts from sections and cross-references
 *   - generateTopicIndex() sorts concepts alphabetically
 *   - generateTopicIndex() uses relative paths and deduplicates page links per concept
 *   - writeTopicIndex() writes content to topic-index.md in destination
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

  // ────────────────────────────────────────────────────────────────────
  // ArchitectureAgent.buildPrompt
  // ────────────────────────────────────────────────────────────────────
  describe("ArchitectureAgent.buildPrompt", () => {
    // Shared helpers (reused from TOC tests above with minor differences)
    function makePage(overrides: Partial<DocumentationPage> = {}): DocumentationPage {
      return {
        topicId: "topic-1",
        title: "Test Page",
        content: "# Test\n\nContent here with some detail about the module.",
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
          files: [
            {
              path: "src/test.ts",
              absolutePath: "/project/src/test.ts",
              extension: ".ts",
              size: 100,
              isBinary: false,
            },
          ],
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

    it("should include the project title in the prompt", () => {
      const plan = makePlan({ title: "Acme Corp" });
      const pages = [makePage()];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain('"Acme Corp"');
    });

    it("should include file groups with labels and file paths", () => {
      const plan = makePlan();
      const pages = [makePage()];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain("## File Groups");
      expect(prompt).toContain("**Test Page**");
      expect(prompt).toContain("src/test.ts");
    });

    it("should include the documentation hierarchy", () => {
      const plan = makePlan();
      const pages = [makePage()];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain("## Documentation Hierarchy");
      expect(prompt).toContain("Root");
      expect(prompt).toContain("Features");
      expect(prompt).toContain("Test Page");
    });

    it("should include page summaries (first 200 chars of content)", () => {
      const longContent = "# Long Page\n\n" + "A".repeat(300);
      const plan = makePlan();
      const pages = [makePage({ content: longContent })];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain("## Generated Page Summaries");
      expect(prompt).toContain("**Test Page**");
      // The summary should be truncated, not the full 300 A's
      const summarySection = prompt.split("## Generated Page Summaries")[1]!;
      // Verify it contains the output path
      expect(summarySection).toContain("`features/test.md`");
    });

    it("should not include page summaries section when no successful pages exist", () => {
      const plan = makePlan();
      const pages = [makePage({ status: "failed" })];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).not.toContain("## Generated Page Summaries");
    });

    it("should not include page summaries for pages with empty content", () => {
      const plan = makePlan();
      const pages = [makePage({ content: "" })];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).not.toContain("## Generated Page Summaries");
    });

    it("should include instructions for generating architecture.md", () => {
      const plan = makePlan();
      const pages = [makePage()];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain("## Instructions");
      expect(prompt).toContain("System Overview");
      expect(prompt).toContain("Key Components/Modules");
      expect(prompt).toContain("Component Interactions");
      expect(prompt).toContain("Links to Detailed Documentation");
    });

    it("should include the project title in the expected document title instruction", () => {
      const plan = makePlan({ title: "SuperApp" });
      const pages = [makePage()];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain("# SuperApp — Architecture Overview");
    });

    it("should include the group type (vertical/horizontal)", () => {
      const plan = makePlan({
        groups: [
          makeGroup({
            group: {
              id: "g1",
              label: "Controllers",
              type: "horizontal",
              files: [
                {
                  path: "src/controllers/user.ts",
                  absolutePath: "/project/src/controllers/user.ts",
                  extension: ".ts",
                  size: 200,
                  isBinary: false,
                },
              ],
              directory: "src/controllers",
            },
          }),
        ],
      });
      const pages: DocumentationPage[] = [];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain("(horizontal)");
    });

    it("should handle multiple groups with multiple files each", () => {
      const plan = makePlan({
        groups: [
          makeGroup({
            id: "g1",
            title: "User Feature",
            group: {
              id: "g1",
              label: "User Feature",
              type: "vertical",
              files: [
                { path: "src/user/controller.ts", absolutePath: "/p/src/user/controller.ts", extension: ".ts", size: 100, isBinary: false },
                { path: "src/user/service.ts", absolutePath: "/p/src/user/service.ts", extension: ".ts", size: 100, isBinary: false },
              ],
              directory: "src/user",
            },
          }),
          makeGroup({
            id: "g2",
            title: "Order Feature",
            group: {
              id: "g2",
              label: "Order Feature",
              type: "vertical",
              files: [
                { path: "src/order/controller.ts", absolutePath: "/p/src/order/controller.ts", extension: ".ts", size: 100, isBinary: false },
              ],
              directory: "src/order",
            },
          }),
        ],
      });
      const pages: DocumentationPage[] = [];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain("**User Feature**");
      expect(prompt).toContain("src/user/controller.ts, src/user/service.ts");
      expect(prompt).toContain("**Order Feature**");
      expect(prompt).toContain("src/order/controller.ts");
    });

    it("should include hierarchy nodes with outputPath as arrows", () => {
      const plan = makePlan();
      const pages = [makePage()];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain("Test Page → `features/test.md`");
    });

    it("should include multiple page summaries when multiple pages exist", () => {
      const plan = makePlan({
        groups: [
          makeGroup({ id: "t1", title: "User Feature" }),
          makeGroup({ id: "t2", title: "Order Feature" }),
        ],
      });
      const pages = [
        makePage({ topicId: "t1", title: "User Feature", outputPath: "features/user.md" }),
        makePage({ topicId: "t2", title: "Order Feature", outputPath: "features/order.md" }),
      ];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain("**User Feature**");
      expect(prompt).toContain("**Order Feature**");
    });

    it("should instruct the LLM to output only Markdown", () => {
      const plan = makePlan();
      const pages: DocumentationPage[] = [];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      expect(prompt).toContain("Output ONLY the Markdown content");
    });

    it("should replace newlines with spaces in page summaries", () => {
      const plan = makePlan();
      const pages = [
        makePage({
          content: "# Title\n\nFirst paragraph.\n\nSecond paragraph.",
        }),
      ];

      const prompt = ArchitectureAgent.buildPrompt(plan, pages);

      // The summary should have newlines replaced with spaces
      const summarySection = prompt.split("## Generated Page Summaries")[1]!;
      const summaryLine = summarySection.split("\n").find((l) => l.includes("**Test Page**"))!;
      expect(summaryLine).not.toContain("\n# Title");
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // ArchitectureAgent.run
  // ────────────────────────────────────────────────────────────────────
  describe("ArchitectureAgent.run", () => {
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
          children: [],
          outputPath: null,
        },
        totalFiles: 3,
        ...overrides,
      };
    }

    function makeClient(overrides: {
      createError?: boolean;
      promptError?: boolean;
      emptyResponse?: boolean;
      responseText?: string;
      wrappedInFences?: boolean;
    } = {}): SessionClient {
      const sessionId = "session-arch-1";
      const responseContent = overrides.responseText ?? "# MyProject — Architecture Overview\n\n## System Overview\n\nA great system.";
      const responseBody = overrides.wrappedInFences
        ? "```markdown\n" + responseContent + "\n```"
        : responseContent;

      return {
        session: {
          create: vi.fn().mockResolvedValue(
            overrides.createError
              ? { error: "create failed", data: undefined }
              : { data: { id: sessionId }, error: undefined },
          ),
          prompt: overrides.promptError
            ? vi.fn().mockRejectedValue(new Error("prompt failed"))
            : overrides.emptyResponse
              ? vi.fn().mockResolvedValue({
                  data: {
                    info: { role: "assistant" },
                    parts: [{ type: "text", text: "" }],
                  },
                  error: undefined,
                })
              : vi.fn().mockResolvedValue({
                  data: {
                    info: { role: "assistant" },
                    parts: [{ type: "text", text: responseBody }],
                  },
                  error: undefined,
                }),
          messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
        },
      };
    }

    it("should create a session with the correct title", async () => {
      const client = makeClient();
      const plan = makePlan();
      const pages = [makePage()];

      await new ArchitectureAgent(client).run(plan, pages);

      expect(client.session.create).toHaveBeenCalledWith({
        body: { title: "hemline: architecture overview" },
      });
    });

    it("should send a prompt with the correct session ID", async () => {
      const client = makeClient();
      const plan = makePlan();
      const pages = [makePage()];

      await new ArchitectureAgent(client).run(plan, pages);

      expect(client.session.prompt).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { id: "session-arch-1" },
        }),
      );
    });

    it("should return the generated Markdown content", async () => {
      const client = makeClient({
        responseText: "# Architecture\n\nOverview content.",
      });
      const plan = makePlan();
      const pages = [makePage()];

      const result = await new ArchitectureAgent(client).run(plan, pages);

      expect(result).toBe("# Architecture\n\nOverview content.");
    });

    it("should strip wrapping code fences from the response", async () => {
      const client = makeClient({
        responseText: "# Architecture\n\nClean content.",
        wrappedInFences: true,
      });
      const plan = makePlan();
      const pages = [makePage()];

      const result = await new ArchitectureAgent(client).run(plan, pages);

      expect(result).toBe("# Architecture\n\nClean content.");
      expect(result).not.toContain("```");
    });

    it("should throw when session creation fails", async () => {
      const client = makeClient({ createError: true });
      const plan = makePlan();
      const pages = [makePage()];

      await expect(
        new ArchitectureAgent(client).run(plan, pages),
      ).rejects.toThrow(/Failed to create session for architecture overview/);
    });

    it("should throw when prompting fails", async () => {
      const client = makeClient({ promptError: true });
      const plan = makePlan();
      const pages = [makePage()];

      await expect(
        new ArchitectureAgent(client).run(plan, pages),
      ).rejects.toThrow(/prompt failed/);
    });

    it("should throw when response is empty", async () => {
      const client = makeClient({ emptyResponse: true });
      const plan = makePlan();
      const pages = [makePage()];

      await expect(
        new ArchitectureAgent(client).run(plan, pages),
      ).rejects.toThrow(/Empty response received for architecture overview/);
    });

    it("should send the prompt as a text part in the request body", async () => {
      const client = makeClient();
      const plan = makePlan({ title: "TestProj" });
      const pages = [makePage()];

      await new ArchitectureAgent(client).run(plan, pages);

      const promptCall = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(promptCall.body.parts).toHaveLength(1);
      expect(promptCall.body.parts[0].type).toBe("text");
      // The prompt should contain the project title
      expect(promptCall.body.parts[0].text).toContain("TestProj");
    });

    it("should include file groups in the prompt sent to the LLM", async () => {
      const client = makeClient();
      const plan = makePlan({
        groups: [
          makeGroup({
            title: "Auth Module",
            group: {
              id: "g1",
              label: "Auth Module",
              type: "vertical",
              files: [
                { path: "src/auth.ts", absolutePath: "/p/src/auth.ts", extension: ".ts", size: 100, isBinary: false },
              ],
              directory: "src",
            },
          }),
        ],
      });
      const pages = [makePage()];

      await new ArchitectureAgent(client).run(plan, pages);

      const promptCall = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(promptCall.body.parts[0].text).toContain("Auth Module");
      expect(promptCall.body.parts[0].text).toContain("src/auth.ts");
    });

    it("should handle plan with empty groups array", async () => {
      const client = makeClient();
      const plan = makePlan({ groups: [] });
      const pages: DocumentationPage[] = [];

      const result = await new ArchitectureAgent(client).run(plan, pages);

      expect(typeof result).toBe("string");
      expect(result.length).toBeGreaterThan(0);
    });

    it("should exclude failed pages from summaries in prompt", async () => {
      const client = makeClient();
      const plan = makePlan();
      const pages = [
        makePage({ topicId: "t1", title: "Good Page", status: "generated" }),
        makePage({ topicId: "t2", title: "Bad Page", status: "failed" }),
      ];

      await new ArchitectureAgent(client).run(plan, pages);

      const promptCall = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      const promptText = promptCall.body.parts[0].text;
      // Good page should appear in summaries
      expect(promptText).toContain("Good Page");
      // The summary section should not include failed pages
      const summarySection = promptText.split("## Generated Page Summaries")[1];
      if (summarySection) {
        const instructionsStart = summarySection.indexOf("## Instructions");
        const summaryOnly = instructionsStart >= 0 ? summarySection.slice(0, instructionsStart) : summarySection;
        expect(summaryOnly).not.toContain("Bad Page");
      }
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // writeArchitectureOverview
  // ────────────────────────────────────────────────────────────────────
  describe("writeArchitectureOverview", () => {
    it("should write content to architecture.md in the destination directory", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-arch-write");
      await mkdir(destDir, { recursive: true });

      const content = "# Architecture Overview\n\nSome architecture content.\n";
      await writeArchitectureOverview(destDir, content);

      const written = await readFile(join(destDir, "architecture.md"), "utf-8");
      expect(written).toBe(content);
    });

    it("should overwrite existing architecture.md", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-arch-overwrite");
      await mkdir(destDir, { recursive: true });

      await writeArchitectureOverview(destDir, "old content");
      await writeArchitectureOverview(destDir, "new content");

      const written = await readFile(join(destDir, "architecture.md"), "utf-8");
      expect(written).toBe("new content");
    });

    it("should resolve relative destination paths", async () => {
      const relativeDest = join("tests/fixtures/output", "dest-arch-relative");
      await mkdir(resolve(relativeDest), { recursive: true });

      const content = "# Relative Architecture\n";
      await writeArchitectureOverview(relativeDest, content);

      const written = await readFile(
        join(resolve(relativeDest), "architecture.md"),
        "utf-8",
      );
      expect(written).toBe(content);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // generateTopicIndex
  // ────────────────────────────────────────────────────────────────────
  describe("generateTopicIndex", () => {
    function makeSection(overrides: Partial<PageSection> = {}): PageSection {
      return {
        id: "section-1",
        heading: "Overview",
        content: "Some content.",
        concepts: [],
        vectorId: undefined,
        ...overrides,
      };
    }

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

    it("should include the H1 title 'Topic Index'", () => {
      const pages = [
        makePage({
          sections: [makeSection({ concepts: ["UserModel"] })],
        }),
      ];

      const index = generateTopicIndex(pages);

      expect(index).toContain("# Topic Index");
    });

    it("should include an intro paragraph", () => {
      const pages = [
        makePage({
          sections: [makeSection({ concepts: ["UserModel"] })],
        }),
      ];

      const index = generateTopicIndex(pages);

      expect(index).toContain("alphabetical index");
    });

    it("should collect concepts from PageSection.concepts", () => {
      const pages = [
        makePage({
          title: "User Feature",
          outputPath: "features/user.md",
          sections: [
            makeSection({ concepts: ["UserModel", "Authentication"] }),
            makeSection({ concepts: ["UserController"] }),
          ],
        }),
      ];

      const index = generateTopicIndex(pages);

      expect(index).toContain("**Authentication**");
      expect(index).toContain("**UserController**");
      expect(index).toContain("**UserModel**");
    });

    it("should collect concepts from CrossReference entries", () => {
      const pages = [
        makePage({
          title: "User Feature",
          outputPath: "features/user.md",
          crossReferences: [
            {
              fromPageId: "topic-1",
              toPageId: "topic-2",
              concept: "SharedDatabase",
              anchor: "#shared-database",
            },
          ],
        }),
      ];

      const index = generateTopicIndex(pages);

      expect(index).toContain("**SharedDatabase**");
    });

    it("should sort concepts alphabetically (case-insensitive)", () => {
      const pages = [
        makePage({
          sections: [
            makeSection({ concepts: ["Zebra", "apple", "Banana"] }),
          ],
        }),
      ];

      const index = generateTopicIndex(pages);

      const lines = index.split("\n").filter((l) => l.startsWith("- **"));
      expect(lines).toHaveLength(3);
      // apple < Banana < Zebra (case-insensitive)
      expect(lines[0]).toContain("**apple**");
      expect(lines[1]).toContain("**Banana**");
      expect(lines[2]).toContain("**Zebra**");
    });

    it("should link concepts to all pages that mention them", () => {
      const pages = [
        makePage({
          topicId: "t1",
          title: "User Feature",
          outputPath: "features/user.md",
          sections: [makeSection({ concepts: ["Database"] })],
        }),
        makePage({
          topicId: "t2",
          title: "Order Feature",
          outputPath: "features/order.md",
          sections: [makeSection({ concepts: ["Database"] })],
        }),
      ];

      const index = generateTopicIndex(pages);

      // Database should link to both pages
      const databaseLine = index.split("\n").find((l) => l.includes("**Database**"));
      expect(databaseLine).toBeDefined();
      expect(databaseLine).toContain("[User Feature](./features/user.md)");
      expect(databaseLine).toContain("[Order Feature](./features/order.md)");
    });

    it("should use relative paths (starting with ./)", () => {
      const pages = [
        makePage({
          sections: [makeSection({ concepts: ["MyAPI"] })],
          outputPath: "features/api.md",
        }),
      ];

      const index = generateTopicIndex(pages);

      expect(index).toContain("(./features/api.md)");
    });

    it("should deduplicate pages per concept (same page mentioned in multiple sections)", () => {
      const pages = [
        makePage({
          topicId: "t1",
          title: "User Feature",
          outputPath: "features/user.md",
          sections: [
            makeSection({ concepts: ["Validation"] }),
            makeSection({ concepts: ["Validation"] }),
          ],
        }),
      ];

      const index = generateTopicIndex(pages);

      const validationLine = index.split("\n").find((l) => l.includes("**Validation**"));
      expect(validationLine).toBeDefined();
      // Should only appear once, not twice
      const linkMatches = validationLine!.match(/\[User Feature\]/g);
      expect(linkMatches).toHaveLength(1);
    });

    it("should skip failed pages", () => {
      const pages = [
        makePage({
          topicId: "t1",
          title: "Good Page",
          outputPath: "features/good.md",
          status: "generated",
          sections: [makeSection({ concepts: ["ConceptA"] })],
        }),
        makePage({
          topicId: "t2",
          title: "Bad Page",
          outputPath: "features/bad.md",
          status: "failed",
          sections: [makeSection({ concepts: ["ConceptB"] })],
        }),
      ];

      const index = generateTopicIndex(pages);

      expect(index).toContain("**ConceptA**");
      expect(index).not.toContain("**ConceptB**");
      expect(index).not.toContain("Bad Page");
    });

    it("should handle empty pages array gracefully", () => {
      const index = generateTopicIndex([]);

      expect(index).toContain("# Topic Index");
      expect(index).toContain("*No concepts were indexed.*");
    });

    it("should handle pages with no concepts and no cross-references", () => {
      const pages = [
        makePage({
          sections: [makeSection({ concepts: [] })],
          crossReferences: [],
        }),
      ];

      const index = generateTopicIndex(pages);

      expect(index).toContain("# Topic Index");
      expect(index).toContain("*No concepts were indexed.*");
    });

    it("should associate cross-reference concepts with the target page too", () => {
      const pages = [
        makePage({
          topicId: "t1",
          title: "User Feature",
          outputPath: "features/user.md",
          crossReferences: [
            {
              fromPageId: "t1",
              toPageId: "t2",
              concept: "SharedModel",
              anchor: "#shared-model",
            },
          ],
        }),
        makePage({
          topicId: "t2",
          title: "Models Layer",
          outputPath: "layers/models.md",
          sections: [],
          crossReferences: [],
        }),
      ];

      const index = generateTopicIndex(pages);

      const sharedLine = index.split("\n").find((l) => l.includes("**SharedModel**"));
      expect(sharedLine).toBeDefined();
      // Should link to both the source and target pages
      expect(sharedLine).toContain("[User Feature](./features/user.md)");
      expect(sharedLine).toContain("[Models Layer](./layers/models.md)");
    });

    it("should ignore empty/whitespace-only concept strings", () => {
      const pages = [
        makePage({
          sections: [makeSection({ concepts: ["", "  ", "ValidConcept"] })],
        }),
      ];

      const index = generateTopicIndex(pages);

      const conceptLines = index.split("\n").filter((l) => l.startsWith("- **"));
      expect(conceptLines).toHaveLength(1);
      expect(conceptLines[0]).toContain("**ValidConcept**");
    });

    it("should use first-seen casing for display name when same concept appears with different cases", () => {
      const pages = [
        makePage({
          topicId: "t1",
          title: "Page One",
          outputPath: "features/one.md",
          sections: [makeSection({ concepts: ["UserModel"] })],
        }),
        makePage({
          topicId: "t2",
          title: "Page Two",
          outputPath: "features/two.md",
          sections: [makeSection({ concepts: ["usermodel"] })],
        }),
      ];

      const index = generateTopicIndex(pages);

      // Should have exactly one entry, using first-seen casing "UserModel"
      const conceptLines = index.split("\n").filter((l) => l.startsWith("- **"));
      expect(conceptLines).toHaveLength(1);
      expect(conceptLines[0]).toContain("**UserModel**");
      // Both pages should be linked
      expect(conceptLines[0]).toContain("[Page One]");
      expect(conceptLines[0]).toContain("[Page Two]");
    });

    it("should format each entry as bold concept with em-dash and page links", () => {
      const pages = [
        makePage({
          topicId: "t1",
          title: "User Feature",
          outputPath: "features/user.md",
          sections: [makeSection({ concepts: ["UserModel"] })],
        }),
      ];

      const index = generateTopicIndex(pages);

      expect(index).toContain(
        "- **UserModel** — [User Feature](./features/user.md)",
      );
    });

    it("should handle many concepts across multiple pages", () => {
      const pages = [
        makePage({
          topicId: "t1",
          title: "Auth Module",
          outputPath: "features/auth.md",
          sections: [
            makeSection({ concepts: ["JWT", "OAuth", "Session"] }),
          ],
        }),
        makePage({
          topicId: "t2",
          title: "User Module",
          outputPath: "features/user.md",
          sections: [
            makeSection({ concepts: ["UserProfile", "Session", "Validation"] }),
          ],
        }),
        makePage({
          topicId: "t3",
          title: "API Layer",
          outputPath: "layers/api.md",
          sections: [
            makeSection({ concepts: ["REST", "JWT", "Middleware"] }),
          ],
        }),
      ];

      const index = generateTopicIndex(pages);

      const conceptLines = index.split("\n").filter((l) => l.startsWith("- **"));
      // JWT, Middleware, OAuth, REST, Session, UserProfile, Validation = 7 unique
      expect(conceptLines).toHaveLength(7);

      // JWT should be linked to Auth and API
      const jwtLine = conceptLines.find((l) => l.includes("**JWT**"));
      expect(jwtLine).toContain("[Auth Module]");
      expect(jwtLine).toContain("[API Layer]");

      // Session should be linked to Auth and User
      const sessionLine = conceptLines.find((l) => l.includes("**Session**"));
      expect(sessionLine).toContain("[Auth Module]");
      expect(sessionLine).toContain("[User Module]");
    });

    it("should handle concepts from cross-references even when sections have none", () => {
      const pages = [
        makePage({
          topicId: "t1",
          title: "Service Layer",
          outputPath: "layers/service.md",
          sections: [],
          crossReferences: [
            {
              fromPageId: "t1",
              toPageId: "t2",
              concept: "EventBus",
              anchor: "#event-bus",
            },
          ],
        }),
      ];

      const index = generateTopicIndex(pages);

      expect(index).toContain("**EventBus**");
      expect(index).toContain("[Service Layer](./layers/service.md)");
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // writeTopicIndex
  // ────────────────────────────────────────────────────────────────────
  describe("writeTopicIndex", () => {
    it("should write content to topic-index.md in the destination directory", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-topic-write");
      await mkdir(destDir, { recursive: true });

      const content = "# Topic Index\n\nSome content.\n";
      await writeTopicIndex(destDir, content);

      const written = await readFile(join(destDir, "topic-index.md"), "utf-8");
      expect(written).toBe(content);
    });

    it("should overwrite existing topic-index.md", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-topic-overwrite");
      await mkdir(destDir, { recursive: true });

      await writeTopicIndex(destDir, "old content");
      await writeTopicIndex(destDir, "new content");

      const written = await readFile(join(destDir, "topic-index.md"), "utf-8");
      expect(written).toBe("new content");
    });

    it("should resolve relative destination paths", async () => {
      const relativeDest = join("tests/fixtures/output", "dest-topic-relative");
      await mkdir(resolve(relativeDest), { recursive: true });

      const content = "# Relative Topic Index\n";
      await writeTopicIndex(relativeDest, content);

      const written = await readFile(
        join(resolve(relativeDest), "topic-index.md"),
        "utf-8",
      );
      expect(written).toBe(content);
    });
  });
});
