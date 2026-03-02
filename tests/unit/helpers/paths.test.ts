import { describe, it, expect, vi } from "vitest";
import { join, resolve } from "node:path";
import { isPathWithin, resolveOutputPath, validateDestinationPath } from "../../../src/helpers/paths.js";

describe("helpers/paths", () => {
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
