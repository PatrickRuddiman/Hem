import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdir, rm, stat, readFile, writeFile, readdir, access, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  ensureDestinationDir,
  resolveOutputPath,
  validateDestinationPath,
  generateTableOfContents,
  generateTocLinkList,
  replaceTocPlaceholder,
  fileToTitle,
  writeTableOfContents,
  writeArchitectureOverview,
  scanDocFiles,
  toKebabCase,
  removeEmptyDirs,
} from "../../src/output.js";

/*
 * Tests for src/output.ts
 *
 * Verifies:
 *   - ensureDestinationDir() creates destination + tsgs/ subdir (only prescribed dir)
 *   - ensureDestinationDir() handles already-existing directories idempotently
 *   - ensureDestinationDir() resolves relative paths to absolute
 *   - resolveOutputPath() resolves valid relative paths within destination
 *   - resolveOutputPath() rejects paths that escape the destination
 *   - resolveOutputPath() rejects paths with ".." traversal
 *   - validateDestinationPath() logs when destination is inside source
 *   - validateDestinationPath() stays silent when destination is outside source
 *   - scanDocFiles() discovers .md files in the destination directory
 *   - generateTableOfContents() produces correct Markdown from project name + file list
 *   - writeTableOfContents() writes content to index.md in destination
 *   - writeArchitectureOverview() writes content to architecture.md in destination
 *   - toKebabCase() converts names to kebab-case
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

    it("should NOT create features/ subdirectory (agent-chosen)", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-no-features");
      await ensureDestinationDir(destDir);

      expect(await dirExists(join(destDir, "features"))).toBe(false);
    });

    it("should NOT create layers/ subdirectory (agent-chosen)", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-no-layers");
      await ensureDestinationDir(destDir);

      expect(await dirExists(join(destDir, "layers"))).toBe(false);
    });

    it("should create the tsgs/ subdirectory", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-tsgs");
      await ensureDestinationDir(destDir);

      expect(await dirExists(join(destDir, "tsgs"))).toBe(true);
    });

    it("should create destination + tsgs/ in a single call", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-all");
      await ensureDestinationDir(destDir);

      expect(await dirExists(destDir)).toBe(true);
      expect(await dirExists(join(destDir, "tsgs"))).toBe(true);
    });

    it("should be idempotent — no error when directories already exist", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-idempotent");
      await ensureDestinationDir(destDir);
      // Call again — should not throw
      await expect(ensureDestinationDir(destDir)).resolves.toBeUndefined();
    });

    it("should resolve relative paths to absolute", async () => {
      const relativeDest = join("tests/fixtures/output", "dest-relative");
      await ensureDestinationDir(relativeDest);

      const absoluteDest = resolve(relativeDest);
      expect(await dirExists(absoluteDest)).toBe(true);
      expect(await dirExists(join(absoluteDest, "tsgs"))).toBe(true);
    });

    it("should create nested destination paths", async () => {
      const destDir = join(FIXTURES_ROOT, "deep", "nested", "path");
      await ensureDestinationDir(destDir);

      expect(await dirExists(destDir)).toBe(true);
      expect(await dirExists(join(destDir, "tsgs"))).toBe(true);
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

    it("should resolve paths in the tsgs/ subdirectory", () => {
      const dest = "/project/docs";
      const result = resolveOutputPath(dest, "tsgs/database-connectivity.md");
      expect(result).toBe(join(resolve(dest), "tsgs", "database-connectivity.md"));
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
  // scanDocFiles
  // ────────────────────────────────────────────────────────────────────
  describe("scanDocFiles", () => {
    it("should return an empty array for an empty directory", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-scan-empty");
      await mkdir(destDir, { recursive: true });

      const files = await scanDocFiles(destDir);

      expect(files).toEqual([]);
    });

    it("should find .md files in the root of the destination", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-scan-root");
      await mkdir(destDir, { recursive: true });
      await writeFile(join(destDir, "index.md"), "# Index");
      await writeFile(join(destDir, "architecture.md"), "# Arch");

      const files = await scanDocFiles(destDir);

      expect(files).toContain("architecture.md");
      expect(files).toContain("index.md");
    });

    it("should find .md files in subdirectories", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-scan-sub");
      await mkdir(join(destDir, "features"), { recursive: true });
      await mkdir(join(destDir, "layers"), { recursive: true });
      await writeFile(join(destDir, "features", "user.md"), "# User");
      await writeFile(join(destDir, "layers", "controllers.md"), "# Controllers");

      const files = await scanDocFiles(destDir);

      expect(files).toContain("features/user.md");
      expect(files).toContain("layers/controllers.md");
    });

    it("should return sorted results", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-scan-sorted");
      await mkdir(join(destDir, "features"), { recursive: true });
      await mkdir(join(destDir, "layers"), { recursive: true });
      await writeFile(join(destDir, "features", "zebra.md"), "z");
      await writeFile(join(destDir, "features", "alpha.md"), "a");
      await writeFile(join(destDir, "layers", "beta.md"), "b");

      const files = await scanDocFiles(destDir);

      expect(files).toEqual([
        "features/alpha.md",
        "features/zebra.md",
        "layers/beta.md",
      ]);
    });

    it("should ignore non-.md files", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-scan-filter");
      await mkdir(destDir, { recursive: true });
      await writeFile(join(destDir, "readme.md"), "# Readme");
      await writeFile(join(destDir, "data.json"), "{}");
      await writeFile(join(destDir, "script.ts"), "export {}");

      const files = await scanDocFiles(destDir);

      expect(files).toEqual(["readme.md"]);
    });

    it("should return an empty array for a non-existent directory", async () => {
      const files = await scanDocFiles(join(FIXTURES_ROOT, "does-not-exist"));

      expect(files).toEqual([]);
    });

    it("should find .md files in tsgs/ subdirectory", async () => {
      const destDir = join(FIXTURES_ROOT, "dest-scan-tsgs");
      await mkdir(join(destDir, "tsgs"), { recursive: true });
      await writeFile(join(destDir, "tsgs", "db-issues.md"), "# DB");

      const files = await scanDocFiles(destDir);

      expect(files).toContain("tsgs/db-issues.md");
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // generateTableOfContents
  // ────────────────────────────────────────────────────────────────────
  describe("generateTableOfContents", () => {
    it("should include the project title as H1", () => {
      const toc = generateTableOfContents("Acme Corp", ["features/test.md"]);

      expect(toc).toContain("# Acme Corp Documentation");
    });

    it("should include an intro paragraph with page count", () => {
      const toc = generateTableOfContents("MyProject", [
        "features/user.md",
        "features/order.md",
        "index.md",
      ]);

      // 2 pages (index.md is excluded from the count)
      expect(toc).toContain("2 pages");
    });

    it("should include a link to architecture.md when present", () => {
      const toc = generateTableOfContents("MyProject", [
        "architecture.md",
        "features/user.md",
      ]);

      expect(toc).toContain("[Architecture Overview](./architecture.md)");
    });

    it("should include a Quick navigation section when architecture.md exists", () => {
      const toc = generateTableOfContents("MyProject", [
        "architecture.md",
        "features/user.md",
      ]);

      expect(toc).toContain("## Quick navigation");
    });

    it("should not include Quick navigation when architecture.md is absent", () => {
      const toc = generateTableOfContents("MyProject", ["features/user.md"]);

      expect(toc).not.toContain("## Quick navigation");
    });

    it("should render dynamic subdirectory sections with links", () => {
      const toc = generateTableOfContents("MyProject", [
        "auth/user-authentication.md",
        "auth/order-management.md",
      ]);

      expect(toc).toContain("## Auth");
      expect(toc).toContain("[User Authentication](./auth/user-authentication.md)");
      expect(toc).toContain("[Order Management](./auth/order-management.md)");
    });

    it("should render multiple dynamic subdirectory sections alphabetically", () => {
      const toc = generateTableOfContents("MyProject", [
        "api/controllers.md",
        "infra/services.md",
      ]);

      expect(toc).toContain("## Api");
      expect(toc).toContain("## Infra");
      expect(toc).toContain("[Controllers](./api/controllers.md)");
      expect(toc).toContain("[Services](./infra/services.md)");
      // Api should come before Infra (alphabetical)
      const apiIdx = toc.indexOf("## Api");
      const infraIdx = toc.indexOf("## Infra");
      expect(apiIdx).toBeLessThan(infraIdx);
    });

    it("should render troubleshooting guides section with links", () => {
      const toc = generateTableOfContents("MyProject", [
        "tsgs/database-connectivity.md",
      ]);

      expect(toc).toContain("## Troubleshooting Guides");
      expect(toc).toContain("[Database Connectivity](./tsgs/database-connectivity.md)");
    });

    it("should render Overview section for top-level non-special files", () => {
      const toc = generateTableOfContents("MyProject", [
        "getting-started.md",
      ]);

      expect(toc).toContain("## Overview");
      expect(toc).toContain("[Getting Started](./getting-started.md)");
    });

    it("should not include index.md or architecture.md in Overview section", () => {
      const toc = generateTableOfContents("MyProject", [
        "index.md",
        "architecture.md",
      ]);

      expect(toc).not.toContain("## Overview");
    });

    it("should handle multiple dynamic subdirectory sections", () => {
      const toc = generateTableOfContents("MyProject", [
        "features/user.md",
        "layers/controllers.md",
      ]);

      expect(toc).toContain("## Features");
      expect(toc).toContain("## Layers");
      expect(toc).toContain("[User](./features/user.md)");
      expect(toc).toContain("[Controllers](./layers/controllers.md)");
    });

    it("should use relative paths (starting with ./)", () => {
      const toc = generateTableOfContents("MyProject", [
        "architecture.md",
        "auth/test.md",
      ]);

      const linkPattern = /\]\(\.\//g;
      const matches = toc.match(linkPattern);
      expect(matches).not.toBeNull();
      expect(matches!.length).toBeGreaterThanOrEqual(2);
    });

    it("should handle an empty file list gracefully", () => {
      const toc = generateTableOfContents("MyProject", []);

      expect(toc).toContain("# MyProject Documentation");
      expect(toc).toContain("0 pages");
    });

    it("should convert kebab-case filenames to Title Case for display", () => {
      const toc = generateTableOfContents("MyProject", [
        "auth/user-authentication.md",
      ]);

      expect(toc).toContain("[User Authentication]");
    });

    it("should convert kebab-case directory names to Title Case headings", () => {
      const toc = generateTableOfContents("MyProject", [
        "user-auth/login.md",
      ]);

      expect(toc).toContain("## User Auth");
    });

    it("should not include a subdirectory section when no files for that dir exist", () => {
      const toc = generateTableOfContents("MyProject", [
        "auth/user.md",
      ]);

      expect(toc).not.toContain("## Layers");
    });

    it("should not include TSG section when no TSG files exist", () => {
      const toc = generateTableOfContents("MyProject", [
        "auth/user.md",
      ]);

      expect(toc).not.toContain("## Troubleshooting Guides");
    });

    it("should sort files within each section", () => {
      const toc = generateTableOfContents("MyProject", [
        "auth/zebra.md",
        "auth/alpha.md",
        "auth/beta.md",
      ]);

      const lines = toc.split("\n");
      const authLinks = lines.filter((l) => l.includes("](./auth/"));
      expect(authLinks[0]).toContain("alpha");
      expect(authLinks[1]).toContain("beta");
      expect(authLinks[2]).toContain("zebra");
    });

    it("should handle all sections together", () => {
      const toc = generateTableOfContents("MyProject", [
        "architecture.md",
        "auth/login.md",
        "infra/services.md",
        "tsgs/db-issues.md",
        "getting-started.md",
        "index.md",
      ]);

      expect(toc).toContain("## Quick navigation");
      expect(toc).toContain("## Auth");
      expect(toc).toContain("## Infra");
      expect(toc).toContain("## Troubleshooting Guides");
      expect(toc).toContain("## Overview");
      // Page count should exclude index.md
      expect(toc).toContain("5 pages");
    });

    it("should place subdirectory sections before TSGs, TSGs before Overview", () => {
      const toc = generateTableOfContents("MyProject", [
        "auth/login.md",
        "tsgs/db-issues.md",
        "getting-started.md",
      ]);

      const authIdx = toc.indexOf("## Auth");
      const tsgIdx = toc.indexOf("## Troubleshooting Guides");
      const overviewIdx = toc.indexOf("## Overview");
      expect(authIdx).toBeLessThan(tsgIdx);
      expect(tsgIdx).toBeLessThan(overviewIdx);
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
  // toKebabCase
  // ────────────────────────────────────────────────────────────────────
  describe("toKebabCase", () => {
    it("should convert simple names to kebab-case", () => {
      expect(toKebabCase("Database Connectivity")).toBe("database-connectivity");
    });

    it("should handle single words", () => {
      expect(toKebabCase("Authentication")).toBe("authentication");
    });

    it("should convert uppercase names", () => {
      expect(toKebabCase("DEPLOYMENT ISSUES")).toBe("deployment-issues");
    });

    it("should handle names with special characters", () => {
      expect(toKebabCase("Database (Primary)")).toBe("database-primary");
    });

    it("should strip leading and trailing hyphens", () => {
      expect(toKebabCase("  --hello-world--  ")).toBe("hello-world");
    });

    it("should collapse multiple non-alphanumeric characters to single hyphen", () => {
      expect(toKebabCase("foo   bar___baz")).toBe("foo-bar-baz");
    });

    it("should handle empty string", () => {
      expect(toKebabCase("")).toBe("");
    });

    it("should handle whitespace-only string", () => {
      expect(toKebabCase("   ")).toBe("");
    });

    it("should handle names with numbers", () => {
      expect(toKebabCase("Redis 6 Cluster")).toBe("redis-6-cluster");
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // removeEmptyDirs
  // ────────────────────────────────────────────────────────────────────
  describe("removeEmptyDirs", () => {
    let tmpRoot: string;

    beforeAll(async () => {
      tmpRoot = await mkdtemp(join(tmpdir(), "hem-removeEmptyDirs-"));
    });

    afterAll(async () => {
      await rm(tmpRoot, { recursive: true, force: true });
    });

    /** Create a fresh destination dir inside tmpRoot for each test. */
    async function makeDest(name: string): Promise<string> {
      const dest = join(tmpRoot, name);
      await mkdir(dest, { recursive: true });
      return dest;
    }

    async function pathExists(p: string): Promise<boolean> {
      try {
        await access(p);
        return true;
      } catch {
        return false;
      }
    }

    it("should remove a single empty subdirectory", async () => {
      const dest = await makeDest("single-empty");
      await mkdir(join(dest, "empty-dir"), { recursive: true });

      await removeEmptyDirs(dest);

      expect(await pathExists(join(dest, "empty-dir"))).toBe(false);
      // Root destination still exists
      expect(await dirExists(dest)).toBe(true);
    });

    it("should remove nested empty directories bottom-up", async () => {
      const dest = await makeDest("nested-empty");
      await mkdir(join(dest, "a", "b", "c"), { recursive: true });

      await removeEmptyDirs(dest);

      expect(await pathExists(join(dest, "a", "b", "c"))).toBe(false);
      expect(await pathExists(join(dest, "a", "b"))).toBe(false);
      expect(await pathExists(join(dest, "a"))).toBe(false);
      expect(await dirExists(dest)).toBe(true);
    });

    it("should leave directories that contain files", async () => {
      const dest = await makeDest("has-file");
      await mkdir(join(dest, "has-file"), { recursive: true });
      await writeFile(join(dest, "has-file", "readme.md"), "# Hello");

      await removeEmptyDirs(dest);

      expect(await dirExists(join(dest, "has-file"))).toBe(true);
      const content = await readFile(join(dest, "has-file", "readme.md"), "utf-8");
      expect(content).toBe("# Hello");
    });

    it("should NOT remove the root destination directory", async () => {
      const dest = await makeDest("empty-root");
      // dest exists but is completely empty

      await removeEmptyDirs(dest);

      expect(await dirExists(dest)).toBe(true);
    });

    it("should handle a mixed scenario — remove only empty dirs", async () => {
      const dest = await makeDest("mixed");
      // keep/ has a file — should survive
      await mkdir(join(dest, "keep"), { recursive: true });
      await writeFile(join(dest, "keep", "file.md"), "content");
      // empty/ has nothing — should be removed
      await mkdir(join(dest, "empty"), { recursive: true });
      // nested/also-empty/ has nothing — both levels should be removed
      await mkdir(join(dest, "nested", "also-empty"), { recursive: true });

      await removeEmptyDirs(dest);

      // keep/ and its file remain
      expect(await dirExists(join(dest, "keep"))).toBe(true);
      const content = await readFile(join(dest, "keep", "file.md"), "utf-8");
      expect(content).toBe("content");

      // empty dirs are gone
      expect(await pathExists(join(dest, "empty"))).toBe(false);
      expect(await pathExists(join(dest, "nested", "also-empty"))).toBe(false);
      expect(await pathExists(join(dest, "nested"))).toBe(false);

      // Root survives
      expect(await dirExists(dest)).toBe(true);
    });

    it("should handle non-existent destination gracefully", async () => {
      const nonExistent = join(tmpRoot, "does-not-exist-at-all");

      // Should not throw
      await expect(removeEmptyDirs(nonExistent)).resolves.toBeUndefined();
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // fileToTitle (acronym awareness)
  // ────────────────────────────────────────────────────────────────────
  describe("fileToTitle", () => {
    it("should convert kebab-case filename to Title Case", () => {
      expect(fileToTitle("user-authentication.md")).toBe("User Authentication");
    });

    it("should uppercase known acronyms like LLM", () => {
      expect(fileToTitle("llm-grouping-agent.md")).toBe("LLM Grouping Agent");
    });

    it("should uppercase CLI", () => {
      expect(fileToTitle("cli-entry-point.md")).toBe("CLI Entry Point");
    });

    it("should uppercase SDK", () => {
      expect(fileToTitle("sdk-integration.md")).toBe("SDK Integration");
    });

    it("should uppercase SSE", () => {
      expect(fileToTitle("sse-relay-lifecycle.md")).toBe("SSE Relay Lifecycle");
    });

    it("should uppercase MCP", () => {
      expect(fileToTitle("mcp-server.md")).toBe("MCP Server");
    });

    it("should uppercase API", () => {
      expect(fileToTitle("api-endpoints.md")).toBe("API Endpoints");
    });

    it("should handle OpenCode special casing", () => {
      expect(fileToTitle("opencode-server.md")).toBe("OpenCode Server");
    });

    it("should handle TSG/TSGs special casing", () => {
      expect(fileToTitle("tsgs/tsg-database.md")).toBe("TSG Database");
    });

    it("should strip directory prefix", () => {
      expect(fileToTitle("features/user-authentication.md")).toBe("User Authentication");
    });

    it("should handle deeply nested paths", () => {
      expect(fileToTitle("a/b/c/my-file.md")).toBe("My File");
    });

    it("should handle single word filenames", () => {
      expect(fileToTitle("overview.md")).toBe("Overview");
    });

    it("should handle multiple acronyms in one filename", () => {
      expect(fileToTitle("llm-api-sdk.md")).toBe("LLM API SDK");
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // generateTocLinkList
  // ────────────────────────────────────────────────────────────────────
  describe("generateTocLinkList", () => {
    it("should produce Quick navigation section when architecture.md is present", () => {
      const linkList = generateTocLinkList("MyProject", [
        "architecture.md",
        "features/user.md",
      ]);

      expect(linkList).toContain("## Quick navigation");
      expect(linkList).toContain("[Architecture Overview](./architecture.md)");
    });

    it("should not produce Quick navigation when architecture.md is absent", () => {
      const linkList = generateTocLinkList("MyProject", ["features/user.md"]);

      expect(linkList).not.toContain("## Quick navigation");
    });

    it("should group files by subdirectory", () => {
      const linkList = generateTocLinkList("MyProject", [
        "auth/login.md",
        "auth/logout.md",
        "infra/services.md",
      ]);

      expect(linkList).toContain("## Auth");
      expect(linkList).toContain("## Infra");
      expect(linkList).toContain("[Login](./auth/login.md)");
      expect(linkList).toContain("[Services](./infra/services.md)");
    });

    it("should place TSG files in Troubleshooting Guides section", () => {
      const linkList = generateTocLinkList("MyProject", [
        "tsgs/db-issues.md",
      ]);

      expect(linkList).toContain("## Troubleshooting Guides");
      expect(linkList).toContain("[Db Issues](./tsgs/db-issues.md)");
    });

    it("should place top-level files in Overview section", () => {
      const linkList = generateTocLinkList("MyProject", [
        "getting-started.md",
      ]);

      expect(linkList).toContain("## Overview");
      expect(linkList).toContain("[Getting Started](./getting-started.md)");
    });

    it("should exclude index.md and architecture.md from link sections", () => {
      const linkList = generateTocLinkList("MyProject", [
        "index.md",
        "architecture.md",
      ]);

      // Should not appear as links in any section
      expect(linkList).not.toContain("## Overview");
      // architecture.md should only appear in Quick navigation, not as a regular link
      expect(linkList).toContain("## Quick navigation");
    });

    it("should return an empty string for an empty file list (no sections)", () => {
      const linkList = generateTocLinkList("MyProject", []);

      // No sections generated
      expect(linkList.trim()).toBe("");
    });

    it("should sort files within each section", () => {
      const linkList = generateTocLinkList("MyProject", [
        "auth/zebra.md",
        "auth/alpha.md",
      ]);

      const lines = linkList.split("\n");
      const authLinks = lines.filter((l) => l.includes("](./auth/"));
      expect(authLinks[0]).toContain("alpha");
      expect(authLinks[1]).toContain("zebra");
    });

    it("should not include the H1 title or intro paragraph", () => {
      const linkList = generateTocLinkList("MyProject", [
        "features/user.md",
      ]);

      expect(linkList).not.toContain("# MyProject Documentation");
      expect(linkList).not.toContain("pages");
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // replaceTocPlaceholder
  // ────────────────────────────────────────────────────────────────────
  describe("replaceTocPlaceholder", () => {
    it("should replace <!-- TOC --> with the link list", () => {
      const agentContent = "# My Project\n\nIntro.\n\n<!-- TOC -->\n\nClosing.";
      const tocLinkList = "## Features\n\n- [Auth](./auth.md)";

      const result = replaceTocPlaceholder(agentContent, tocLinkList);

      expect(result).toContain("# My Project");
      expect(result).toContain("## Features");
      expect(result).toContain("[Auth](./auth.md)");
      expect(result).toContain("Closing.");
      expect(result).not.toContain("<!-- TOC -->");
    });

    it("should append link list when placeholder is missing", () => {
      const agentContent = "# My Project\n\nIntro paragraph.";
      const tocLinkList = "## Features\n\n- [Auth](./auth.md)";

      const result = replaceTocPlaceholder(agentContent, tocLinkList);

      expect(result).toContain("# My Project");
      expect(result).toContain("Intro paragraph.");
      expect(result).toContain("## Features");
      expect(result).toContain("[Auth](./auth.md)");
    });

    it("should replace only the first occurrence of <!-- TOC -->", () => {
      const agentContent = "<!-- TOC -->\n\n<!-- TOC -->";
      const tocLinkList = "REPLACED";

      const result = replaceTocPlaceholder(agentContent, tocLinkList);

      expect(result).toBe("REPLACED\n\n<!-- TOC -->");
    });

    it("should handle empty agent content with fallback append", () => {
      const agentContent = "";
      const tocLinkList = "## Links";

      const result = replaceTocPlaceholder(agentContent, tocLinkList);

      expect(result).toContain("## Links");
    });

    it("should handle empty toc link list", () => {
      const agentContent = "# Project\n\n<!-- TOC -->\n\nEnd.";
      const tocLinkList = "";

      const result = replaceTocPlaceholder(agentContent, tocLinkList);

      expect(result).toBe("# Project\n\n\n\nEnd.");
      expect(result).not.toContain("<!-- TOC -->");
    });
  });
});
