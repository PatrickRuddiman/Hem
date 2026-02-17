import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdir, rm, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import {
  ensureDestinationDir,
  resolveOutputPath,
  validateDestinationPath,
} from "../../src/output.js";

/*
 * Tests for src/output.ts (T028)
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
});
