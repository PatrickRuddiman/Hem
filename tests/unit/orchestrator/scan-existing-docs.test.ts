import { describe, it, expect, vi, beforeEach } from "vitest";
import { scanExistingDocs } from "../../../src/orchestrator.js";

// ── Mocks ──────────────────────────────────────────────────────────────

// Mock fast-glob — default export returns an array of relative paths.
vi.mock("fast-glob", () => ({
  default: vi.fn().mockResolvedValue([]),
}));

// Mock fs/promises — readFile returns file content.
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("# Existing Doc\n\nSome content."),
}));

describe("orchestrator", () => {
  describe("scanExistingDocs", () => {
    let mockFg: ReturnType<typeof vi.fn>;
    let mockReadFile: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
      vi.clearAllMocks();
      const fg = await import("fast-glob");
      mockFg = fg.default as unknown as ReturnType<typeof vi.fn>;
      const fs = await import("node:fs/promises");
      mockReadFile = fs.readFile as unknown as ReturnType<typeof vi.fn>;
    });

    // ── Empty / missing destination ────────────────────────────────────

    it("returns empty array when destination has no .md files", async () => {
      mockFg.mockResolvedValue([]);

      const result = await scanExistingDocs("/project/docs");

      expect(result).toEqual([]);
    });

    it("returns empty array when fast-glob throws (directory does not exist)", async () => {
      mockFg.mockRejectedValue(new Error("ENOENT: no such file or directory"));

      const result = await scanExistingDocs("/nonexistent/path");

      expect(result).toEqual([]);
    });

    it("calls fast-glob with correct pattern and options", async () => {
      mockFg.mockResolvedValue([]);

      await scanExistingDocs("/project/docs");

      expect(mockFg).toHaveBeenCalledWith("**/*.md", {
        cwd: expect.stringContaining("docs"),
        absolute: false,
        onlyFiles: true,
        dot: false,
      });
    });

    // ── Successful scanning ────────────────────────────────────────────

    it("reads and returns content of discovered .md files", async () => {
      mockFg.mockResolvedValue(["features/user.md", "overview.md"]);
      mockReadFile
        .mockResolvedValueOnce("# User Feature\n\nUser docs.")
        .mockResolvedValueOnce("# Overview\n\nProject overview.");

      const result = await scanExistingDocs("/project/docs");

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        path: "features/user.md",
        content: "# User Feature\n\nUser docs.",
      });
      expect(result[1]).toEqual({
        path: "overview.md",
        content: "# Overview\n\nProject overview.",
      });
    });

    it("returns relative paths (not absolute) in the result", async () => {
      mockFg.mockResolvedValue(["layers/controllers.md"]);
      mockReadFile.mockResolvedValue("# Controllers");

      const result = await scanExistingDocs("/project/docs");

      expect(result[0]!.path).toBe("layers/controllers.md");
      expect(result[0]!.path).not.toContain("/project/docs");
    });

    it("reads files with utf-8 encoding", async () => {
      mockFg.mockResolvedValue(["readme.md"]);
      mockReadFile.mockResolvedValue("# Readme");

      await scanExistingDocs("/project/docs");

      expect(mockReadFile).toHaveBeenCalledWith(
        expect.stringContaining("readme.md"),
        "utf-8",
      );
    });

    // ── Single file ────────────────────────────────────────────────────

    it("handles a single existing doc file", async () => {
      mockFg.mockResolvedValue(["index.md"]);
      mockReadFile.mockResolvedValue("# Index");

      const result = await scanExistingDocs("/project/docs");

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({ path: "index.md", content: "# Index" });
    });

    // ── Many files ─────────────────────────────────────────────────────

    it("handles multiple nested .md files", async () => {
      const files = [
        "overview.md",
        "features/auth.md",
        "features/billing.md",
        "layers/api.md",
        "guides/database-connectivity.md",
      ];
      mockFg.mockResolvedValue(files);
      mockReadFile.mockImplementation(async (path: string) =>
        `Content of ${path}`,
      );

      const result = await scanExistingDocs("/project/docs");

      expect(result).toHaveLength(5);
      for (let i = 0; i < files.length; i++) {
        expect(result[i]!.path).toBe(files[i]);
        expect(result[i]!.content).toContain("Content of");
      }
    });

    // ── Error handling for individual files ─────────────────────────────

    it("skips files that fail to read and continues with remaining", async () => {
      mockFg.mockResolvedValue(["good.md", "broken.md", "also-good.md"]);
      mockReadFile
        .mockResolvedValueOnce("# Good")
        .mockRejectedValueOnce(new Error("Permission denied"))
        .mockResolvedValueOnce("# Also Good");

      const result = await scanExistingDocs("/project/docs");

      expect(result).toHaveLength(2);
      expect(result[0]!.path).toBe("good.md");
      expect(result[1]!.path).toBe("also-good.md");
    });

    it("returns empty array when all files fail to read", async () => {
      mockFg.mockResolvedValue(["broken1.md", "broken2.md"]);
      mockReadFile.mockRejectedValue(new Error("Permission denied"));

      const result = await scanExistingDocs("/project/docs");

      expect(result).toEqual([]);
    });

    // ── Verbose logging ────────────────────────────────────────────────

    it("logs scanning info when verbose is provided", async () => {
      mockFg.mockResolvedValue(["a.md", "b.md"]);
      mockReadFile.mockResolvedValue("content");
      const logs: string[] = [];
      const verbose = (msg: string) => logs.push(msg);

      await scanExistingDocs("/project/docs", verbose);

      expect(logs.some((l) => l.includes("Scanning for existing docs"))).toBe(true);
      expect(logs.some((l) => l.includes("Found 2 existing .md file(s)"))).toBe(true);
      expect(logs.some((l) => l.includes("Successfully read 2/2"))).toBe(true);
    });

    it("logs when destination does not exist (verbose)", async () => {
      mockFg.mockRejectedValue(new Error("ENOENT"));
      const logs: string[] = [];
      const verbose = (msg: string) => logs.push(msg);

      await scanExistingDocs("/nonexistent/path", verbose);

      expect(logs.some((l) => l.includes("does not exist"))).toBe(true);
    });

    it("logs when no .md files found (verbose)", async () => {
      mockFg.mockResolvedValue([]);
      const logs: string[] = [];
      const verbose = (msg: string) => logs.push(msg);

      await scanExistingDocs("/project/docs", verbose);

      expect(logs.some((l) => l.includes("No existing .md files found"))).toBe(true);
    });

    it("logs when individual files fail to read (verbose)", async () => {
      mockFg.mockResolvedValue(["broken.md"]);
      mockReadFile.mockRejectedValue(new Error("EPERM"));
      const logs: string[] = [];
      const verbose = (msg: string) => logs.push(msg);

      await scanExistingDocs("/project/docs", verbose);

      expect(logs.some((l) => l.includes("Could not read existing doc"))).toBe(true);
      expect(logs.some((l) => l.includes("broken.md"))).toBe(true);
    });

    it("does not log when verbose is not provided", async () => {
      mockFg.mockResolvedValue(["a.md"]);
      mockReadFile.mockResolvedValue("content");

      // Should not throw — no verbose callback to call
      const result = await scanExistingDocs("/project/docs");
      expect(result).toHaveLength(1);
    });

    // ── Path resolution ────────────────────────────────────────────────

    it("resolves destination path to absolute before scanning", async () => {
      mockFg.mockResolvedValue([]);

      await scanExistingDocs("./relative/docs");

      // fast-glob should receive an absolute path in cwd
      const call = mockFg.mock.calls[0]!;
      const options = call[1] as { cwd: string };
      expect(options.cwd).toMatch(/^\//); // absolute path on Unix
    });
  });
});
