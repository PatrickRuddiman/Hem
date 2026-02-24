/**
 * Integration tests for changelog + diff-scoped generation in handleGenerate().
 *
 * Tests the pipeline integration points:
 * - First run: no changelog → full pipeline → writes initial changelog entry
 * - Subsequent run: changelog exists → diff-scoped generation
 * - No changes: early exit with code 0
 * - --full flag: bypasses diff-scoping with warning
 * - Git failure: fallback to full generation
 */

import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";
import { handleGenerate, type Dependencies } from "../../../src/index.js";
import { createMockDeps } from "./_helpers.js";

// Suppress process.stderr.write output during tests
let stderrSpy: Mock;
let stderrOutput: string;

beforeEach(() => {
  stderrOutput = "";
  stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: any) => {
    stderrOutput += String(chunk);
    return true;
  });
  process.exitCode = undefined;
});

const defaultOpts = {
  source: "./src",
  destination: "./docs",
  files: "**/*",
  concurrency: 5,
};

describe("changelog + diff-scope pipeline", () => {
  // ── First run (no existing changelog) ─────────────────────────────

  describe("first run (no changelog)", () => {
    it("should run full pipeline and write initial changelog entry", async () => {
      const deps = createMockDeps();

      await handleGenerate(defaultOpts, deps);

      // readLastSHA should be called to check for existing changelog
      expect(deps.readLastSHA).toHaveBeenCalledTimes(1);

      // writeChangelogEntry should be called with isInitial=true
      expect(deps.writeChangelogEntry).toHaveBeenCalledTimes(1);
      const [destPath, sha, docPaths, isInitial] =
        (deps.writeChangelogEntry as Mock).mock.calls[0]!;
      expect(isInitial).toBe(true);
      expect(sha).toBe("abc1234def5678"); // from mock getCurrentSHA
    });

    it("should not call computeChangedFiles or scopeToChangedFiles", async () => {
      const deps = createMockDeps();

      await handleGenerate(defaultOpts, deps);

      expect(deps.computeChangedFiles).not.toHaveBeenCalled();
      expect(deps.scopeToChangedFiles).not.toHaveBeenCalled();
    });

    it("should pass all discovered files to grouping (no scoping)", async () => {
      const deps = createMockDeps();

      await handleGenerate(defaultOpts, deps);

      // groupFiles should receive the full set of text files
      expect(deps.groupFiles).toHaveBeenCalledTimes(1);
    });
  });

  // ── Subsequent run (changelog exists, files changed) ──────────────

  describe("subsequent run (files changed)", () => {
    it("should compute diff and scope files", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
        computeChangedFiles: vi.fn().mockReturnValue(["index.ts"]),
        scopeToChangedFiles: vi.fn().mockImplementation(
          (allFiles: any[]) => allFiles.filter((f: any) => f.path === "index.ts"),
        ),
      });

      await handleGenerate(defaultOpts, deps);

      expect(deps.computeChangedFiles).toHaveBeenCalledWith(
        expect.any(String), // absoluteSource
        "prev_sha_123",
      );
      expect(deps.scopeToChangedFiles).toHaveBeenCalledTimes(1);
    });

    it("should write changelog entry with isInitial=false", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
        computeChangedFiles: vi.fn().mockReturnValue(["index.ts"]),
        scopeToChangedFiles: vi.fn().mockImplementation(
          (allFiles: any[]) => allFiles.filter((f: any) => f.path === "index.ts"),
        ),
      });

      await handleGenerate(defaultOpts, deps);

      expect(deps.writeChangelogEntry).toHaveBeenCalledTimes(1);
      const [, , , isInitial] = (deps.writeChangelogEntry as Mock).mock.calls[0]!;
      expect(isInitial).toBe(false);
    });

    it("should pass changed doc paths from detectChangedDocs", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
        computeChangedFiles: vi.fn().mockReturnValue(["index.ts"]),
        detectChangedDocs: vi.fn().mockReturnValue(["features/auth.md", "layers/db.md"]),
      });

      await handleGenerate(defaultOpts, deps);

      const [, , docPaths] = (deps.writeChangelogEntry as Mock).mock.calls[0]!;
      expect(docPaths).toEqual(["features/auth.md", "layers/db.md"]);
    });
  });

  // ── No changes since last run ─────────────────────────────────────

  describe("no changes since last run", () => {
    it("should exit cleanly with code 0 when no files changed", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
        computeChangedFiles: vi.fn().mockReturnValue([]),
      });

      const result = await handleGenerate(defaultOpts, deps);

      expect(process.exitCode).toBe(0);
      expect(result).not.toBeNull(); // returns cliOptions
      expect(stderrOutput).toContain("No source changes since last run");
    });

    it("should not start the orchestrator when no files changed", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
        computeChangedFiles: vi.fn().mockReturnValue([]),
      });

      await handleGenerate(defaultOpts, deps);

      expect(deps.createOrchestrator).not.toHaveBeenCalled();
    });

    it("should not write a changelog entry when no files changed", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
        computeChangedFiles: vi.fn().mockReturnValue([]),
      });

      await handleGenerate(defaultOpts, deps);

      expect(deps.writeChangelogEntry).not.toHaveBeenCalled();
    });
  });

  // ── Changed files outside discovery filter ────────────────────────

  describe("changed files outside discovery filter", () => {
    it("should exit cleanly when scoped files is empty", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
        computeChangedFiles: vi.fn().mockReturnValue(["binary.png"]),
        scopeToChangedFiles: vi.fn().mockReturnValue([]),
      });

      const result = await handleGenerate(defaultOpts, deps);

      expect(process.exitCode).toBe(0);
      expect(stderrOutput).toContain(
        "Changed files do not match the discovery filter",
      );
      expect(deps.createOrchestrator).not.toHaveBeenCalled();
    });
  });

  // ── --full flag ───────────────────────────────────────────────────

  describe("--full flag", () => {
    it("should bypass diff-scoping even when changelog exists", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
      });

      await handleGenerate({ ...defaultOpts, full: true }, deps);

      expect(deps.computeChangedFiles).not.toHaveBeenCalled();
      expect(deps.scopeToChangedFiles).not.toHaveBeenCalled();
    });

    it("should warn when docs already exist", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
        scanDocFiles: vi.fn().mockResolvedValue(["features/auth.md"]),
      });

      await handleGenerate({ ...defaultOpts, full: true }, deps);

      expect(stderrOutput).toContain(
        "Warning: --full forces complete re-generation",
      );
    });

    it("should not warn when no docs exist yet", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue(null),
        scanDocFiles: vi.fn().mockResolvedValue([]),
      });

      await handleGenerate({ ...defaultOpts, full: true }, deps);

      expect(stderrOutput).not.toContain("unpredictable");
    });

    it("should still write changelog entry", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
      });

      await handleGenerate({ ...defaultOpts, full: true }, deps);

      expect(deps.writeChangelogEntry).toHaveBeenCalledTimes(1);
    });
  });

  // ── Git failure fallback ──────────────────────────────────────────

  describe("git failure fallback", () => {
    it("should fall back to full generation when git diff fails", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
        computeChangedFiles: vi.fn().mockImplementation(() => {
          throw new Error("fatal: bad object prev_sha_123");
        }),
      });

      await handleGenerate(defaultOpts, deps);

      // Should warn about the failure
      expect(stderrOutput).toContain("Could not compute diff");

      // Should still run the full pipeline (groupFiles called = pipeline ran)
      expect(deps.groupFiles).toHaveBeenCalledTimes(1);
      expect(deps.scopeToChangedFiles).not.toHaveBeenCalled();
    });

    it("should still write changelog entry after git diff fallback", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockResolvedValue("prev_sha_123"),
        computeChangedFiles: vi.fn().mockImplementation(() => {
          throw new Error("git error");
        }),
      });

      await handleGenerate(defaultOpts, deps);

      expect(deps.writeChangelogEntry).toHaveBeenCalledTimes(1);
    });
  });

  // ── Changelog write failure (best-effort) ─────────────────────────

  describe("changelog write failure", () => {
    it("should not fail the pipeline when changelog write fails", async () => {
      const deps = createMockDeps({
        writeChangelogEntry: vi.fn().mockRejectedValue(
          new Error("EACCES: permission denied"),
        ),
      });

      const result = await handleGenerate(defaultOpts, deps);

      // Pipeline should complete successfully
      expect(result).not.toBeNull();
      expect(process.exitCode).not.toBe(2);
    });

    it("should not fail the pipeline when getCurrentSHA fails", async () => {
      const deps = createMockDeps({
        getCurrentSHA: vi.fn().mockImplementation(() => {
          throw new Error("not a git repo");
        }),
      });

      const result = await handleGenerate(defaultOpts, deps);

      // Pipeline should complete successfully
      expect(result).not.toBeNull();
      expect(deps.writeChangelogEntry).not.toHaveBeenCalled();
    });
  });

  // ── readLastSHA failure ───────────────────────────────────────────

  describe("readLastSHA failure", () => {
    it("should treat as first run when readLastSHA throws", async () => {
      const deps = createMockDeps({
        readLastSHA: vi.fn().mockRejectedValue(new Error("read error")),
      });

      await handleGenerate(defaultOpts, deps);

      // Should not attempt diff-scoping
      expect(deps.computeChangedFiles).not.toHaveBeenCalled();

      // Should write initial changelog entry
      expect(deps.writeChangelogEntry).toHaveBeenCalledTimes(1);
      const [, , , isInitial] = (deps.writeChangelogEntry as Mock).mock.calls[0]!;
      expect(isInitial).toBe(true);
    });
  });

  // ── changelog.md excluded from page count ─────────────────────────

  describe("changelog.md exclusion", () => {
    it("should not count changelog.md as a documentation page", async () => {
      const mockDashboard = {
        updateState: vi.fn(),
        waitUntilExit: vi.fn().mockResolvedValue(undefined),
      };
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
        scanDocFiles: vi.fn().mockResolvedValue([
          "features/auth.md",
          "index.md",
          "architecture.md",
          "changelog.md",
        ]),
      });

      await handleGenerate(defaultOpts, deps);

      // Find the "complete" phase update
      const completeCalls = mockDashboard.updateState.mock.calls.filter(
        (call: any[]) => call[0]?.phase === "complete",
      );
      expect(completeCalls.length).toBeGreaterThan(0);

      // totalPages should exclude index.md and changelog.md
      const completeState = completeCalls[0]![0];
      expect(completeState.totalPages).toBe(2); // features/auth.md + architecture.md
    });
  });
});
