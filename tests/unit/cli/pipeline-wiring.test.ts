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

import { handleGenerate, getExitCode } from "../../../src/index.js";
import type { GenerationResult, ProgressState, FileInfo, FileGroup } from "../../../src/types.js";
import {
  createMockDeps,
  createMockClient,
  createMockDashboard,
  createMockFiles,
  createMockGroups,
  createMockOrchestrator,
  createMockProvider,
  createMockResults,
  createMockResultsWithFailure,
} from "./_helpers.js";

/*
 * Tests for src/index.ts — getExitCode and pipeline wiring (T025)
 *
 * Verifies that:
 *   - getExitCode returns 0, 1, or 2 based on result statuses
 *   - Pipeline stages are called in correct order
 *   - Dashboard state is updated correctly
 *   - Exit codes are set correctly
 *   - Orchestrator lifecycle is managed correctly
 */

// ── getExitCode tests ──────────────────────────────────────────────────

describe("CLI entry point — getExitCode", () => {
  it("should return 0 when all results succeeded", () => {
    const results = createMockResults();
    expect(getExitCode(results)).toBe(0);
  });

  it("should return 2 when no results exist", () => {
    expect(getExitCode([])).toBe(2);
  });

  it("should return 2 when all results failed", () => {
    const results = createMockResultsWithFailure();
    expect(getExitCode(results)).toBe(2);
  });

  it("should return 1 when some results failed and some succeeded", () => {
    const results: GenerationResult[] = [
      ...createMockResults(),
      {
        groupId: "extra",
        status: "failed",
        error: "something broke",
      },
    ];
    expect(getExitCode(results)).toBe(1);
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
    it("should call pipeline stages in order: discover → orchestrator → group → generate → org → xref → arch → TOC", async () => {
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
        createProvider: vi.fn().mockImplementation(async () => {
          callOrder.push("createProvider");
          return createMockProvider();
        }),
        generateDocumentation: vi.fn().mockImplementation(async () => {
          callOrder.push("generateDocumentation");
          return { results: createMockResults(), explorationFindings: [], existingDocs: [] };
        }),
        ensureDestinationDir: vi.fn().mockImplementation(async () => {
          callOrder.push("ensureDestinationDir");
        }),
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
        writeArchitectureOverview: vi.fn().mockImplementation(async () => {
          callOrder.push("writeArchitectureOverview");
        }),
        removeEmptyDirs: vi.fn().mockImplementation(async () => {
          callOrder.push("removeEmptyDirs");
        }),
      });

      // Track agent runs via the module-level mocks
      mockOrgRun.mockImplementation(async () => {
        callOrder.push("organizationAgent.run");
        return undefined;
      });
      mockXrefRun.mockImplementation(async () => {
        callOrder.push("crossRefAgent.run");
        return undefined;
      });
      mockArchRun.mockImplementation(async () => {
        callOrder.push("architectureAgent.run");
        return undefined;
      });
      // Force IndexAgent to fail so the fallback procedural TOC path is exercised
      mockIndexRun.mockRejectedValue(new Error("agent unavailable"));

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(callOrder).toEqual([
        "discoverFiles",
        "createProvider",
        "groupFiles",
        "ensureDestinationDir",
        "generateDocumentation",
        "scanDocFiles",            // allDocFiles scan (post-generation)
        "organizationAgent.run",
        "scanDocFiles",            // re-scan after organization phase
        "crossRefAgent.run",
        "scanDocFiles",            // re-scan after cross-ref phase
        "architectureAgent.run",
        "scanDocFiles",            // re-scan after architecture phase
        "scanDocFiles",            // TOC scan
        "generateTableOfContents",
        "writeTableOfContents",
        "removeEmptyDirs",
        "scanDocFiles",            // final page count (totalPages fix)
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
    it("should not set exitCode when all results succeed (exit code 0)", async () => {
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({
          results: createMockResults(),
          explorationFindings: [],
          existingDocs: [],
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // exitCode should remain undefined (equivalent to 0)
      expect(process.exitCode).toBeUndefined();
    });

    it("should set exitCode to 2 when all results fail", async () => {
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({
          results: createMockResultsWithFailure(),
          explorationFindings: [],
          existingDocs: [],
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(process.exitCode).toBe(2);
    });

    it("should set exitCode to 1 when some results fail", async () => {
      const mixedResults: GenerationResult[] = [
        ...createMockResults(),
        {
          groupId: "extra",
          status: "failed",
          error: "oops",
        },
      ];
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue({
          results: mixedResults,
          explorationFindings: [],
          existingDocs: [],
        }),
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
    it("should call createProvider with resolved model", async () => {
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

      expect(deps.createProvider).toHaveBeenCalledTimes(1);
      const args = (deps.createProvider as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toEqual(expect.objectContaining({
        model: {
          providerID: "anthropic",
          modelID: "claude-sonnet-4",
        },
      }));
    });

    it("should always call provider.cleanup even when generation throws", async () => {
      const mockProvider = createMockProvider();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createProvider: vi.fn().mockResolvedValue(mockProvider),
        generateDocumentation: vi.fn().mockRejectedValue(new Error("gen error")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockProvider.cleanup).toHaveBeenCalledTimes(1);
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
        generateDocumentation: vi.fn().mockResolvedValue({
          results: createMockResultsWithFailure(),
          explorationFindings: [],
          existingDocs: [],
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
      expect(completeCall![0].warnings).toHaveLength(1);
      expect(completeCall![0].warnings[0]).toContain("Failed to generate");
      expect(completeCall![0].warnings[0]).toContain("Generation timed out");
    });
  });
});
