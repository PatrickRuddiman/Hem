import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// ── Agent module mocks (must be at module level) ────────────────────────
const { mockArchRun, mockOrgRun, mockXrefRun, mockIndexRun } = vi.hoisted(() => ({
  mockArchRun: vi.fn().mockResolvedValue(undefined),
  mockOrgRun: vi.fn().mockResolvedValue(undefined),
  mockXrefRun: vi.fn().mockResolvedValue(undefined),
  mockIndexRun: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/agents/architecture-agent.js", () => ({
  ArchitectureAgent: vi.fn().mockImplementation(function () {
    return { run: mockArchRun };
  }),
}));

vi.mock("../../../src/agents/index-agent.js", () => ({
  IndexAgent: vi.fn().mockImplementation(function () {
    return { run: mockIndexRun };
  }),
}));

vi.mock("../../../src/agents/organization-agent.js", () => ({
  OrganizationAgent: vi.fn().mockImplementation(function () {
    return { run: mockOrgRun };
  }),
}));

vi.mock("../../../src/agents/crossref-agent.js", () => ({
  CrossRefAgent: vi.fn().mockImplementation(function () {
    return { run: mockXrefRun };
  }),
}));

vi.mock("../../../src/agents/documentation-agent.js", () => ({
  DocumentationAgent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock("../../../src/agents/exploration-agent.js", () => ({
  ExplorationAgent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock("../../../src/agents/grouping-agent.js", () => ({
  GroupingAgent: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue(null) };
  }),
}));

beforeEach(() => {
  mockArchRun.mockReset().mockResolvedValue(undefined);
  mockOrgRun.mockReset().mockResolvedValue(undefined);
  mockXrefRun.mockReset().mockResolvedValue(undefined);
  mockIndexRun.mockReset().mockResolvedValue(undefined);
});

import { handleGenerate } from "../../../src/index.js";
import type { GenerationResult, ProgressState } from "../../../src/types.js";
import {
  createMockDeps,
  createMockDashboard,
  createMockOrchestrator,
  createMockProvider,
  createMockResults,
} from "./_helpers.js";

/*
 * Tests for src/index.ts — indexing pipeline wiring (T041)
 *
 * Verifies that:
 *   - Indexing phase is called after post-processing agents and before complete
 *   - Table of contents generation (scans disk via scanDocFiles)
 *   - Architecture overview generation via ArchitectureAgent
 *   - indexFiles in progress state
 *   - Error handling (indexing failures don't fail the pipeline)
 *   - Indexing and orchestrator lifecycle ordering
 */

describe("CLI entry point — indexing pipeline wiring (T041)", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  // ── Phase update ──────────────────────────────────────────────────

  describe("indexing phase update", () => {
    it("should update progress to indexing phase after architecture", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const indexingCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "indexing",
      );
      expect(indexingCall).toBeDefined();
    });

    it("should call indexing phase after architecture and before complete", async () => {
      const phaseOrder: string[] = [];
      const mockDashboard = {
        updateState: vi.fn().mockImplementation((partial: Partial<ProgressState>) => {
          if (partial.phase) {
            phaseOrder.push(partial.phase);
          }
        }),
        waitUntilExit: vi.fn().mockResolvedValue(undefined),
      };
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const architectureIdx = phaseOrder.indexOf("architecture");
      const indexingIdx = phaseOrder.indexOf("indexing");
      const completeIdx = phaseOrder.indexOf("complete");
      expect(indexingIdx).toBeGreaterThan(architectureIdx);
      expect(completeIdx).toBeGreaterThan(indexingIdx);
    });
  });

  // ── Table of contents ─────────────────────────────────────────────

  describe("table of contents generation", () => {
    it("should call scanDocFiles and generateTableOfContents with projectName and docFiles", async () => {
      // Force IndexAgent to fail so the fallback procedural TOC path is exercised
      mockIndexRun.mockRejectedValueOnce(new Error("agent unavailable"));

      const mockResults = createMockResults();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({
          results: mockResults,
          explorationFindings: [],
          existingDocs: [],
        }),
        scanDocFiles: vi.fn().mockResolvedValue(["features/other.md"]),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // scanDocFiles is called 6 times: once after generation, once after org,
      // once after crossref, once after architecture, once for the TOC, and
      // once for the final page count (totalPages fix).
      expect(deps.scanDocFiles).toHaveBeenCalledTimes(6);
      expect(deps.generateTableOfContents).toHaveBeenCalledTimes(1);
      const tocArgs = (deps.generateTableOfContents as ReturnType<typeof vi.fn>).mock.calls[0]!;
      // First arg should be the project name (basename of source)
      expect(typeof tocArgs[0]).toBe("string");
      // Second arg should be the scanned doc files
      expect(tocArgs[1]).toEqual(["features/other.md"]);
    });

    it("should call writeTableOfContents with the absolute destination and generated content", async () => {
      // Force IndexAgent to fail so the fallback procedural TOC path is exercised
      mockIndexRun.mockRejectedValueOnce(new Error("agent unavailable"));

      const { resolve } = await import("node:path");
      const deps = createMockDeps({
        generateTableOfContents: vi.fn().mockReturnValue("# My TOC Content\n"),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.writeTableOfContents).toHaveBeenCalledTimes(1);
      const args = (deps.writeTableOfContents as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toBe(resolve("./docs"));
      expect(args[1]).toBe("# My TOC Content\n");
    });
  });

  // ── Architecture overview ─────────────────────────────────────────

  describe("architecture overview generation", () => {
    it("should call ArchitectureAgent.run with expected params", async () => {
      const mockProvider = createMockProvider();
      const mockResults = createMockResults();
      const deps = createMockDeps({
        createProvider: vi.fn().mockResolvedValue(mockProvider),
        generateDocumentation: vi.fn().mockResolvedValue({
          results: mockResults,
          explorationFindings: [],
          existingDocs: [],
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockArchRun).toHaveBeenCalledTimes(1);
      const args = mockArchRun.mock.calls[0]!;
      // First arg should be ArchPromptParams
      expect(args[0]).toHaveProperty("projectName");
      expect(args[0]).toHaveProperty("sourceRoot");
      expect(args[0]).toHaveProperty("destinationPath");
      expect(args[0]).toHaveProperty("allFindings");
      expect(args[0]).toHaveProperty("allGroupSummaries");
      expect(args[0]).toHaveProperty("allDocFiles");
    });
  });

  // ── Index files in progress state ─────────────────────────────────

  describe("indexFiles in progress state", () => {
    it("should update progress with indexFiles after successful indexing", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const indexFilesCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].indexFiles !== undefined && call[0].indexFiles.length > 0,
      );
      expect(indexFilesCall).toBeDefined();
      expect(indexFilesCall![0].indexFiles).toContain("index.md");
    });
  });

  // ── Error handling ────────────────────────────────────────────────

  describe("indexing error handling", () => {
    it("should not fail the pipeline when generateTableOfContents throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        generateTableOfContents: vi.fn().mockImplementation(() => {
          throw new Error("TOC generation failed");
        }),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // Pipeline should still complete successfully
      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });

    it("should not fail the pipeline when ArchitectureAgent.run throws", async () => {
      const mockDashboard = createMockDashboard();
      mockArchRun.mockRejectedValueOnce(new Error("Architecture generation failed"));
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });

    it("should not fail the pipeline when writeTableOfContents throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        writeTableOfContents: vi.fn().mockRejectedValue(new Error("write failed")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });

    it("should include architecture failure warning in progress state", async () => {
      const mockDashboard = createMockDashboard();
      mockArchRun.mockRejectedValueOnce(new Error("LLM session crashed"));
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const warningCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].warnings &&
          call[0].warnings.some((w: string) => w.includes("Architecture overview generation failed")),
      );
      expect(warningCall).toBeDefined();
      expect(warningCall![0].warnings[0]).toContain("LLM session crashed");
    });

    it("should still return CLIOptions when indexing fails", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        generateTableOfContents: vi.fn().mockImplementation(() => {
          throw new Error("TOC boom");
        }),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      const result = await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(result).not.toBeNull();
    });
  });

  // ── Indexing and orchestrator lifecycle ────────────────────────────

  describe("indexing and orchestrator lifecycle", () => {
    it("should call indexing before provider cleanup", async () => {
      const callOrder: string[] = [];
      const mockProvider = {
        createSession: vi.fn().mockResolvedValue("mock-session-id"),
        prompt: vi.fn().mockResolvedValue(null),
        cleanup: vi.fn().mockImplementation(async () => {
          callOrder.push("cleanup");
        }),
        session: {
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          abort: vi.fn().mockResolvedValue({ data: true }),
          delete: vi.fn().mockResolvedValue({ data: true }),
        },
        event: {
          subscribe: vi.fn().mockResolvedValue({ stream: (async function* () {})() }),
        },
        config: { model: { providerID: "opencode", modelID: "gpt-5-nano" }, destinationPath: "/tmp/docs" },
        name: "opencode",
        model: "opencode/gpt-5-nano",
      };
      // Track ArchitectureAgent.run via the module-level mock
      mockArchRun.mockImplementation(async () => {
        callOrder.push("architectureAgent.run");
        return undefined;
      });

      const deps = createMockDeps({
        createProvider: vi.fn().mockResolvedValue(mockProvider),
        scanDocFiles: vi.fn().mockImplementation(async () => {
          callOrder.push("scanDocFiles");
          return ["features/other.md"];
        }),
        generateTableOfContents: vi.fn().mockImplementation(() => {
          callOrder.push("generateTableOfContents");
          return "# TOC\n";
        }),
        writeTableOfContents: vi.fn().mockImplementation(async () => {
          callOrder.push("writeTableOfContents");
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const cleanupIdx = callOrder.indexOf("cleanup");
      expect(callOrder.indexOf("generateTableOfContents")).toBeLessThan(cleanupIdx);
      expect(callOrder.indexOf("writeTableOfContents")).toBeLessThan(cleanupIdx);
      expect(callOrder.indexOf("architectureAgent.run")).toBeLessThan(cleanupIdx);
    });

    it("should still cleanup provider when indexing fails", async () => {
      const mockProvider = createMockProvider();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createProvider: vi.fn().mockResolvedValue(mockProvider),
        generateTableOfContents: vi.fn().mockImplementation(() => {
          throw new Error("indexing fail");
        }),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockProvider.cleanup).toHaveBeenCalledTimes(1);
    });
  });

  // ── Post-processing agent phase ordering ──────────────────────────

  describe("post-processing agent phase ordering", () => {
    it("should call organization, crossref, then architecture agents in order", async () => {
      const phaseOrder: string[] = [];
      const mockDashboard = {
        updateState: vi.fn().mockImplementation((partial: Partial<ProgressState>) => {
          if (partial.phase) {
            phaseOrder.push(partial.phase);
          }
        }),
        waitUntilExit: vi.fn().mockResolvedValue(undefined),
      };
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const orgIdx = phaseOrder.indexOf("organization");
      const xrefIdx = phaseOrder.indexOf("crossref");
      const archIdx = phaseOrder.indexOf("architecture");
      expect(orgIdx).toBeGreaterThanOrEqual(0);
      expect(xrefIdx).toBeGreaterThan(orgIdx);
      expect(archIdx).toBeGreaterThan(xrefIdx);
    });

    it("should not fail the pipeline when OrganizationAgent.run throws", async () => {
      const mockDashboard = createMockDashboard();
      mockOrgRun.mockRejectedValueOnce(new Error("org failed"));
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });

    it("should not fail the pipeline when CrossRefAgent.run throws", async () => {
      const mockDashboard = createMockDashboard();
      mockXrefRun.mockRejectedValueOnce(new Error("xref failed"));
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });
  });

  // ── IndexAgent integration ────────────────────────────────────────

  describe("IndexAgent integration", () => {
    it("should call IndexAgent.run during indexing phase", async () => {
      const mockProvider = createMockProvider();
      const deps = createMockDeps({
        createProvider: vi.fn().mockResolvedValue(mockProvider),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockIndexRun).toHaveBeenCalledTimes(1);
      const args = mockIndexRun.mock.calls[0]!;
      expect(args[0]).toHaveProperty("projectName");
      expect(args[0]).toHaveProperty("destinationPath");
      expect(args[0]).toHaveProperty("allDocFiles");
      expect(args[0]).toHaveProperty("allFindings");
      expect(args[0]).toHaveProperty("allGroupSummaries");
    });

    it("should fall back to procedural TOC when IndexAgent fails", async () => {
      const mockDashboard = createMockDashboard();
      mockIndexRun.mockRejectedValueOnce(new Error("Index agent crashed"));
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // Should fall back to procedural TOC
      expect(deps.generateTableOfContents).toHaveBeenCalledTimes(1);
      expect(deps.writeTableOfContents).toHaveBeenCalledTimes(1);

      // Pipeline should still complete
      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
    });

    it("should include IndexAgent failure warning in progress state when agent fails", async () => {
      const mockDashboard = createMockDashboard();
      mockIndexRun.mockRejectedValueOnce(new Error("LLM unavailable"));
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const warningCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].warnings &&
          call[0].warnings.some((w: string) => w.includes("Index page agent failed")),
      );
      expect(warningCall).toBeDefined();
      expect(warningCall![0].warnings[0]).toContain("LLM unavailable");
    });

    it("should not fail the pipeline when IndexAgent fails", async () => {
      const mockDashboard = createMockDashboard();
      mockIndexRun.mockRejectedValueOnce(new Error("agent failed"));
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });
  });

  // ── totalPages fix ────────────────────────────────────────────────

  describe("totalPages accuracy", () => {
    it("should update totalPages in complete phase based on final disk scan", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
        scanDocFiles: vi.fn().mockResolvedValue([
          "features/auth.md",
          "features/user.md",
          "architecture.md",
          "index.md",
        ]),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      // totalPages should be 3 (excludes index.md)
      expect(completeCall![0].totalPages).toBe(3);
    });
  });
});
