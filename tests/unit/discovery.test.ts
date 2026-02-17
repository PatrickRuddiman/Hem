import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { discoverFiles, isPathWithin } from "../../src/discovery.js";

/*
 * Tests for src/discovery.ts
 *
 * Verifies that:
 *   - discoverFiles() discovers files matching a glob pattern
 *   - FileInfo objects have correct fields (path, absolutePath, extension, size, isBinary)
 *   - Binary files are detected by extension
 *   - Binary files are detected by content (null bytes) for unknown extensions
 *   - Files in the destination directory are excluded (FR-015)
 *   - Results are sorted by relative path
 *   - Dot files are included
 *   - Empty directories yield an empty array
 */

// ── Test fixture paths ───────────────────────────────────────────────────

const FIXTURES_ROOT = resolve("tests/fixtures/discovery");
const SOURCE_DIR = join(FIXTURES_ROOT, "src");
const DEST_DIR = join(FIXTURES_ROOT, "docs");
const DEST_INSIDE_SRC = join(SOURCE_DIR, "docs"); // destination overlapping with source

// ── Helpers ──────────────────────────────────────────────────────────────

async function createFixture(relativePath: string, content: string | Buffer) {
  const absolutePath = join(SOURCE_DIR, relativePath);
  const dir = absolutePath.substring(0, absolutePath.lastIndexOf("/"));
  await mkdir(dir, { recursive: true });
  await writeFile(absolutePath, content);
}

// ── Setup / Teardown ─────────────────────────────────────────────────────

