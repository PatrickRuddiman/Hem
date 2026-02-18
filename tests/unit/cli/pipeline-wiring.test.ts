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

import { handleGenerate, getExitCode } from "../../../src/index.js";
import type { DocumentationPage, ProgressState, FileInfo, FileGroup } from "../../../src/types.js";
import {
  createMockDeps,
  createMockClient,
  createMockDashboard,
  createMockFiles,
  createMockGroups,
  createMockOrchestrator,
  createMockPages,
  createMockPagesWithFailure,
  createMockPlan,
  createMockDedupIndex,
} from "./_helpers.js";

/*
 * Tests for src/index.ts — getExitCode and pipeline wiring (T025)
 *
 * Verifies that:
 *   - getExitCode returns 0, 1, or 2 based on page statuses
 *   - Pipeline stages are called in correct order
 *   - Dashboard state is updated correctly
 *   - Exit codes are set correctly
 *   - Orchestrator lifecycle is managed correctly
 */

// ── getExitCode tests ──────────────────────────────────────────────────

describe("CLI entry point — getExitCode", () => {
  it("should return 0 when all pages succeeded", () => {
    const pages = createMockPages();
    expect(getExitCode(pages)).toBe(0);
  });

  it("should return 2 when no pages exist", () => {
    expect(getExitCode([])).toBe(2);
  });

  it("should return 2 when all pages failed", () => {
    const pages = createMockPagesWithFailure();
    expect(getExitCode(pages)).toBe(2);
  });

  it("should return 1 when some pages failed and some succeeded", () => {
    const pages: DocumentationPage[] = [
      ...createMockPages(),
      {
        topicId: "extra",
        title: "Extra",
        content: "",
        outputPath: "features/extra.md",
        sections: [],
        relatedFiles: [],
        crossReferences: [],
        status: "failed",
        error: "something broke",
      },
    ];
    expect(getExitCode(pages)).toBe(1);
  });
});

// ── Pipeline wiring tests (T025) ──────────────────────────────────────

