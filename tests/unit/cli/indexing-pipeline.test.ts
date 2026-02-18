import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// ── Agent module mocks (must be at module level) ────────────────────────
const { mockDedupRun, mockArchRun } = vi.hoisted(() => ({
  mockDedupRun: vi.fn().mockImplementation(async (pages: any) => pages),
  mockArchRun: vi.fn().mockResolvedValue("# Architecture\n"),
}));

vi.mock("../../../src/agents/deduplication-agent.js", () => ({
  DeduplicationAgent: vi.fn().mockImplementation(function () {
    return { run: mockDedupRun };
  }),
}));

vi.mock("../../../src/agents/architecture-agent.js", () => ({
  ArchitectureAgent: vi.fn().mockImplementation(function () {
    return { run: mockArchRun };
  }),
}));

vi.mock("../../../src/agents/documentation-agent.js", () => ({
  DocumentationAgent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

beforeEach(() => {
  mockDedupRun.mockReset().mockImplementation(async (pages: any) => pages);
  mockArchRun.mockReset().mockResolvedValue("# Architecture\n");
});

import { handleGenerate } from "../../../src/index.js";
import type { DocumentationPage, ProgressState } from "../../../src/types.js";
import type { DuplicateCluster } from "../../../src/dedup.js";
import {
  createMockDeps,
  createMockClient,
  createMockDashboard,
  createMockOrchestrator,
  createMockPages,
} from "./_helpers.js";

/*
 * Tests for src/index.ts — indexing pipeline wiring (T041)
 *
 * Verifies that:
 *   - Indexing phase is called after dedup and before complete
 *   - Table of contents generation and writing
 *   - Architecture overview generation and writing
 *   - Topic index generation and writing
 *   - indexFiles in progress state
 *   - Error handling (indexing failures don't fail the pipeline)
 *   - Indexing and orchestrator lifecycle ordering
 *   - Deduped pages are used for indexing (not original pages)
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
    it("should update progress to indexing phase after dedup", async () => {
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

    it("should call indexing phase after dedup and before complete", async () => {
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

      const dedupIdx = phaseOrder.indexOf("dedup");
      const indexingIdx = phaseOrder.indexOf("indexing");
      const completeIdx = phaseOrder.indexOf("complete");
      expect(indexingIdx).toBeGreaterThan(dedupIdx);
      expect(completeIdx).toBeGreaterThan(indexingIdx);
    });
  });

  // ── Table of contents ─────────────────────────────────────────────

  describe("table of contents generation", () => {
    it("should call generateTableOfContents with plan and pages", async () => {
      const mockPages = createMockPages();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({ pages: mockPages, explorationFindings: [], existingDocs: [] }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.generateTableOfContents).toHaveBeenCalledTimes(1);
      const args = (deps.generateTableOfContents as ReturnType<typeof vi.fn>).mock.calls[0]!;
      // First arg should be the plan
      expect(args[0]).toHaveProperty("title");
      expect(args[0]).toHaveProperty("hierarchy");
      // Second arg should be the pages
      expect(args[1]).toBe(mockPages);
    });

    it("should call writeTableOfContents with the absolute destination and generated content", async () => {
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
    it("should call ArchitectureAgent.run with plan and pages", async () => {
      const mockOrchestrator = createMockOrchestrator();
      const mockPages = createMockPages();
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        generateDocumentation: vi.fn().mockResolvedValue({ pages: mockPages, explorationFindings: [], existingDocs: [] }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockArchRun).toHaveBeenCalledTimes(1);
      const args = mockArchRun.mock.calls[0]!;
      // First arg should be ArchPromptParams containing pages
      expect(args[0]).toHaveProperty("projectName");
      expect(args[0]).toHaveProperty("pages");
      expect(args[0].pages).toBe(mockPages);
    });

    it("should call writeArchitectureOverview with the absolute destination and generated content", async () => {
      const { resolve } = await import("node:path");
      mockArchRun.mockResolvedValueOnce("# Arch Content\n");
      const deps = createMockDeps();

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.writeArchitectureOverview).toHaveBeenCalledTimes(1);
      const args = (deps.writeArchitectureOverview as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toBe(resolve("./docs"));
      expect(args[1]).toBe("# Arch Content\n");
    });
  });

  // ── Topic index ───────────────────────────────────────────────────

  describe("topic index generation", () => {
    it("should call generateTopicIndex with pages", async () => {
      const mockPages = createMockPages();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({ pages: mockPages, explorationFindings: [], existingDocs: [] }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.generateTopicIndex).toHaveBeenCalledTimes(1);
      const args = (deps.generateTopicIndex as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toBe(mockPages);
    });

    it("should call writeTopicIndex with the absolute destination and generated content", async () => {
      const { resolve } = await import("node:path");
      const deps = createMockDeps({
        generateTopicIndex: vi.fn().mockReturnValue("# Topic Index Content\n"),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.writeTopicIndex).toHaveBeenCalledTimes(1);
      const args = (deps.writeTopicIndex as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toBe(resolve("./docs"));
      expect(args[1]).toBe("# Topic Index Content\n");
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
      expect(indexFilesCall![0].indexFiles).toEqual([
        "index.md",
        "architecture.md",
        "topic-index.md",
      ]);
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

    it("should not fail the pipeline when generateTopicIndex throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        generateTopicIndex: vi.fn().mockImplementation(() => {
          throw new Error("Topic index failed");
        }),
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

    it("should include indexing failure warning in progress state", async () => {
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
    it("should call indexing before orchestrator shutdown", async () => {
      const callOrder: string[] = [];
      const mockOrchestrator = {
        client: createMockClient(),
        shutdown: vi.fn().mockImplementation(async () => {
          callOrder.push("shutdown");
        }),
      };
      // Track ArchitectureAgent.run via the module-level mock
      mockArchRun.mockImplementation(async () => {
        callOrder.push("architectureAgent.run");
        return "# Architecture\n";
      });

      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        generateTableOfContents: vi.fn().mockImplementation(() => {
          callOrder.push("generateTableOfContents");
          return "# TOC\n";
        }),
        writeTableOfContents: vi.fn().mockImplementation(async () => {
          callOrder.push("writeTableOfContents");
        }),
        writeArchitectureOverview: vi.fn().mockImplementation(async () => {
          callOrder.push("writeArchitectureOverview");
        }),
        generateTopicIndex: vi.fn().mockImplementation(() => {
          callOrder.push("generateTopicIndex");
          return "# Topic Index\n";
        }),
        writeTopicIndex: vi.fn().mockImplementation(async () => {
          callOrder.push("writeTopicIndex");
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const shutdownIdx = callOrder.indexOf("shutdown");
      expect(callOrder.indexOf("generateTableOfContents")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("writeTableOfContents")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("architectureAgent.run")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("writeArchitectureOverview")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("generateTopicIndex")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("writeTopicIndex")).toBeLessThan(shutdownIdx);
    });

    it("should still shutdown orchestrator when indexing fails", async () => {
      const mockOrchestrator = createMockOrchestrator();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        generateTableOfContents: vi.fn().mockImplementation(() => {
          throw new Error("indexing fail");
        }),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockOrchestrator.shutdown).toHaveBeenCalledTimes(1);
    });
  });

  // ── Dedup pages used for indexing ─────────────────────────────────

  describe("uses deduped pages for indexing", () => {
    it("should pass deduped pages (not original) to indexing functions", async () => {
      const dedupedPages: DocumentationPage[] = [
        {
          topicId: "other",
          title: "Other (deduped)",
          content: "# Other\n\nDeduped content...",
          outputPath: "features/other.md",
          sections: [],
          relatedFiles: ["index.ts"],
          crossReferences: [],
          status: "deduped",
          error: undefined,
        },
      ];
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "TestConcept",
          sections: [
            { pageId: "p-a", sectionId: "test", content: "test..." },
            { pageId: "p-b", sectionId: "test", content: "test..." },
          ],
        },
      ];
      mockDedupRun.mockResolvedValueOnce(dedupedPages);
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // generateTableOfContents should receive deduped pages, not original
      const tocArgs = (deps.generateTableOfContents as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(tocArgs[1]).toBe(dedupedPages);

      // generateTopicIndex should receive deduped pages
      const topicArgs = (deps.generateTopicIndex as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(topicArgs[0]).toBe(dedupedPages);

      // ArchitectureAgent.run should receive deduped pages inside params
      const archArgs = mockArchRun.mock.calls[0]!;
      expect(archArgs[0].pages).toBe(dedupedPages);
    });
  });
});
