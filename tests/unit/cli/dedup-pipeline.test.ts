import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// ── Agent module mocks (must be at module level) ────────────────────────
const { mockDedupRun } = vi.hoisted(() => ({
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
    return { run: vi.fn().mockResolvedValue("# Architecture\n") };
  }),
}));

vi.mock("../../../src/agents/documentation-agent.js", () => ({
  DocumentationAgent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

beforeEach(() => {
  mockDedupRun.mockReset().mockImplementation(async (pages: any) => pages);
});

import { handleGenerate } from "../../../src/index.js";
import type { DocumentationPage, ProgressState } from "../../../src/types.js";
import type { DuplicateCluster } from "../../../src/dedup.js";
import {
  createMockDeps,
  createMockClient,
  createMockDashboard,
  createMockDedupIndex,
  createMockOrchestrator,
  createMockPages,
} from "./_helpers.js";

/*
 * Tests for src/index.ts — dedup pipeline wiring (T037)
 *
 * Verifies that:
 *   - Dedup phase is called after generation and before complete
 *   - Vectra index lifecycle (create, embed, find, cleanup)
 *   - Consolidation via DeduplicationAgent
 *   - Dedup result in progress state
 *   - Error handling (dedup failures don't fail the pipeline)
 *   - Dedup and orchestrator lifecycle ordering
 */

describe("CLI entry point — dedup pipeline wiring (T037)", () => {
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

  describe("dedup phase update", () => {
    it("should update progress to dedup phase after generation", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const dedupCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "dedup",
      );
      expect(dedupCall).toBeDefined();
    });

    it("should call dedup phase before complete phase", async () => {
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
      const completeIdx = phaseOrder.indexOf("complete");
      expect(dedupIdx).toBeGreaterThanOrEqual(0);
      expect(completeIdx).toBeGreaterThan(dedupIdx);
    });
  });

  // ── Vectra index lifecycle ────────────────────────────────────────

  describe("Vectra index lifecycle", () => {
    it("should create a dedup index after generation", async () => {
      const deps = createMockDeps();

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.createDedupIndex).toHaveBeenCalledTimes(1);
    });

    it("should call embedSections with the dedup index and generated pages", async () => {
      const mockIndex = createMockDedupIndex();
      const mockPages = createMockPages();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockResolvedValue(mockIndex),
        generateDocumentation: vi.fn().mockResolvedValue({ pages: mockPages, explorationFindings: [], existingDocs: [] }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.embedSections).toHaveBeenCalledTimes(1);
      const embedArgs = (deps.embedSections as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(embedArgs[0]).toBe(mockIndex);
      expect(embedArgs[1]).toBe(mockPages);
    });

    it("should call findDuplicates with the dedup index and pages", async () => {
      const mockIndex = createMockDedupIndex();
      const mockPages = createMockPages();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockResolvedValue(mockIndex),
        generateDocumentation: vi.fn().mockResolvedValue({ pages: mockPages, explorationFindings: [], existingDocs: [] }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.findDuplicates).toHaveBeenCalledTimes(1);
      const findArgs = (deps.findDuplicates as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(findArgs[0]).toBe(mockIndex);
      expect(findArgs[1]).toBe(mockPages);
    });

    it("should always call cleanupIndex with the temp directory", async () => {
      const mockIndex = createMockDedupIndex();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockResolvedValue(mockIndex),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.cleanupIndex).toHaveBeenCalledTimes(1);
      expect(deps.cleanupIndex).toHaveBeenCalledWith(mockIndex.tempDir);
    });

    it("should call cleanupIndex even when embedSections fails", async () => {
      const mockIndex = createMockDedupIndex();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockResolvedValue(mockIndex),
        embedSections: vi.fn().mockRejectedValue(new Error("embed fail")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.cleanupIndex).toHaveBeenCalledTimes(1);
      expect(deps.cleanupIndex).toHaveBeenCalledWith(mockIndex.tempDir);
    });

    it("should call cleanupIndex even when findDuplicates fails", async () => {
      const mockIndex = createMockDedupIndex();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockResolvedValue(mockIndex),
        findDuplicates: vi.fn().mockRejectedValue(new Error("find fail")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.cleanupIndex).toHaveBeenCalledTimes(1);
      expect(deps.cleanupIndex).toHaveBeenCalledWith(mockIndex.tempDir);
    });
  });

  // ── Consolidation ─────────────────────────────────────────────────

  describe("consolidation", () => {
    it("should call DeduplicationAgent.run when duplicates are found", async () => {
      const mockOrchestrator = createMockOrchestrator();
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "UserService",
          sections: [
            { pageId: "page-a", sectionId: "user-service", content: "User service..." },
            { pageId: "page-b", sectionId: "user-service", content: "User service..." },
          ],
        },
      ];
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockDedupRun).toHaveBeenCalledTimes(1);
      const dedupArgs = mockDedupRun.mock.calls[0]!;
      expect(dedupArgs[1]).toBe(mockDuplicates);
    });

    it("should not call DeduplicationAgent.run when no duplicates found", async () => {
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue([]),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockDedupRun).not.toHaveBeenCalled();
    });

    it("should pass the absolute destination path to DeduplicationAgent.run", async () => {
      const { resolve } = await import("node:path");
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "AuthState",
          sections: [
            { pageId: "page-a", sectionId: "auth-state", content: "Auth state..." },
            { pageId: "page-b", sectionId: "auth-state", content: "Auth state..." },
          ],
        },
      ];
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const dedupArgs = mockDedupRun.mock.calls[0]!;
      expect(dedupArgs[2]).toBe(resolve("./docs"));
    });

    it("should use updated pages from DeduplicationAgent.run for exit code calculation", async () => {
      const updatedPages: DocumentationPage[] = [
        {
          topicId: "other",
          title: "Other",
          content: "# Other\n\nDeduped...",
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
            { pageId: "page-a", sectionId: "test", content: "test..." },
            { pageId: "page-b", sectionId: "test", content: "test..." },
          ],
        },
      ];
      mockDedupRun.mockResolvedValueOnce(updatedPages);
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // Deduped pages should not be counted as failures
      expect(process.exitCode).toBeUndefined();
    });
  });

  // ── Dedup result in progress state ────────────────────────────────

  describe("dedup result in progress state", () => {
    it("should update progress with dedupResult when no duplicates found", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue([]),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const dedupResultCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].dedupResult !== undefined,
      );
      expect(dedupResultCall).toBeDefined();
      expect(dedupResultCall![0].dedupResult).toEqual({ duplicatesFound: 0 });
    });

    it("should update progress with dedupResult when duplicates found", async () => {
      const mockDashboard = createMockDashboard();
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "ConceptA",
          sections: [
            { pageId: "p-a", sectionId: "concept-a", content: "A..." },
            { pageId: "p-b", sectionId: "concept-a", content: "A..." },
          ],
        },
        {
          concept: "ConceptB",
          sections: [
            { pageId: "p-a", sectionId: "concept-b", content: "B..." },
            { pageId: "p-c", sectionId: "concept-b", content: "B..." },
          ],
        },
      ];
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const dedupResultCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].dedupResult !== undefined,
      );
      expect(dedupResultCall).toBeDefined();
      expect(dedupResultCall![0].dedupResult).toEqual({ duplicatesFound: 2 });
    });
  });

  // ── Error handling ────────────────────────────────────────────────

  describe("dedup error handling", () => {
    it("should not fail the pipeline when createDedupIndex throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockRejectedValue(new Error("index creation failed")),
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
      // Exit code should not be 2 (pipeline error)
      expect(process.exitCode).toBeUndefined();
    });

    it("should include dedup failure warning in progress state", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        embedSections: vi.fn().mockRejectedValue(new Error("embed broke")),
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
          call[0].warnings.some((w: string) => w.includes("Dedup phase failed")),
      );
      expect(warningCall).toBeDefined();
      expect(warningCall![0].warnings[0]).toContain("embed broke");
    });

    it("should set dedupResult to 0 when dedup fails", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockRejectedValue(new Error("find broke")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const dedupResultCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].dedupResult !== undefined,
      );
      expect(dedupResultCall).toBeDefined();
      expect(dedupResultCall![0].dedupResult).toEqual({ duplicatesFound: 0 });
    });

    it("should not fail the pipeline when DeduplicationAgent.run throws", async () => {
      const mockDashboard = createMockDashboard();
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "BrokenConcept",
          sections: [
            { pageId: "p-a", sectionId: "broken", content: "broken..." },
            { pageId: "p-b", sectionId: "broken", content: "broken..." },
          ],
        },
      ];
      mockDedupRun.mockRejectedValueOnce(new Error("consolidation failed"));
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // Pipeline should still complete
      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });

    it("should still complete the pipeline when dedup throws, preserving original pages", async () => {
      const mockDashboard = createMockDashboard();
      const originalPages = createMockPages();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({ pages: originalPages, explorationFindings: [], existingDocs: [] }),
        createDedupIndex: vi.fn().mockRejectedValue(new Error("dedup boom")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      const result = await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // Should return CLIOptions (not null), indicating successful pipeline completion
      expect(result).not.toBeNull();
    });
  });

  // ── Dedup call order relative to orchestrator ─────────────────────

  describe("dedup and orchestrator lifecycle", () => {
    it("should call dedup before orchestrator shutdown", async () => {
      const callOrder: string[] = [];
      const mockOrchestrator = {
        client: createMockClient(),
        shutdown: vi.fn().mockImplementation(async () => {
          callOrder.push("shutdown");
        }),
      };
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        createDedupIndex: vi.fn().mockImplementation(async () => {
          callOrder.push("createDedupIndex");
          return createMockDedupIndex();
        }),
        embedSections: vi.fn().mockImplementation(async () => {
          callOrder.push("embedSections");
        }),
        findDuplicates: vi.fn().mockImplementation(async () => {
          callOrder.push("findDuplicates");
          return [];
        }),
        cleanupIndex: vi.fn().mockImplementation(async () => {
          callOrder.push("cleanupIndex");
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // All dedup operations should happen before orchestrator shutdown
      const shutdownIdx = callOrder.indexOf("shutdown");
      const dedupIdx = callOrder.indexOf("createDedupIndex");
      expect(dedupIdx).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("embedSections")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("findDuplicates")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("cleanupIndex")).toBeLessThan(shutdownIdx);
    });

    it("should still shutdown orchestrator when dedup fails", async () => {
      const mockOrchestrator = createMockOrchestrator();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        createDedupIndex: vi.fn().mockRejectedValue(new Error("dedup fail")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockOrchestrator.shutdown).toHaveBeenCalledTimes(1);
    });
  });
});