describe("CLI entry point — pipeline wiring (T025)", () => {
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

  // ── Pipeline call order ───────────────────────────────────────────

  describe("pipeline call order", () => {
    it("should call pipeline stages in order: discover → group → plan → generate → dedup → indexing", async () => {
      const callOrder: string[] = [];
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
        discoverFiles: vi.fn().mockImplementation(async () => {
          callOrder.push("discoverFiles");
          return createMockFiles();
        }),
        groupFiles: vi.fn().mockImplementation((files: FileInfo[]) => {
          callOrder.push("groupFiles");
          return createMockGroups();
        }),
        createPlan: vi.fn().mockImplementation((groups: FileGroup[], name: string) => {
          callOrder.push("createPlan");
          return createMockPlan();
        }),
        createOrchestrator: vi.fn().mockImplementation(async () => {
          callOrder.push("createOrchestrator");
          return createMockOrchestrator();
        }),
        generateDocumentation: vi.fn().mockImplementation(async () => {
          callOrder.push("generateDocumentation");
          return { pages: createMockPages(), explorationFindings: [], existingDocs: [] };
        }),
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

      // Track ArchitectureAgent.run via the module-level mock
      mockArchRun.mockImplementation(async () => {
        callOrder.push("architectureAgent.run");
        return "# Architecture\n";
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(callOrder).toEqual([
        "discoverFiles",
        "createOrchestrator",
        "groupFiles",
        "createPlan",
        "generateDocumentation",
        "createDedupIndex",
        "embedSections",
        "findDuplicates",
        "cleanupIndex",
        "generateTableOfContents",
        "writeTableOfContents",
        "architectureAgent.run",
        "writeArchitectureOverview",
        "generateTopicIndex",
        "writeTopicIndex",
      ]);
    });

    it("should call renderDashboard before discoverFiles", async () => {
      const callOrder: string[] = [];
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockImplementation(() => {
          callOrder.push("renderDashboard");
          return mockDashboard;
        }),
        discoverFiles: vi.fn().mockImplementation(async () => {
          callOrder.push("discoverFiles");
          return createMockFiles();
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(callOrder.indexOf("renderDashboard")).toBeLessThan(
        callOrder.indexOf("discoverFiles"),
      );
    });
  });

  // ── Dashboard state updates ───────────────────────────────────────

  describe("dashboard state updates", () => {
    it("should start dashboard with discovery phase and model label", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const renderFn = deps.renderDashboard as ReturnType<typeof vi.fn>;
      expect(renderFn).toHaveBeenCalledTimes(1);
      const initialState = renderFn.mock.calls[0]![0] as ProgressState;
      expect(initialState.phase).toBe("discovery");
      expect(initialState.totalFiles).toBe(0);
    });

    it("should call updateState with 'complete' phase after successful generation", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const lastCall = updateCalls[updateCalls.length - 1]![0] as Partial<ProgressState>;
      expect(lastCall.phase).toBe("complete");
      expect(lastCall.completedAt).toBeDefined();
    });

    it("should call waitUntilExit after pipeline completes", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockDashboard.waitUntilExit).toHaveBeenCalledTimes(1);
    });
  });

  // ── Exit codes ────────────────────────────────────────────────────

  describe("exit codes", () => {
    it("should not set exitCode when all pages succeed (exit code 0)", async () => {
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({ pages: createMockPages(), explorationFindings: [], existingDocs: [] }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // exitCode should remain undefined (equivalent to 0)
      expect(process.exitCode).toBeUndefined();
    });

    it("should set exitCode to 2 when all pages fail", async () => {
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({ pages: createMockPagesWithFailure(), explorationFindings: [], existingDocs: [] }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(process.exitCode).toBe(2);
    });

    it("should set exitCode to 1 when some pages fail", async () => {
      const mixedPages: DocumentationPage[] = [
        ...createMockPages(),
        {
          topicId: "extra",
          title: "Extra",
          content: "",
          outputPath: "features/extra.md",
          sections: [],
          relatedFiles: [],
          crossReferences: [],
          status: "failed",
          error: "oops",
        },
      ];
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({ pages: mixedPages, explorationFindings: [], existingDocs: [] }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(process.exitCode).toBe(1);
    });
  });

  // ── Pipeline error handling ───────────────────────────────────────

  describe("pipeline error handling", () => {
    it("should set exitCode to 2 when discoverFiles throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        discoverFiles: vi.fn().mockRejectedValue(new Error("discovery failed")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(process.exitCode).toBe(2);
      // Dashboard should show error phase
      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const errorCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "error",
      );
      expect(errorCall).toBeDefined();
      expect(errorCall![0].warnings).toContain("discovery failed");
    });

    it("should set exitCode to 2 when generateDocumentation throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockRejectedValue(new Error("gen boom")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(process.exitCode).toBe(2);
    });

    it("should return null when pipeline throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        discoverFiles: vi.fn().mockRejectedValue(new Error("fail")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      const result = await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(result).toBeNull();
    });
  });

  // ── Orchestrator lifecycle ────────────────────────────────────────

  describe("orchestrator lifecycle", () => {
    it("should call createOrchestrator with resolved model", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "anthropic/claude-sonnet-4",
        },
        deps,
      );

      expect(deps.createOrchestrator).toHaveBeenCalledTimes(1);
      const args = (deps.createOrchestrator as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toEqual({
        providerID: "anthropic",
        modelID: "claude-sonnet-4",
      });
    });

    it("should always call orchestrator.shutdown even when generation throws", async () => {
      const mockOrchestrator = createMockOrchestrator();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        generateDocumentation: vi.fn().mockRejectedValue(new Error("gen error")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockOrchestrator.shutdown).toHaveBeenCalledTimes(1);
    });

    it("should pass a DocumentationAgent instance to generateDocumentation", async () => {
      const { DocumentationAgent } = await import("../../../src/agents/documentation-agent.js");
      const MockedAgent = DocumentationAgent as unknown as ReturnType<typeof vi.fn>;
      const callCountBefore = MockedAgent.mock.calls.length;
      const deps = createMockDeps();

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const genArgs = (deps.generateDocumentation as ReturnType<typeof vi.fn>).mock.calls[0]!;
      // DocumentationAgent should have been called once during this test
      expect(MockedAgent.mock.calls.length).toBe(callCountBefore + 1);
      // First arg to generateDocumentation should be the mocked DocumentationAgent instance
      expect(genArgs[0]).toEqual({});
    });
  });

  // ── Discovery arguments ───────────────────────────────────────────

  describe("discovery arguments", () => {
    it("should pass absolute source and destination paths to discoverFiles", async () => {
      const deps = createMockDeps();
      const { resolve } = await import("node:path");

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "*.ts", concurrency: 5 },
        deps,
      );

      const discoverArgs = (deps.discoverFiles as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(discoverArgs[0]).toBe(resolve("./src"));
      expect(discoverArgs[1]).toBe("*.ts");
      expect(discoverArgs[2]).toBe(resolve("./docs"));
    });
  });

  // ── Warnings ──────────────────────────────────────────────────────

  describe("failure warnings", () => {
    it("should include failure warnings in the complete state update", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({ pages: createMockPagesWithFailure(), explorationFindings: [], existingDocs: [] }),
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
      expect(completeCall![0].warnings).toHaveLength(1);
      expect(completeCall![0].warnings[0]).toContain("Failed to generate");
      expect(completeCall![0].warnings[0]).toContain("Generation timed out");
    });
  });
});