beforeAll(async () => {
  // Clean any previous fixture
  await rm(FIXTURES_ROOT, { recursive: true, force: true });

  // Create source directory structure
  await mkdir(SOURCE_DIR, { recursive: true });
  await mkdir(DEST_DIR, { recursive: true });
  await mkdir(DEST_INSIDE_SRC, { recursive: true });

  // Text files
  await createFixture("index.ts", 'export const main = () => "hello";');
  await createFixture("utils/helpers.ts", "export function add(a: number, b: number) { return a + b; }");
  await createFixture("user/controller.ts", "export class UserController {}");
  await createFixture("user/service.ts", "export class UserService {}");
  await createFixture(".eslintrc.json", '{ "extends": "standard" }');

  // Known binary extensions
  await createFixture("assets/logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await createFixture("assets/icon.ico", Buffer.from([0x00, 0x00, 0x01, 0x00]));
  await createFixture("fonts/main.woff2", Buffer.from([0x77, 0x4f, 0x46, 0x32]));

  // File with no extension containing null bytes (binary by content)
  const binaryContent = Buffer.alloc(64);
  binaryContent[10] = 0x00; // null byte
  binaryContent.write("MZ", 0); // PE header start
  await createFixture("bin/executable", binaryContent);

  // File with no extension but text content (not binary)
  await createFixture("Makefile", "all:\n\techo hello\n");

  // File with unrecognised extension but text content
  await createFixture("config.xyz", "key=value\n");

  // File inside destination (should be excluded when dest overlaps src)
  await writeFile(
    join(DEST_INSIDE_SRC, "generated.md"),
    "# Generated\nThis should be excluded.",
  );
});

afterAll(async () => {
  await rm(FIXTURES_ROOT, { recursive: true, force: true });
});

// ── Tests ────────────────────────────────────────────────────────────────

describe("discovery", () => {
  describe("discoverFiles", () => {
    it("should return an array of FileInfo objects", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      expect(Array.isArray(files)).toBe(true);
      expect(files.length).toBeGreaterThan(0);
    });

    it("should discover all non-excluded files", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const paths = files.map((f) => f.path);

      // Text files
      expect(paths).toContain("index.ts");
      expect(paths).toContain("utils/helpers.ts");
      expect(paths).toContain("user/controller.ts");
      expect(paths).toContain("user/service.ts");

      // Binary files (still included with isBinary: true)
      expect(paths).toContain("assets/logo.png");
      expect(paths).toContain("assets/icon.ico");
      expect(paths).toContain("fonts/main.woff2");
    });

    it("should include dot files", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const paths = files.map((f) => f.path);
      expect(paths).toContain(".eslintrc.json");
    });

    it("should set correct relative paths", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const indexFile = files.find((f) => f.path === "index.ts");
      expect(indexFile).toBeDefined();
      expect(indexFile!.path).toBe("index.ts");
    });

    it("should set correct absolute paths", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const indexFile = files.find((f) => f.path === "index.ts");
      expect(indexFile).toBeDefined();
      expect(indexFile!.absolutePath).toBe(join(resolve(SOURCE_DIR), "index.ts"));
    });

    it("should set correct file extensions", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);

      const tsFile = files.find((f) => f.path === "index.ts");
      expect(tsFile!.extension).toBe(".ts");

      const pngFile = files.find((f) => f.path === "assets/logo.png");
      expect(pngFile!.extension).toBe(".png");

      const jsonFile = files.find((f) => f.path === ".eslintrc.json");
      expect(jsonFile!.extension).toBe(".json");
    });

    it("should report file sizes greater than zero", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      for (const file of files) {
        expect(file.size).toBeGreaterThan(0);
      }
    });

    it("should sort results by relative path", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const paths = files.map((f) => f.path);
      const sorted = [...paths].sort((a, b) => a.localeCompare(b));
      expect(paths).toEqual(sorted);
    });

    // ── Binary detection by extension ──────────────────────────────

    it("should mark .png files as binary", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const pngFile = files.find((f) => f.path === "assets/logo.png");
      expect(pngFile).toBeDefined();
      expect(pngFile!.isBinary).toBe(true);
    });

    it("should mark .ico files as binary", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const icoFile = files.find((f) => f.path === "assets/icon.ico");
      expect(icoFile).toBeDefined();
      expect(icoFile!.isBinary).toBe(true);
    });

    it("should mark .woff2 files as binary", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const woff2File = files.find((f) => f.path === "fonts/main.woff2");
      expect(woff2File).toBeDefined();
      expect(woff2File!.isBinary).toBe(true);
    });

    it("should mark .ts files as not binary", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const tsFile = files.find((f) => f.path === "index.ts");
      expect(tsFile).toBeDefined();
      expect(tsFile!.isBinary).toBe(false);
    });

    it("should mark .json files as not binary", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const jsonFile = files.find((f) => f.path === ".eslintrc.json");
      expect(jsonFile).toBeDefined();
      expect(jsonFile!.isBinary).toBe(false);
    });

    // ── Binary detection by content (null bytes) ───────────────────

    it("should detect binary files without extension by content (null bytes)", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const execFile = files.find((f) => f.path === "bin/executable");
      expect(execFile).toBeDefined();
      expect(execFile!.isBinary).toBe(true);
    });

    it("should detect text files without extension as non-binary", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const makefile = files.find((f) => f.path === "Makefile");
      expect(makefile).toBeDefined();
      expect(makefile!.isBinary).toBe(false);
    });

    it("should detect text files with unrecognised extension as non-binary", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const configFile = files.find((f) => f.path === "config.xyz");
      expect(configFile).toBeDefined();
      // config.xyz has a recognised extension pattern (.xyz starts with dot)
      // so content check is not triggered — non-binary by default
      expect(configFile!.isBinary).toBe(false);
    });

    it("should set extension to empty string for files without extension", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      const makefile = files.find((f) => f.path === "Makefile");
      expect(makefile).toBeDefined();
      expect(makefile!.extension).toBe("");
    });

    // ── Destination exclusion (FR-015) ─────────────────────────────

    it("should exclude files within the destination directory when it overlaps with source", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_INSIDE_SRC);
      const paths = files.map((f) => f.path);
      expect(paths).not.toContain("docs/generated.md");
    });

    it("should still include non-destination files when destination overlaps", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_INSIDE_SRC);
      const paths = files.map((f) => f.path);
      expect(paths).toContain("index.ts");
      expect(paths).toContain("user/controller.ts");
    });

    it("should include all files when destination is completely outside source", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      // docs/generated.md is inside DEST_INSIDE_SRC (a subdirectory of SOURCE_DIR)
      // but DEST_DIR is outside SOURCE_DIR, so docs/ inside source is NOT excluded
      const paths = files.map((f) => f.path);
      expect(paths).toContain("docs/generated.md");
    });

    // ── Glob pattern filtering ─────────────────────────────────────

    it("should filter files by glob pattern", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*.ts", DEST_DIR);
      const paths = files.map((f) => f.path);
      expect(paths).toContain("index.ts");
      expect(paths).toContain("utils/helpers.ts");
      expect(paths).toContain("user/controller.ts");
      // Should NOT include non-ts files
      expect(paths).not.toContain(".eslintrc.json");
      expect(paths).not.toContain("assets/logo.png");
    });

    it("should support specific directory glob patterns", async () => {
      const files = await discoverFiles(SOURCE_DIR, "user/**/*", DEST_DIR);
      const paths = files.map((f) => f.path);
      expect(paths).toContain("user/controller.ts");
      expect(paths).toContain("user/service.ts");
      expect(paths).not.toContain("index.ts");
    });

    // ── Edge cases ─────────────────────────────────────────────────

    it("should return an empty array for a directory with no matching files", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*.nonexistent", DEST_DIR);
      expect(files).toEqual([]);
    });

    it("should handle relative source paths by resolving them", async () => {
      // Use a relative path to the fixtures
      const relativeSrc = join("tests/fixtures/discovery/src");
      const files = await discoverFiles(relativeSrc, "index.ts", DEST_DIR);
      expect(files.length).toBe(1);
      expect(files[0].path).toBe("index.ts");
      // absolutePath should be a resolved absolute path
      expect(files[0].absolutePath).toBe(resolve(relativeSrc, "index.ts"));
    });

    it("should handle relative destination paths by resolving them", async () => {
      const relativeDest = join("tests/fixtures/discovery/docs");
      const files = await discoverFiles(SOURCE_DIR, "index.ts", relativeDest);
      expect(files.length).toBe(1);
      expect(files[0].path).toBe("index.ts");
    });

    // ── FileInfo structure validation ──────────────────────────────

    it("should produce FileInfo objects with all required fields", async () => {
      const files = await discoverFiles(SOURCE_DIR, "**/*", DEST_DIR);
      for (const file of files) {
        expect(file).toHaveProperty("path");
        expect(file).toHaveProperty("absolutePath");
        expect(file).toHaveProperty("extension");
        expect(file).toHaveProperty("size");
        expect(file).toHaveProperty("isBinary");
        expect(typeof file.path).toBe("string");
        expect(typeof file.absolutePath).toBe("string");
        expect(typeof file.extension).toBe("string");
        expect(typeof file.size).toBe("number");
        expect(typeof file.isBinary).toBe("boolean");
      }
    });

    // ── All binary extensions are detected ─────────────────────────

    it("should classify all specified binary extensions correctly", async () => {
      // Create temp files for each binary extension and verify detection
      const binaryExtensions = [
        ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".svg",
        ".woff", ".woff2", ".ttf", ".eot",
        ".mp3", ".mp4", ".avi", ".mov",
        ".zip", ".tar", ".gz",
        ".pdf", ".exe", ".dll", ".so", ".dylib",
        ".o", ".class", ".pyc", ".wasm",
      ];

      const tempDir = join(FIXTURES_ROOT, "binary-check");
      await mkdir(tempDir, { recursive: true });

      for (const ext of binaryExtensions) {
        await writeFile(join(tempDir, `testfile${ext}`), Buffer.from([0x01, 0x02, 0x03]));
      }

      const files = await discoverFiles(tempDir, "**/*", DEST_DIR);
      for (const file of files) {
        expect(file.isBinary).toBe(true);
      }

      await rm(tempDir, { recursive: true, force: true });
    });

    // ── Destination exclusion edge cases (T029) ───────────────────

    it("should exclude files when destination equals source", async () => {
      // When destination IS the source, every file is inside destination
      const files = await discoverFiles(SOURCE_DIR, "**/*", SOURCE_DIR);
      expect(files).toEqual([]);
    });

    it("should not exclude sibling directories with similar prefixes", async () => {
      // Ensure /foo/bar does not accidentally exclude /foo/barbaz
      const siblingDir = join(FIXTURES_ROOT, "srcExtra");
      const innerDir = join(FIXTURES_ROOT, "src");
      await mkdir(siblingDir, { recursive: true });
      await writeFile(join(siblingDir, "extra.ts"), "export const x = 1;");

      // Scan siblingDir with destination = innerDir (which is a prefix
      // of siblingDir's name but not its parent)
      const files = await discoverFiles(siblingDir, "**/*", innerDir);
      const paths = files.map((f) => f.path);
      expect(paths).toContain("extra.ts");

      await rm(siblingDir, { recursive: true, force: true });
    });

    it("should exclude deeply nested destination inside source", async () => {
      const deepDest = join(SOURCE_DIR, "nested/deep/docs");
      await mkdir(deepDest, { recursive: true });
      await writeFile(join(deepDest, "page.md"), "# Page");

      const files = await discoverFiles(SOURCE_DIR, "**/*", deepDest);
      const paths = files.map((f) => f.path);
      expect(paths).not.toContain("nested/deep/docs/page.md");
      // Other files should still be present
      expect(paths).toContain("index.ts");

      await rm(join(SOURCE_DIR, "nested"), { recursive: true, force: true });
    });
  });

  // ── isPathWithin ─────────────────────────────────────────────────

  describe("isPathWithin", () => {
    it("should return true when child is inside parent", () => {
      expect(isPathWithin("/foo/bar/baz", "/foo/bar")).toBe(true);
    });

    it("should return true when child equals parent", () => {
      expect(isPathWithin("/foo/bar", "/foo/bar")).toBe(true);
    });

    it("should return false when child is outside parent", () => {
      expect(isPathWithin("/other/path", "/foo/bar")).toBe(false);
    });

    it("should return false for sibling with similar prefix", () => {
      // /foo/barbaz should NOT be considered within /foo/bar
      expect(isPathWithin("/foo/barbaz", "/foo/bar")).toBe(false);
    });

    it("should return true for deeply nested child", () => {
      expect(isPathWithin("/a/b/c/d/e", "/a/b")).toBe(true);
    });

    it("should handle relative paths by resolving them", () => {
      // Both paths will be resolved relative to cwd
      const cwd = process.cwd();
      expect(isPathWithin("src/foo", "src")).toBe(true);
      expect(isPathWithin("src/foo", resolve(cwd, "src"))).toBe(true);
    });

    it("should return false when parent is inside child", () => {
      expect(isPathWithin("/foo", "/foo/bar")).toBe(false);
    });

    it("should handle trailing slashes on parent", () => {
      expect(isPathWithin("/foo/bar/baz", "/foo/bar/")).toBe(true);
    });

    it("should return false for completely unrelated paths", () => {
      expect(isPathWithin("/usr/local/bin", "/home/user")).toBe(false);
    });

    it("should return true when child is direct child of parent", () => {
      expect(isPathWithin("/foo/bar/file.txt", "/foo/bar")).toBe(true);
    });
  });
});
