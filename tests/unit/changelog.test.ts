/**
 * Unit tests for src/changelog.ts
 *
 * Tests readLastSHA, writeChangelogEntry, detectChangedDocs, and
 * computeChangedFiles.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { execSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  readLastSHA,
  writeChangelogEntry,
  computeChangedFiles,
} from "../../src/changelog.js";

// ── readLastSHA ───────────────────────────────────────────────────────

describe("readLastSHA", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "hem-changelog-"));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("should return null when changelog.md does not exist", async () => {
    expect(await readLastSHA(tmpDir)).toBeNull();
  });

  it("should return null when changelog.md has no SHA marker", async () => {
    await writeFile(join(tmpDir, "changelog.md"), "# Changelog\n\nSome content.\n");
    expect(await readLastSHA(tmpDir)).toBeNull();
  });

  it("should extract SHA from a single-entry changelog", async () => {
    const content = [
      "# Changelog",
      "",
      "## 2026-02-21T15:30:00.000Z",
      "<!-- hem-sha: abc1234def5678 -->",
      "- Initial documentation generation",
      "",
    ].join("\n");
    await writeFile(join(tmpDir, "changelog.md"), content);

    expect(await readLastSHA(tmpDir)).toBe("abc1234def5678");
  });

  it("should extract the most recent (first) SHA from multi-entry changelog", async () => {
    const content = [
      "# Changelog",
      "",
      "## 2026-02-21T16:00:00.000Z",
      "<!-- hem-sha: aaa111bbb222 -->",
      "- Updated: features/auth.md",
      "",
      "## 2026-02-21T15:00:00.000Z",
      "<!-- hem-sha: ccc333ddd444 -->",
      "- Initial documentation generation",
      "",
    ].join("\n");
    await writeFile(join(tmpDir, "changelog.md"), content);

    expect(await readLastSHA(tmpDir)).toBe("aaa111bbb222");
  });

  it("should handle SHA with full 40-char hex", async () => {
    const sha = "a".repeat(40);
    const content = `# Changelog\n\n## 2026-01-01T00:00:00Z\n<!-- hem-sha: ${sha} -->\n- Test\n`;
    await writeFile(join(tmpDir, "changelog.md"), content);

    expect(await readLastSHA(tmpDir)).toBe(sha);
  });
});

// ── writeChangelogEntry ───────────────────────────────────────────────

describe("writeChangelogEntry", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "hem-changelog-"));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("should create changelog.md on first run with initial entry", async () => {
    await writeChangelogEntry(tmpDir, "abc1234", [], true);

    const content = await readFile(join(tmpDir, "changelog.md"), "utf-8");
    expect(content).toContain("# Changelog");
    expect(content).toContain("<!-- hem-sha: abc1234 -->");
    expect(content).toContain("- Initial documentation generation");
  });

  it("should include the ISO timestamp in the entry heading", async () => {
    await writeChangelogEntry(tmpDir, "sha123", [], true);

    const content = await readFile(join(tmpDir, "changelog.md"), "utf-8");
    // Should contain a heading with an ISO-like timestamp
    expect(content).toMatch(/## \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it("should list updated doc paths for subsequent runs", async () => {
    await writeChangelogEntry(
      tmpDir,
      "def5678",
      ["features/auth.md", "layers/database.md"],
      false,
    );

    const content = await readFile(join(tmpDir, "changelog.md"), "utf-8");
    expect(content).toContain("<!-- hem-sha: def5678 -->");
    expect(content).toContain("- features/auth.md");
    expect(content).toContain("- layers/database.md");
    expect(content).not.toContain("Initial documentation generation");
  });

  it("should sort doc paths alphabetically", async () => {
    await writeChangelogEntry(
      tmpDir,
      "sha1",
      ["z-file.md", "a-file.md", "m-file.md"],
      false,
    );

    const content = await readFile(join(tmpDir, "changelog.md"), "utf-8");
    const aIdx = content.indexOf("- a-file.md");
    const mIdx = content.indexOf("- m-file.md");
    const zIdx = content.indexOf("- z-file.md");
    expect(aIdx).toBeLessThan(mIdx);
    expect(mIdx).toBeLessThan(zIdx);
  });

  it("should record 'No documentation changes' when no docs changed", async () => {
    await writeChangelogEntry(tmpDir, "sha1", [], false);

    const content = await readFile(join(tmpDir, "changelog.md"), "utf-8");
    expect(content).toContain("- No documentation changes");
  });

  it("should prepend new entries (newest first) to existing changelog", async () => {
    // First entry
    await writeChangelogEntry(tmpDir, "first111", [], true);
    const after1 = await readFile(join(tmpDir, "changelog.md"), "utf-8");
    expect(after1).toContain("first111");

    // Second entry
    await writeChangelogEntry(tmpDir, "second22", ["features/auth.md"], false);
    const after2 = await readFile(join(tmpDir, "changelog.md"), "utf-8");

    // Both SHAs should be present
    expect(after2).toContain("first111");
    expect(after2).toContain("second22");

    // Second entry should come before first
    const secondIdx = after2.indexOf("second22");
    const firstIdx = after2.indexOf("first111");
    expect(secondIdx).toBeLessThan(firstIdx);
  });

  it("should preserve the # Changelog heading across multiple entries", async () => {
    await writeChangelogEntry(tmpDir, "sha1", [], true);
    await writeChangelogEntry(tmpDir, "sha2", ["a.md"], false);
    await writeChangelogEntry(tmpDir, "sha3", ["b.md"], false);

    const content = await readFile(join(tmpDir, "changelog.md"), "utf-8");
    // Should have exactly one # Changelog heading
    const headingCount = (content.match(/^# Changelog$/gm) ?? []).length;
    expect(headingCount).toBe(1);
  });

  it("should create destination directory if it does not exist", async () => {
    const nestedDir = join(tmpDir, "nested", "docs");
    await writeChangelogEntry(nestedDir, "sha1", [], true);

    const content = await readFile(join(nestedDir, "changelog.md"), "utf-8");
    expect(content).toContain("# Changelog");
  });

  it("should produce a roundtrippable SHA via readLastSHA", async () => {
    const sha = "abc123def456";
    await writeChangelogEntry(tmpDir, sha, ["test.md"], false);

    const extracted = await readLastSHA(tmpDir);
    expect(extracted).toBe(sha);
  });

  it("should produce roundtrippable SHAs across multiple entries", async () => {
    await writeChangelogEntry(tmpDir, "aaa111bbb222", [], true);
    await writeChangelogEntry(tmpDir, "ccc333ddd444", ["x.md"], false);

    // readLastSHA should return the newest
    const extracted = await readLastSHA(tmpDir);
    expect(extracted).toBe("ccc333ddd444");
  });
});

// ── computeChangedFiles ───────────────────────────────────────────────

describe("computeChangedFiles", () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "hem-git-"));
    // Initialize a git repo with an initial commit
    execSync("git init && git config user.email test@test.com && git config user.name Test", {
      cwd: repoDir,
    });
    await mkdir(join(repoDir, "src"), { recursive: true });
    await writeFile(join(repoDir, "src", "index.ts"), "// init");
    execSync("git add -A && git commit -m 'init'", { cwd: repoDir });
  });

  afterEach(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  it("should return paths relative to sourceRoot when sourceRoot is a subdirectory", async () => {
    const baseSHA = execSync("git rev-parse HEAD", {
      cwd: repoDir,
      encoding: "utf-8",
    }).trim();

    // Add files inside src/
    await writeFile(join(repoDir, "src", "auth.ts"), "// auth");
    await writeFile(join(repoDir, "src", "utils.ts"), "// utils");
    execSync("git add -A && git commit -m 'add files'", { cwd: repoDir });

    const changed = computeChangedFiles(join(repoDir, "src"), baseSHA);

    // Paths should be relative to src/, NOT repo-root-relative
    expect(changed.sort()).toEqual(["auth.ts", "utils.ts"]);
  });

  it("should return paths relative to sourceRoot for nested subdirectories", async () => {
    const baseSHA = execSync("git rev-parse HEAD", {
      cwd: repoDir,
      encoding: "utf-8",
    }).trim();

    await mkdir(join(repoDir, "src", "features"), { recursive: true });
    await writeFile(join(repoDir, "src", "features", "login.ts"), "// login");
    execSync("git add -A && git commit -m 'add nested'", { cwd: repoDir });

    const changed = computeChangedFiles(join(repoDir, "src"), baseSHA);

    expect(changed).toEqual(["features/login.ts"]);
  });

  it("should work when sourceRoot is the repo root", async () => {
    const baseSHA = execSync("git rev-parse HEAD", {
      cwd: repoDir,
      encoding: "utf-8",
    }).trim();

    await writeFile(join(repoDir, "README.md"), "# readme");
    execSync("git add -A && git commit -m 'add readme'", { cwd: repoDir });

    const changed = computeChangedFiles(repoDir, baseSHA);

    expect(changed).toEqual(["README.md"]);
  });

  it("should return empty array when no files changed", async () => {
    const currentSHA = execSync("git rev-parse HEAD", {
      cwd: repoDir,
      encoding: "utf-8",
    }).trim();

    const changed = computeChangedFiles(join(repoDir, "src"), currentSHA);
    expect(changed).toEqual([]);
  });
});
