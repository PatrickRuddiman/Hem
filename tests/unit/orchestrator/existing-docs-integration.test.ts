import { describe, it, expect, vi, beforeEach } from "vitest";
import { generateDocumentation } from "../../../src/orchestrator.js";
import type { ProgressState } from "../../../src/types.js";
import {
  makeGroup,
  makeTopic,
  makePlan,
  makeCLIOptions,
  makeMockAgent,
} from "./_fixtures.js";

// ── Mocks ──────────────────────────────────────────────────────────────

// Mock fast-glob to control existing docs discovery in tests.
vi.mock("fast-glob", () => ({
  default: vi.fn().mockResolvedValue([]),
}));

// Mock fs/promises.
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("# Existing Doc\n\nContent here."),
}));

describe("orchestrator", () => {
  describe("generateDocumentation — existing docs detection (T033)", () => {
    let progressUpdates: Array<Partial<ProgressState>>;
    let onProgress: (state: Partial<ProgressState>) => void;
    let mockFg: ReturnType<typeof vi.fn>;
    let mockReadFile: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
      vi.clearAllMocks();
      progressUpdates = [];
      onProgress = (state) => progressUpdates.push(state);

      const fg = await import("fast-glob");
      mockFg = fg.default as unknown as ReturnType<typeof vi.fn>;

      const fs = await import("node:fs/promises");
      mockReadFile = fs.readFile as unknown as ReturnType<typeof vi.fn>;
    });

    // ── existingDocs in return value ───────────────────────────────────

    it("returns existingDocs as empty array when destination has no .md files", async () => {
      mockFg.mockResolvedValue([]);
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(result.existingDocs).toEqual([]);
    });

    it("returns existingDocs populated from destination directory", async () => {
      mockFg.mockResolvedValue(["features/user.md", "overview.md"]);
      mockReadFile
        .mockResolvedValueOnce("# User Feature")          // writeFile mock for generated doc
        .mockResolvedValueOnce("# User Feature\n\nExisting user docs.")  // readFile for existing docs
        .mockResolvedValueOnce("# Overview\n\nExisting overview.");
      // Note: readFile is also called by scanExistingDocs after generation.
      // The first call(s) come from writeFile which doesn't call readFile.
      // So readFile calls come only from scanExistingDocs.

      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      // Reset readFile after clearing mocks to provide specific returns for scanExistingDocs
      mockReadFile.mockReset();
      mockReadFile
        .mockResolvedValueOnce("# User Feature\n\nExisting user docs.")
        .mockResolvedValueOnce("# Overview\n\nExisting overview.");

      const result = await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(result.existingDocs).toHaveLength(2);
      expect(result.existingDocs[0]).toEqual({
        path: "features/user.md",
        content: "# User Feature\n\nExisting user docs.",
      });
      expect(result.existingDocs[1]).toEqual({
        path: "overview.md",
        content: "# Overview\n\nExisting overview.",
      });
    });

    it("returns existingDocs as empty when destination doesn't exist", async () => {
      mockFg.mockRejectedValue(new Error("ENOENT: no such file or directory"));
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(result.existingDocs).toEqual([]);
    });

    // ── pages still work alongside existingDocs ──────────────────────

    it("still returns pages successfully alongside existingDocs", async () => {
      mockFg.mockResolvedValue(["old-doc.md"]);
      mockReadFile.mockResolvedValue("# Old Doc");

      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(mockAgent, plan, opts, onProgress);

      // Pages should still be generated successfully
      expect(result.pages).toHaveLength(1);
      expect(result.pages[0]!.status).toBe("generated");

      // existingDocs should also be populated
      expect(result.existingDocs).toHaveLength(1);
      expect(result.existingDocs[0]!.path).toBe("old-doc.md");
    });

    it("returns explorationFindings alongside existingDocs", async () => {
      mockFg.mockResolvedValue([]);
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(result.explorationFindings).toEqual([]);
      expect(result.existingDocs).toEqual([]);
    });

    // ── Flag behavior (existingDocs.length > 0) ───────────────────────

    it("existingDocs.length > 0 indicates merge phase is needed", async () => {
      mockFg.mockResolvedValue(["features/user.md"]);
      mockReadFile.mockResolvedValue("# User Feature");

      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(mockAgent, plan, opts, onProgress);

      // The merge flag is simply existingDocs.length > 0
      expect(result.existingDocs.length > 0).toBe(true);
    });

    it("existingDocs.length === 0 indicates merge phase should be skipped", async () => {
      mockFg.mockResolvedValue([]);

      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(result.existingDocs.length === 0).toBe(true);
    });

    // ── Graceful error handling ───────────────────────────────────────

    it("does not fail the pipeline when existing docs scan encounters errors", async () => {
      // fast-glob succeeds but all readFile calls fail
      mockFg.mockResolvedValue(["broken.md"]);
      mockReadFile.mockRejectedValue(new Error("EPERM"));

      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      // Should not throw — scan errors are graceful
      const result = await generateDocumentation(mockAgent, plan, opts, onProgress);

      // Pages should still succeed
      expect(result.pages).toHaveLength(1);
      expect(result.pages[0]!.status).toBe("generated");

      // existingDocs should be empty (all reads failed)
      expect(result.existingDocs).toEqual([]);
    });

    it("scans destination from CLI options", async () => {
      mockFg.mockResolvedValue([]);

      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions({ destination: "/custom/output" });
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // fast-glob should be called with the custom destination path
      expect(mockFg).toHaveBeenCalledWith(
        "**/*.md",
        expect.objectContaining({
          cwd: expect.stringContaining("custom/output"),
        }),
      );
    });
  });
});
