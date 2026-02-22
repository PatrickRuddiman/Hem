/**
 * Unit tests for src/diff-scope.ts
 */

import { describe, it, expect } from "vitest";
import type { FileInfo } from "../../src/types.js";
import { scopeToChangedFiles } from "../../src/diff-scope.js";

function makeFile(path: string): FileInfo {
  return {
    path,
    absolutePath: `/project/src/${path}`,
    extension: path.slice(path.lastIndexOf(".")),
    size: 100,
    isBinary: false,
  };
}

describe("scopeToChangedFiles", () => {
  it("should return only files whose paths are in the changed set", () => {
    const allFiles = [
      makeFile("index.ts"),
      makeFile("auth.ts"),
      makeFile("utils.ts"),
      makeFile("db.ts"),
    ];
    const changed = ["auth.ts", "db.ts"];

    const result = scopeToChangedFiles(allFiles, changed);

    expect(result).toHaveLength(2);
    expect(result.map((f) => f.path)).toEqual(["auth.ts", "db.ts"]);
  });

  it("should return empty array when no files match", () => {
    const allFiles = [makeFile("index.ts"), makeFile("utils.ts")];
    const changed = ["other.ts"];

    expect(scopeToChangedFiles(allFiles, changed)).toHaveLength(0);
  });

  it("should return all files when all are changed", () => {
    const allFiles = [makeFile("a.ts"), makeFile("b.ts")];
    const changed = ["a.ts", "b.ts"];

    expect(scopeToChangedFiles(allFiles, changed)).toHaveLength(2);
  });

  it("should handle empty allFiles", () => {
    expect(scopeToChangedFiles([], ["a.ts"])).toHaveLength(0);
  });

  it("should handle empty changedPaths", () => {
    expect(scopeToChangedFiles([makeFile("a.ts")], [])).toHaveLength(0);
  });

  it("should match paths with subdirectories", () => {
    const allFiles = [
      makeFile("features/auth.ts"),
      makeFile("features/user.ts"),
      makeFile("lib/utils.ts"),
    ];
    const changed = ["features/auth.ts", "lib/utils.ts"];

    const result = scopeToChangedFiles(allFiles, changed);
    expect(result.map((f) => f.path)).toEqual([
      "features/auth.ts",
      "lib/utils.ts",
    ]);
  });

  it("should normalize backslashes in changed paths (Windows)", () => {
    const allFiles = [makeFile("features/auth.ts")];
    const changed = ["features\\auth.ts"];

    expect(scopeToChangedFiles(allFiles, changed)).toHaveLength(1);
  });

  it("should preserve full FileInfo objects", () => {
    const file = makeFile("auth.ts");
    const result = scopeToChangedFiles([file], ["auth.ts"]);

    expect(result[0]).toBe(file); // Same reference
  });

  it("should not include files that are close but not exact matches", () => {
    const allFiles = [
      makeFile("auth.ts"),
      makeFile("auth-utils.ts"),
      makeFile("auth/index.ts"),
    ];
    const changed = ["auth.ts"];

    const result = scopeToChangedFiles(allFiles, changed);
    expect(result).toHaveLength(1);
    expect(result[0]!.path).toBe("auth.ts");
  });
});
