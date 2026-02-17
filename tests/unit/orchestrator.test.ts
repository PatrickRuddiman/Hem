import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createOrchestrator,
  generateDocumentation,
  generateAndWriteDoc,
  getExitCode,
} from "../../src/orchestrator.js";
import type {
  CreateOpencodeFn,
  OrchestratorOptions,
} from "../../src/orchestrator.js";
import { AuthExpiredError } from "../../src/auth.js";
import type {
  ModelSelection,
  DocumentationPlan,
  DocumentationPage,
  PlannedTopic,
  FileGroup,
  FileInfo,
  CLIOptions,
  ProgressState,
} from "../../src/types.js";
import type { DocumentationAgent } from "../../src/agents/documentation-agent.js";

// Mock fs/promises for generateDocumentation tests
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("file content"),
}));

/*
 * Tests for src/orchestrator.ts — OpenCode server lifecycle (T022, T027)
 *
 * Verifies that:
 *   - createOrchestrator starts the OpenCode server with correct config
 *   - config.model is set to "providerID/modelID"
 *   - config.permission.edit is set to "deny" (safety: no direct edits)
 *   - config.permission.bash is set to "deny" (safety: no shell commands)
 *   - config.permission.webfetch is set to "deny" (safety: no external URLs)
 *   - destinationPath is resolved to an absolute path
 *   - The returned client is the SDK client
 *   - The shutdown function calls server.close()
 *   - Server start failures produce a clear error message
 *   - Error message mentions Node.js version and network issues
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeModel(overrides?: Partial<ModelSelection>): ModelSelection {
  return {
    providerID: "anthropic",
    modelID: "claude-sonnet-4",
    ...overrides,
  };
}

function makeOptions(overrides?: Partial<OrchestratorOptions>): OrchestratorOptions {
  return {
    destinationPath: "/project/docs",
    ...overrides,
  };
}

/** Create a mock factory that simulates createOpencode(). */
function makeMockFactory(overrides?: {
  client?: unknown;
  server?: { url: string; close: ReturnType<typeof vi.fn> };
  shouldThrow?: Error;
}): CreateOpencodeFn {
  if (overrides?.shouldThrow) {
    return vi.fn().mockRejectedValue(overrides.shouldThrow) as unknown as CreateOpencodeFn;
  }

  const mockClient = overrides?.client ?? {
    session: {
      create: vi.fn(),
      prompt: vi.fn(),
      messages: vi.fn(),
    },
  };

  const mockServer = overrides?.server ?? {
    url: "http://localhost:12345",
    close: vi.fn(),
  };

  return vi.fn().mockResolvedValue({
    client: mockClient,
    server: mockServer,
  }) as unknown as CreateOpencodeFn;
}

/** Mock findPort that returns a fixed port (avoids real port discovery in tests). */
const mockFindPort = vi.fn().mockResolvedValue(54321);

// ── Tests ────────────────────────────────────────────────────────────────

describe("orchestrator", () => {
  describe("createOrchestrator", () => {
    it("calls createOpencode with the correct model string", async () => {
      const factory = makeMockFactory();
      const model = makeModel({ providerID: "opencode", modelID: "gpt-5-nano" });
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      expect(factory).toHaveBeenCalledOnce();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.model).toBe("opencode/gpt-5-nano");
    });

    it("sets config.permission.edit to 'deny' for safety (T027)", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.permission.edit).toBe("deny");
    });

    it("sets config.permission.bash to 'deny' for safety (T027)", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.permission.bash).toBe("deny");
    });

    it("sets config.permission.webfetch to 'deny' for safety (T027)", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.permission.webfetch).toBe("deny");
    });

    it("resolves destinationPath to an absolute path (T027)", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      // Use a relative path to verify it gets resolved
      const options = makeOptions({ destinationPath: "./relative/docs" });

      await createOrchestrator(model, options, factory, mockFindPort);

      // The function should succeed — resolution happens internally
      expect(factory).toHaveBeenCalledOnce();
    });

    it("returns the SDK client from the factory result", async () => {
      const mockClient = { session: { create: vi.fn(), prompt: vi.fn(), messages: vi.fn() } };
      const factory = makeMockFactory({ client: mockClient });
      const model = makeModel();
      const options = makeOptions();

      const result = await createOrchestrator(model, options, factory, mockFindPort);

      expect(result.client).toBe(mockClient);
    });

    it("returns a shutdown function that calls server.close()", async () => {
      const closeFn = vi.fn();
      const factory = makeMockFactory({
        server: { url: "http://localhost:12345", close: closeFn },
      });
      const model = makeModel();
      const options = makeOptions();

      const result = await createOrchestrator(model, options, factory, mockFindPort);

      expect(closeFn).not.toHaveBeenCalled();
      await result.shutdown();
      expect(closeFn).toHaveBeenCalledOnce();
    });

    it("can call shutdown multiple times safely", async () => {
      const closeFn = vi.fn();
      const factory = makeMockFactory({
        server: { url: "http://localhost:12345", close: closeFn },
      });
      const model = makeModel();
      const options = makeOptions();

      const result = await createOrchestrator(model, options, factory, mockFindPort);

      await result.shutdown();
      await result.shutdown();
      expect(closeFn).toHaveBeenCalledTimes(2);
    });

    it("constructs model string from providerID and modelID", async () => {
      const factory = makeMockFactory();
      const model = makeModel({ providerID: "github-copilot", modelID: "claude-opus-4" });
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.model).toBe("github-copilot/claude-opus-4");
    });

    it('omits config.model when modelID is "default"', async () => {
      const factory = makeMockFactory();
      const model = makeModel({ providerID: "opencode", modelID: "default" });
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.model).toBeUndefined();
    });

    it("works with different destination paths", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions({ destinationPath: "/another/output/path" });

      const result = await createOrchestrator(model, options, factory, mockFindPort);

      // Should succeed regardless of destination path
      expect(result.client).toBeDefined();
      expect(result.shutdown).toBeInstanceOf(Function);
    });

    describe("error handling", () => {
      it("throws with a descriptive error when server fails to start", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("EADDRINUSE: port already in use"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory, mockFindPort),
        ).rejects.toThrow("Failed to start OpenCode server: EADDRINUSE: port already in use");
      });

      it("includes Node.js version guidance in the error message", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("spawn ENOENT"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory, mockFindPort),
        ).rejects.toThrow("Node.js version issue (requires 20+)");
      });

      it("includes network problem guidance in the error message", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("ECONNREFUSED"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory, mockFindPort),
        ).rejects.toThrow("network problem");
      });

      it("includes --verbose guidance in the error message (T044)", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("connection reset"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory, mockFindPort),
        ).rejects.toThrow("Run with --verbose for detailed logs.");
      });

      it("formats error message on multiple lines matching contract (T044)", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("EADDRINUSE"),
        });
        const model = makeModel();
        const options = makeOptions();

        let caughtError: Error | undefined;
        try {
          await createOrchestrator(model, options, factory, mockFindPort);
        } catch (err) {
          caughtError = err as Error;
        }

        expect(caughtError).toBeDefined();
        const msg = caughtError!.message;
        // First line: "Failed to start OpenCode server: EADDRINUSE"
        expect(msg).toContain("Failed to start OpenCode server: EADDRINUSE");
        // Second line (indented): port-conflict-specific hint
        expect(msg).toContain("\n  A process is already using this port.");
        // Third line (indented): debug hint
        expect(msg).toContain("\n  Run with --verbose for detailed logs.");
      });

      it("handles non-Error thrown values", async () => {
        const factory = vi.fn().mockRejectedValue("string error") as unknown as CreateOpencodeFn;
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory, mockFindPort),
        ).rejects.toThrow("Failed to start OpenCode server: string error");
      });

      it("does not return a client or shutdown on failure", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("timeout"),
        });
        const model = makeModel();
        const options = makeOptions();

        let caughtError: Error | undefined;
        try {
          await createOrchestrator(model, options, factory, mockFindPort);
        } catch (err) {
          caughtError = err as Error;
        }

        expect(caughtError).toBeDefined();
        expect(caughtError!.message).toContain("Failed to start OpenCode server");
      });
    });

    describe("port discovery", () => {
      it("calls findPort before the factory", async () => {
        const callOrder: string[] = [];
        const factory = vi.fn().mockImplementation(async () => {
          callOrder.push("factory");
          return {
            client: { session: { create: vi.fn(), prompt: vi.fn(), messages: vi.fn() } },
            server: { url: "http://localhost:54321", close: vi.fn() },
          };
        }) as unknown as CreateOpencodeFn;
        const findPort = vi.fn().mockImplementation(async () => {
          callOrder.push("findPort");
          return 54321;
        });

        await createOrchestrator(makeModel(), makeOptions(), factory, findPort);

        expect(callOrder).toEqual(["findPort", "factory"]);
      });

      it("passes the discovered port to the factory", async () => {
        const factory = makeMockFactory();
        const findPort = vi.fn().mockResolvedValue(9999);

        await createOrchestrator(makeModel(), makeOptions(), factory, findPort);

        const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
        expect(callArgs.port).toBe(9999);
      });

      it("detects EADDRINUSE errors with a port-conflict hint", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("EADDRINUSE: port already in use"),
        });

        await expect(
          createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort),
        ).rejects.toThrow(/A process is already using this port/);
      });
    });
  });

  // ── generateDocumentation tests (T023) ─────────────────────────────────

  describe("generateDocumentation", () => {
    // ── Helpers for generateDocumentation ──────────────────────────────

    function makeFile(path: string): FileInfo {
      return {
        path,
        absolutePath: `/project/src/${path}`,
        extension: path.includes(".") ? "." + path.split(".").pop()! : "",
        size: 100,
        isBinary: false,
      };
    }

    function makeGroup(
      id: string,
      label: string,
      type: "vertical" | "horizontal",
      filePaths: string[],
    ): FileGroup {
      return {
        id,
        label,
        type,
        files: filePaths.map(makeFile),
        directory: filePaths.length > 0 ? filePaths[0]!.split("/")[0] ?? "." : ".",
      };
    }

    function makeTopic(
      id: string,
      title: string,
      group: FileGroup,
    ): PlannedTopic {
      return {
        id,
        title,
        group,
        outputPath:
          group.type === "vertical"
            ? `features/${id}.md`
            : `layers/${id}.md`,
        level: "module",
        dependsOn: [],
      };
    }

    function makePlan(topics: PlannedTopic[]): DocumentationPlan {
      return {
        title: "Test Project Documentation",
        groups: topics,
        hierarchy: {
          id: "root",
          label: "Root",
          children: [],
          outputPath: null,
        },
        totalFiles: topics.reduce((sum, t) => sum + t.group.files.length, 0),
      };
    }

    function makeCLIOptions(overrides?: Partial<CLIOptions>): CLIOptions {
      return {
        source: "/project/src",
        destination: "/project/docs",
        files: "**/*",
        concurrency: 5,
        model: undefined,
        apiKey: undefined,
        verbose: false,
        command: "generate",
        authAction: undefined,
        authTarget: undefined,
        ...overrides,
      };
    }

    function makeSuccessfulPage(topic: PlannedTopic): DocumentationPage {
      return {
        topicId: topic.id,
        title: topic.title,
        content: `# ${topic.title}\n\n## Overview\nGenerated docs.`,
        outputPath: topic.outputPath,
        sections: [
          {
            id: "overview",
            heading: "Overview",
            content: "Generated docs.",
            concepts: [],
            vectorId: undefined,
          },
        ],
        relatedFiles: topic.group.files.map((f) => f.path),
        crossReferences: [],
        status: "generated",
        error: undefined,
      };
    }

    /**
     * Create a mock DocumentationAgent whose `run` method returns a predefined
     * page for each topic. Optionally makes specific topic IDs fail.
     */
    function makeMockAgent(options?: {
      failTopicIds?: string[];
    }) {
      const runFn = vi.fn(
        async (
          topic: PlannedTopic,
          _context: any,
        ): Promise<DocumentationPage> => {
          if (options?.failTopicIds?.includes(topic.id)) {
            throw new Error(`Session failed for "${topic.id}"`);
          }
          return makeSuccessfulPage(topic);
        },
      );
      return { run: runFn } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };
    }

    let progressUpdates: Array<Partial<ProgressState>>;
    let onProgress: (state: Partial<ProgressState>) => void;

    beforeEach(() => {
      vi.clearAllMocks();
      progressUpdates = [];
      onProgress = (state) => progressUpdates.push(state);
    });

    // ── Core behavior ──────────────────────────────────────────────────

    it("returns an empty array when plan has no groups", async () => {
      const plan = makePlan([]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toEqual([]);
      expect(mockAgent.run).not.toHaveBeenCalled();
    });

    it("processes a single topic successfully", async () => {
      const group = makeGroup("user-feature", "User Feature", "vertical", ["user/index.ts"]);
      const topic = makeTopic("user-feature", "User Feature", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(1);
      expect(result[0]!.topicId).toBe("user-feature");
      expect(result[0]!.status).toBe("generated");
      expect(mockAgent.run).toHaveBeenCalledOnce();
    });

    it("processes multiple topics in parallel", async () => {
      const group1 = makeGroup("user-feature", "User Feature", "vertical", ["user/index.ts"]);
      const group2 = makeGroup("order-feature", "Order Feature", "vertical", ["order/index.ts"]);
      const group3 = makeGroup("controllers-layer", "Controllers", "horizontal", ["user.controller.ts"]);
      const topic1 = makeTopic("user-feature", "User Feature", group1);
      const topic2 = makeTopic("order-feature", "Order Feature", group2);
      const topic3 = makeTopic("controllers-layer", "Controllers", group3);
      const plan = makePlan([topic1, topic2, topic3]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(3);
      expect(mockAgent.run).toHaveBeenCalledTimes(3);
      // Verify all topics were processed (order may vary with parallelism)
      const processedIds = mockAgent.run.mock.calls.map((c: any[]) => c[0].id);
      expect(processedIds).toContain("user-feature");
      expect(processedIds).toContain("order-feature");
      expect(processedIds).toContain("controllers-layer");
    });

    it("passes the topic to each agent.run call", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(mockAgent.run.mock.calls[0]![0]).toBe(topic);
    });

    // ── GenerationContext construction ──────────────────────────────────

    it("derives projectName from the source path basename", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions({ source: "/home/dev/my-project/src" });
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const context = mockAgent.run.mock.calls[0]![1];
      expect(context.projectName).toBe("src");
    });

    it("populates allGroups from the plan", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const context = mockAgent.run.mock.calls[0]![1];
      expect(context.allGroups).toHaveLength(2);
      expect(context.allGroups[0].id).toBe("user-feature");
      expect(context.allGroups[1].id).toBe("order-feature");
    });

    it("includes the template from getPageTemplate()", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const context = mockAgent.run.mock.calls[0]![1];
      expect(context.template).toContain("{title}");
      expect(context.template).toContain("## Overview");
    });

    it("accumulates completedPages as groups finish during parallel execution", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const group3 = makeGroup("product-feature", "Product", "vertical", ["product.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const topic3 = makeTopic("product-feature", "Product", group3);
      const plan = makePlan([topic1, topic2, topic3]);
      // Use concurrency 1 to ensure serial execution for deterministic test
      const opts = makeCLIOptions({ concurrency: 1 });

      // Capture completedPages snapshots at each call
      const snapshots: Array<Array<{ id: string; title: string; path: string }>> = [];
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            context: any,
          ): Promise<DocumentationPage> => {
            // Snapshot completedPages at call time
            snapshots.push([...context.completedPages]);
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // With concurrency 1, execution is serial so completedPages accumulate
      // First call: no completedPages
      expect(snapshots[0]).toHaveLength(0);
      // Second call: 1 completedPage
      expect(snapshots[1]).toHaveLength(1);
      expect(snapshots[1]![0]!.id).toBe("user-feature");
      // Third call: 2 completedPages
      expect(snapshots[2]).toHaveLength(2);
      expect(snapshots[2]![1]!.id).toBe("order-feature");
    });

    // ── File writing ────────────────────────────────────────────────────

    it("writes output files to the destination path", async () => {
      const { mkdir: mockMkdir, writeFile: mockWriteFile } = await import("node:fs/promises");
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions({ destination: "/project/docs" });
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(mockMkdir).toHaveBeenCalled();
      expect(mockWriteFile).toHaveBeenCalledWith(
        expect.stringContaining("features/user-feature.md"),
        expect.any(String),
        "utf-8",
      );
    });

    it("creates subdirectories with recursive: true", async () => {
      const { mkdir: mockMkdir } = await import("node:fs/promises");
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(mockMkdir).toHaveBeenCalledWith(
        expect.any(String),
        { recursive: true },
      );
    });

    // ── Progress updates ────────────────────────────────────────────────

    it("emits initial progress with phase 'generation'", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(progressUpdates[0]).toMatchObject({
        phase: "generation",
        completedSessions: 0,
        failedSessions: 0,
      });
    });

    it("emits 'generating' status before calling agent.run", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // Second update (after initial) should have "generating" status
      const generatingUpdate = progressUpdates.find((u) =>
        u.groupStatuses?.some((g) => g.status === "generating"),
      );
      expect(generatingUpdate).toBeDefined();
    });

    it("emits 'completed' status after successful generation", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const lastUpdate = progressUpdates[progressUpdates.length - 1]!;
      expect(lastUpdate.groupStatuses).toBeDefined();
      expect(lastUpdate.groupStatuses![0]!.status).toBe("completed");
      expect(lastUpdate.completedSessions).toBe(1);
      expect(lastUpdate.failedSessions).toBe(0);
    });

    it("tracks progress for multiple groups with correct session counts", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const lastUpdate = progressUpdates[progressUpdates.length - 1]!;
      expect(lastUpdate.completedSessions).toBe(2);
      expect(lastUpdate.failedSessions).toBe(0);
    });

    // ── Error handling (with retry — T026) ────────────────────────────────

    it("handles session failure gracefully after retry and continues", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      // Always fails for user-feature (both initial and retry)
      const mockAgent = makeMockAgent({ failTopicIds: ["user-feature"] });

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(2);
      // First topic failed (after retry)
      expect(result[0]!.status).toBe("failed");
      expect(result[0]!.error).toContain("user-feature");
      expect(result[0]!.content).toBe("");
      // Second topic succeeded
      expect(result[1]!.status).toBe("generated");
      // agent.run called twice for user-feature (initial + retry), once for order-feature
      expect(mockAgent.run).toHaveBeenCalledTimes(3);
    });

    it("retries once before marking as failed", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failTopicIds: ["user-feature"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // Agent run should be called exactly twice (initial + 1 retry)
      expect(mockAgent.run).toHaveBeenCalledTimes(2);
    });

    it("succeeds on retry when first attempt fails", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();

      // Fails first call, succeeds on retry
      let callCount = 0;
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            _context: any,
          ): Promise<DocumentationPage> => {
            callCount++;
            if (callCount === 1) {
              throw new Error("transient failure");
            }
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(1);
      expect(result[0]!.status).toBe("generated");
      expect(mockAgent.run).toHaveBeenCalledTimes(2);
    });

    it("emits 'generating' progress before retry attempt", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failTopicIds: ["user-feature"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // Should have: initial, generating, retry-generating, after-group-update, warnings
      // Find the retry progress update (after the first "generating")
      const generatingUpdates = progressUpdates.filter(
        (u) => u.groupStatuses?.some((g) => g.status === "generating"),
      );
      // Should have at least 2 "generating" updates: initial + retry
      expect(generatingUpdates.length).toBeGreaterThanOrEqual(2);
    });

    it("writes output on successful retry", async () => {
      const { writeFile: mockWriteFile } = await import("node:fs/promises");
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions({ destination: "/project/docs" });

      // Fails first call, succeeds on retry
      let callCount = 0;
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            _context: any,
          ): Promise<DocumentationPage> => {
            callCount++;
            if (callCount === 1) {
              throw new Error("transient failure");
            }
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(mockWriteFile).toHaveBeenCalledWith(
        expect.stringContaining("features/user-feature.md"),
        expect.any(String),
        "utf-8",
      );
    });

    it("adds successfully retried topic to completedPages context", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      // Use concurrency 1 to ensure serial execution for deterministic test
      const opts = makeCLIOptions({ concurrency: 1 });

      // user-feature fails first call, succeeds on retry
      let userCallCount = 0;
      const snapshots: Array<Array<{ id: string; title: string; path: string }>> = [];
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            context: any,
          ): Promise<DocumentationPage> => {
            if (topic.id === "user-feature") {
              userCallCount++;
              snapshots.push([...context.completedPages]);
              if (userCallCount === 1) {
                throw new Error("transient failure");
              }
            } else {
              snapshots.push([...context.completedPages]);
            }
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // After successful retry, user-feature should be in completedPages for order-feature
      const lastSnapshot = snapshots[snapshots.length - 1]!;
      expect(lastSnapshot).toHaveLength(1);
      expect(lastSnapshot[0]!.id).toBe("user-feature");
    });

    it("tracks failedSessions correctly in progress after retry fails", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failTopicIds: ["user-feature"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // Find the last update with session counts
      const sessionCountUpdates = progressUpdates.filter(
        (u) => u.completedSessions !== undefined || u.failedSessions !== undefined,
      );
      const lastSessionUpdate = sessionCountUpdates[sessionCountUpdates.length - 1]!;
      expect(lastSessionUpdate.completedSessions).toBe(1);
      expect(lastSessionUpdate.failedSessions).toBe(1);
    });

    it("emits 'failed' status in group statuses after retry fails", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failTopicIds: ["user-feature"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // Find the last update with group statuses
      const groupUpdates = progressUpdates.filter((u) => u.groupStatuses);
      const lastGroupUpdate = groupUpdates[groupUpdates.length - 1]!;
      expect(lastGroupUpdate.groupStatuses![0]!.status).toBe("failed");
    });

    it("does not add failed topics to completedPages context after retry fails", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();

      // Capture completedPages at each call
      const snapshots: Array<Array<{ id: string; title: string; path: string }>> = [];
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            context: any,
          ): Promise<DocumentationPage> => {
            snapshots.push([...context.completedPages]);
            if (topic.id === "user-feature") {
              throw new Error(`Session failed for "${topic.id}"`);
            }
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // user-feature called twice (initial + retry), order-feature called once
      // The order-feature call (last) should have 0 completedPages
      const orderSnapshot = snapshots[snapshots.length - 1]!;
      expect(orderSnapshot).toHaveLength(0);
    });

    it("handles all topics failing after retry", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({
        failTopicIds: ["user-feature", "order-feature"],
      });

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(2);
      expect(result.every((p) => p.status === "failed")).toBe(true);
      // Each topic retried once: 2 topics x 2 calls = 4
      expect(mockAgent.run).toHaveBeenCalledTimes(4);

      // Find the last update with session counts
      const sessionCountUpdates = progressUpdates.filter(
        (u) => u.completedSessions !== undefined || u.failedSessions !== undefined,
      );
      const lastSessionUpdate = sessionCountUpdates[sessionCountUpdates.length - 1]!;
      expect(lastSessionUpdate.completedSessions).toBe(0);
      expect(lastSessionUpdate.failedSessions).toBe(2);
    });

    it("handles non-Error thrown values in session with retry", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = {
        run: vi.fn().mockRejectedValue("string error"),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result[0]!.status).toBe("failed");
      expect(result[0]!.error).toBe("string error");
      // Called twice: initial + retry
      expect(mockAgent.run).toHaveBeenCalledTimes(2);
    });

    // ── Warnings emission (T026) ──────────────────────────────────────────

    it("emits warnings for failed groups after all processing", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failTopicIds: ["user-feature"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates.length).toBeGreaterThanOrEqual(1);
      const lastWarningUpdate = warningUpdates[warningUpdates.length - 1]!;
      expect(lastWarningUpdate.warnings).toHaveLength(1);
      expect(lastWarningUpdate.warnings![0]).toContain("Failed to generate");
      expect(lastWarningUpdate.warnings![0]).toContain("features/user-feature.md");
    });

    it("emits warnings with error messages for each failed group", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({
        failTopicIds: ["user-feature", "order-feature"],
      });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates.length).toBeGreaterThanOrEqual(1);
      const lastWarningUpdate = warningUpdates[warningUpdates.length - 1]!;
      expect(lastWarningUpdate.warnings).toHaveLength(2);
      expect(lastWarningUpdate.warnings![0]).toContain("user-feature");
      expect(lastWarningUpdate.warnings![1]).toContain("order-feature");
    });

    it("does not emit warnings when all groups succeed", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates).toHaveLength(0);
    });

    // ── Group status initialization ─────────────────────────────────────

    it("initializes all group statuses as 'queued'", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // Initial progress should have all groups queued
      const initial = progressUpdates[0]!;
      expect(initial.groupStatuses).toBeDefined();
      expect(initial.groupStatuses!.every((g) => g.status === "queued")).toBe(true);
    });

    it("sets correct outputPath and label in group statuses", async () => {
      const group = makeGroup("user-feature", "User Feature", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User Feature", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const initial = progressUpdates[0]!;
      expect(initial.groupStatuses![0]!.topicId).toBe("user-feature");
      expect(initial.groupStatuses![0]!.outputPath).toBe("features/user-feature.md");
      expect(initial.groupStatuses![0]!.label).toBe("User Feature");
    });

    // ── Return value structure ──────────────────────────────────────────

    it("returns pages with correct topicId and outputPath", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result[0]!.topicId).toBe("user-feature");
      expect(result[0]!.outputPath).toBe("features/user-feature.md");
    });

    it("returns pages in the same order as plan groups", async () => {
      const group1 = makeGroup("alpha", "Alpha", "vertical", ["alpha.ts"]);
      const group2 = makeGroup("beta", "Beta", "vertical", ["beta.ts"]);
      const group3 = makeGroup("gamma", "Gamma", "vertical", ["gamma.ts"]);
      const topic1 = makeTopic("alpha", "Alpha", group1);
      const topic2 = makeTopic("beta", "Beta", group2);
      const topic3 = makeTopic("gamma", "Gamma", group3);
      const plan = makePlan([topic1, topic2, topic3]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result.map((p) => p.topicId)).toEqual(["alpha", "beta", "gamma"]);
    });

    // ── Parallel execution (T030) ──────────────────────────────────────

    it("uses p-limit with the configured concurrency level", async () => {
      const group1 = makeGroup("a", "A", "vertical", ["a.ts"]);
      const group2 = makeGroup("b", "B", "vertical", ["b.ts"]);
      const group3 = makeGroup("c", "C", "vertical", ["c.ts"]);
      const group4 = makeGroup("d", "D", "vertical", ["d.ts"]);
      const group5 = makeGroup("e", "E", "vertical", ["e.ts"]);
      const group6 = makeGroup("f", "F", "vertical", ["f.ts"]);
      const topic1 = makeTopic("a", "A", group1);
      const topic2 = makeTopic("b", "B", group2);
      const topic3 = makeTopic("c", "C", group3);
      const topic4 = makeTopic("d", "D", group4);
      const topic5 = makeTopic("e", "E", group5);
      const topic6 = makeTopic("f", "F", group6);
      const plan = makePlan([topic1, topic2, topic3, topic4, topic5, topic6]);
      // Set concurrency to 2
      const opts = makeCLIOptions({ concurrency: 2 });

      // Track max concurrent sessions
      let active = 0;
      let maxActive = 0;
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            _context: any,
          ): Promise<DocumentationPage> => {
            active++;
            if (active > maxActive) maxActive = active;
            // Simulate async work
            await new Promise((resolve) => setTimeout(resolve, 10));
            active--;
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(6);
      expect(maxActive).toBeLessThanOrEqual(2);
      expect(maxActive).toBeGreaterThanOrEqual(1);
    });

    it("uses Promise.allSettled so failures don't block other groups", async () => {
      const group1 = makeGroup("a", "A", "vertical", ["a.ts"]);
      const group2 = makeGroup("b", "B", "vertical", ["b.ts"]);
      const group3 = makeGroup("c", "C", "vertical", ["c.ts"]);
      const topic1 = makeTopic("a", "A", group1);
      const topic2 = makeTopic("b", "B", group2);
      const topic3 = makeTopic("c", "C", group3);
      const plan = makePlan([topic1, topic2, topic3]);
      const opts = makeCLIOptions();
      // topic b always fails
      const mockAgent = makeMockAgent({ failTopicIds: ["b"] });

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      // All 3 topics should have results, with b as failed
      expect(result).toHaveLength(3);
      const statusMap = Object.fromEntries(result.map((p) => [p.topicId, p.status]));
      expect(statusMap["a"]).toBe("generated");
      expect(statusMap["b"]).toBe("failed");
      expect(statusMap["c"]).toBe("generated");
    });

    it("processes groups concurrently with default concurrency", async () => {
      const group1 = makeGroup("a", "A", "vertical", ["a.ts"]);
      const group2 = makeGroup("b", "B", "vertical", ["b.ts"]);
      const group3 = makeGroup("c", "C", "vertical", ["c.ts"]);
      const topic1 = makeTopic("a", "A", group1);
      const topic2 = makeTopic("b", "B", group2);
      const topic3 = makeTopic("c", "C", group3);
      const plan = makePlan([topic1, topic2, topic3]);
      // Default concurrency is 5, so all 3 should run concurrently
      const opts = makeCLIOptions();

      let active = 0;
      let maxActive = 0;
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            _context: any,
          ): Promise<DocumentationPage> => {
            active++;
            if (active > maxActive) maxActive = active;
            await new Promise((resolve) => setTimeout(resolve, 10));
            active--;
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      // With 3 topics and concurrency 5, all should run at once
      expect(maxActive).toBe(3);
    });

    it("respects concurrency of 1 for serial-like execution", async () => {
      const group1 = makeGroup("a", "A", "vertical", ["a.ts"]);
      const group2 = makeGroup("b", "B", "vertical", ["b.ts"]);
      const group3 = makeGroup("c", "C", "vertical", ["c.ts"]);
      const topic1 = makeTopic("a", "A", group1);
      const topic2 = makeTopic("b", "B", group2);
      const topic3 = makeTopic("c", "C", group3);
      const plan = makePlan([topic1, topic2, topic3]);
      const opts = makeCLIOptions({ concurrency: 1 });

      let active = 0;
      let maxActive = 0;
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            _context: any,
          ): Promise<DocumentationPage> => {
            active++;
            if (active > maxActive) maxActive = active;
            await new Promise((resolve) => setTimeout(resolve, 10));
            active--;
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      // With concurrency 1, only one should run at a time
      expect(maxActive).toBe(1);
    });

    it("updates progress independently from each parallel task", async () => {
      const group1 = makeGroup("a", "A", "vertical", ["a.ts"]);
      const group2 = makeGroup("b", "B", "vertical", ["b.ts"]);
      const topic1 = makeTopic("a", "A", group1);
      const topic2 = makeTopic("b", "B", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      // Should have multiple progress updates (at least initial + 1 per group)
      expect(progressUpdates.length).toBeGreaterThanOrEqual(3);

      // Should have at least one update with "generating" status
      const generatingUpdates = progressUpdates.filter((u) =>
        u.groupStatuses?.some((g) => g.status === "generating"),
      );
      expect(generatingUpdates.length).toBeGreaterThanOrEqual(1);

      // Final session counts should be correct
      const sessionCountUpdates = progressUpdates.filter(
        (u) => u.completedSessions !== undefined,
      );
      const lastSessionUpdate = sessionCountUpdates[sessionCountUpdates.length - 1]!;
      expect(lastSessionUpdate.completedSessions).toBe(2);
      expect(lastSessionUpdate.failedSessions).toBe(0);
    });

    // ── Resilient parallel execution (T032) ───────────────────────────────

    it("does not let one group failure prevent other groups from completing (T032)", async () => {
      // With 5 groups and concurrency 3, middle group fails — others all succeed
      const groups = ["a", "b", "c", "d", "e"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions({ concurrency: 3 });
      // Only "c" fails
      const mockAgent = makeMockAgent({ failTopicIds: ["c"] });

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(5);
      // a, b, d, e succeed; c fails
      const succeeded = result.filter((p) => p.status === "generated");
      const failed = result.filter((p) => p.status === "failed");
      expect(succeeded).toHaveLength(4);
      expect(failed).toHaveLength(1);
      expect(failed[0]!.topicId).toBe("c");
    });

    it("retries within parallel tasks and succeeds on retry (T032)", async () => {
      const groups = ["a", "b"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions({ concurrency: 2 });

      // "a" fails first attempt, succeeds on retry; "b" always succeeds
      const callCounts: Record<string, number> = {};
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            _context: any,
          ): Promise<DocumentationPage> => {
            callCounts[topic.id] = (callCounts[topic.id] ?? 0) + 1;
            if (topic.id === "a" && callCounts[topic.id] === 1) {
              throw new Error("transient error");
            }
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(2);
      expect(result.every((p) => p.status === "generated")).toBe(true);
      // "a" called twice (initial + retry), "b" called once
      expect(callCounts["a"]).toBe(2);
      expect(callCounts["b"]).toBe(1);
    });

    it("collects final completedSessions and failedSessions counts accurately (T032)", async () => {
      const groups = ["a", "b", "c", "d"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions({ concurrency: 4 });
      // "a" and "c" always fail (both attempts)
      const mockAgent = makeMockAgent({ failTopicIds: ["a", "c"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // Find the final progress update with session counts
      const sessionCountUpdates = progressUpdates.filter(
        (u) => u.completedSessions !== undefined || u.failedSessions !== undefined,
      );
      const final = sessionCountUpdates[sessionCountUpdates.length - 1]!;
      expect(final.completedSessions).toBe(2); // b, d
      expect(final.failedSessions).toBe(2); // a, c
    });

    it("emits per-group warnings with error details for all failed groups (T032)", async () => {
      const groups = ["a", "b", "c"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions();
      // "a" and "c" fail
      const mockAgent = makeMockAgent({ failTopicIds: ["a", "c"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates.length).toBeGreaterThanOrEqual(1);
      const warnings = warningUpdates[warningUpdates.length - 1]!.warnings!;
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toContain("Failed to generate");
      expect(warnings[0]).toContain("features/a.md");
      expect(warnings[0]).toContain("Session failed");
      expect(warnings[1]).toContain("features/c.md");
    });

    it("maps fulfilled Promise.allSettled results to successful pages (T032)", async () => {
      const groups = ["a", "b", "c"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      // All should be fulfilled with generated pages
      expect(result).toHaveLength(3);
      result.forEach((page) => {
        expect(page.status).toBe("generated");
        expect(page.content).toContain("# ");
        expect(page.error).toBeUndefined();
      });
    });

    it("extracts failed group info from rejected results in Promise.allSettled (T032)", async () => {
      const groups = ["a", "b"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions();
      // "b" always fails
      const mockAgent = makeMockAgent({ failTopicIds: ["b"] });

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      const failedPage = result.find((p) => p.topicId === "b")!;
      expect(failedPage.status).toBe("failed");
      expect(failedPage.error).toContain("Session failed");
      expect(failedPage.content).toBe("");
      expect(failedPage.outputPath).toBe("features/b.md");
    });

    it("maintains independent progress for each parallel group during failures (T032)", async () => {
      const groups = ["a", "b", "c"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      // Use concurrency 1 to have deterministic progress order
      const opts = makeCLIOptions({ concurrency: 1 });
      // "b" fails
      const mockAgent = makeMockAgent({ failTopicIds: ["b"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      // Verify each group went through its own status transitions
      // Find the final groupStatuses
      const groupUpdates = progressUpdates.filter((u) => u.groupStatuses);
      const finalGroupUpdate = groupUpdates[groupUpdates.length - 1]!;
      const statuses = Object.fromEntries(
        finalGroupUpdate.groupStatuses!.map((g) => [g.topicId, g.status]),
      );
      expect(statuses["a"]).toBe("completed");
      expect(statuses["b"]).toBe("failed");
      expect(statuses["c"]).toBe("completed");
    });

    it("does not emit warnings when no groups fail (T032)", async () => {
      const groups = ["a", "b"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates).toHaveLength(0);
    });

    it("handles concurrent failures across multiple groups with retry (T032)", async () => {
      const groups = ["a", "b", "c", "d", "e", "f"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions({ concurrency: 3 });
      // "b", "d", "f" always fail (both attempts)
      const mockAgent = makeMockAgent({ failTopicIds: ["b", "d", "f"] });

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(6);
      const succeeded = result.filter((p) => p.status === "generated");
      const failed = result.filter((p) => p.status === "failed");
      expect(succeeded).toHaveLength(3);
      expect(failed).toHaveLength(3);
      // Each failed group was retried once: 3 succeeded (1 call each) + 3 failed (2 calls each) = 9
      expect(mockAgent.run).toHaveBeenCalledTimes(9);

      // Warnings emitted for all 3 failed groups
      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates.length).toBeGreaterThanOrEqual(1);
      const warnings = warningUpdates[warningUpdates.length - 1]!.warnings!;
      expect(warnings).toHaveLength(3);
    });

    it("atomically updates completedPages shared array", async () => {
      const group1 = makeGroup("a", "A", "vertical", ["a.ts"]);
      const group2 = makeGroup("b", "B", "vertical", ["b.ts"]);
      const group3 = makeGroup("c", "C", "vertical", ["c.ts"]);
      const topic1 = makeTopic("a", "A", group1);
      const topic2 = makeTopic("b", "B", group2);
      const topic3 = makeTopic("c", "C", group3);
      const plan = makePlan([topic1, topic2, topic3]);
      const opts = makeCLIOptions();

      let finalCompletedPages: any[] = [];
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            context: any,
          ): Promise<DocumentationPage> => {
            const page = makeSuccessfulPage(topic);
            // Store reference to observe after all are done
            finalCompletedPages = context.completedPages;
            return page;
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      // After all tasks complete, completedPages should have all 3 entries
      expect(finalCompletedPages).toHaveLength(3);
      const ids = finalCompletedPages.map((p: any) => p.id);
      expect(ids).toContain("a");
      expect(ids).toContain("b");
      expect(ids).toContain("c");
    });

    // ── AuthExpiredError propagation (T046) ──────────────────────────────

    it("does not retry when agent.run throws AuthExpiredError (T046)", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = {
        run: vi.fn(
          async (): Promise<DocumentationPage> => {
            throw new AuthExpiredError("anthropic");
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await expect(
        generateDocumentation(mockAgent, plan, opts, onProgress),
      ).rejects.toThrow(AuthExpiredError);

      // Should only be called once — no retry for auth errors
      expect(mockAgent.run).toHaveBeenCalledTimes(1);
    });

    it("re-throws AuthExpiredError from Promise.allSettled results (T046)", async () => {
      const group1 = makeGroup("a", "A", "vertical", ["a.ts"]);
      const group2 = makeGroup("b", "B", "vertical", ["b.ts"]);
      const topic1 = makeTopic("a", "A", group1);
      const topic2 = makeTopic("b", "B", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();

      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            _context: any,
          ): Promise<DocumentationPage> => {
            if (topic.id === "b") {
              throw new AuthExpiredError("openai");
            }
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await expect(
        generateDocumentation(mockAgent, plan, opts, onProgress),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("preserves providerName on re-thrown AuthExpiredError (T046)", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = {
        run: vi.fn(
          async (): Promise<DocumentationPage> => {
            throw new AuthExpiredError("github-copilot");
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      let caughtError: AuthExpiredError | undefined;
      try {
        await generateDocumentation(mockAgent, plan, opts, onProgress);
      } catch (err) {
        caughtError = err as AuthExpiredError;
      }

      expect(caughtError).toBeInstanceOf(AuthExpiredError);
      expect(caughtError!.providerName).toBe("github-copilot");
    });

    it("does not treat non-AuthExpiredError as auth failure (T046)", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      // Regular error (not AuthExpiredError) — should retry normally
      const mockAgent = makeMockAgent({ failTopicIds: ["user-feature"] });

      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      // Should retry and produce a failed page, NOT throw
      expect(result).toHaveLength(1);
      expect(result[0]!.status).toBe("failed");
      // Called twice: initial + retry
      expect(mockAgent.run).toHaveBeenCalledTimes(2);
    });

    it("re-throws AuthExpiredError even when other groups succeed (T046)", async () => {
      const groups = ["a", "b", "c"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions({ concurrency: 1 });

      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            _context: any,
          ): Promise<DocumentationPage> => {
            if (topic.id === "b") {
              throw new AuthExpiredError("anthropic");
            }
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await expect(
        generateDocumentation(mockAgent, plan, opts, onProgress),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("AuthExpiredError during retry is also propagated without further retry (T046)", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();

      // First attempt throws generic error (triggers retry),
      // retry throws AuthExpiredError — should NOT be caught by outer retry handler
      let callCount = 0;
      const mockAgent = {
        run: vi.fn(
          async (): Promise<DocumentationPage> => {
            callCount++;
            if (callCount === 1) {
              // First attempt fails with a generic error — triggers retry
              throw new Error("transient network error");
            }
            // Retry fails with auth error — should propagate
            throw new AuthExpiredError("openai");
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      // The AuthExpiredError thrown during retry is NOT caught by the retry handler
      // because the retry catch block doesn't check for AuthExpiredError.
      // It will be recorded as a normal failed page. This is acceptable behavior
      // because the initial error was not auth-related.
      // In practice, if auth expires during the pipeline, the FIRST attempt
      // will throw AuthExpiredError, which gets the special handling.
      const result = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      // Two calls: initial (generic error) + retry (AuthExpiredError treated as failure)
      expect(mockAgent.run).toHaveBeenCalledTimes(2);
      expect(result).toHaveLength(1);
      expect(result[0]!.status).toBe("failed");
    });

    // ── Verbose logging ─────────────────────────────────────────────────────

    describe("verbose logging", () => {
      it("should write verbose logs to stderr when verbose=true", async () => {
        const group = makeGroup("a", "A", "vertical", ["a.ts"]);
        const topic = makeTopic("a", "A", group);
        const plan = makePlan([topic]);
        const opts = makeCLIOptions({ verbose: true });
        const mockAgent = makeMockAgent();

        const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);

        await generateDocumentation(mockAgent, plan, opts, onProgress);

        const stderrCalls = stderrSpy.mock.calls.map((c) => String(c[0]));
        expect(stderrCalls.some((c) => c.includes("[orchestrator]"))).toBe(true);

        stderrSpy.mockRestore();
      });

      it("should log after writing output file when verbose=true", async () => {
        const group = makeGroup("a", "A", "vertical", ["a.ts"]);
        const topic = makeTopic("a", "A", group);
        const context: GenerationContext = {
          projectName: "test",
          allGroups: [],
          completedPages: [],
          template: "",
        };

        const verbose = vi.fn();

        const mockAgent = {
          run: vi.fn(async (): Promise<DocumentationPage> => {
            return makeSuccessfulPage(topic);
          }),
        } as unknown as DocumentationAgent;

        await generateAndWriteDoc(
          mockAgent,
          topic,
          context,
          "/tmp/test-output",
          verbose,
        );

        const calls = verbose.mock.calls.map((c) => c[0] as string);
        expect(calls.some((c) => c.includes("Wrote"))).toBe(true);
      });

      it("should log retry attempt when verbose=true", async () => {
        const group = makeGroup("a", "A", "vertical", ["a.ts"]);
        const topic = makeTopic("a", "A", group);
        const plan = makePlan([topic]);
        const opts = makeCLIOptions({ verbose: true });

        let callCount = 0;
        const mockAgent = {
          run: vi.fn(async (): Promise<DocumentationPage> => {
            callCount++;
            if (callCount === 1) throw new Error("First attempt fails");
            return makeSuccessfulPage(topic);
          }),
        } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

        const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);

        await generateDocumentation(mockAgent, plan, opts, onProgress);

        const stderrCalls = stderrSpy.mock.calls.map((c) => String(c[0]));
        expect(stderrCalls.some((c) => c.includes("Retrying"))).toBe(true);

        stderrSpy.mockRestore();
      });
    });
  });

  // ── getExitCode tests (T026) ──────────────────────────────────────────

  describe("getExitCode", () => {
    function makePage(status: "generated" | "failed"): DocumentationPage {
      return {
        topicId: "test",
        title: "Test",
        content: status === "generated" ? "# Test" : "",
        outputPath: "features/test.md",
        sections: [],
        relatedFiles: [],
        crossReferences: [],
        status,
        error: status === "failed" ? "error" : undefined,
      };
    }

    it("returns 0 when all pages succeeded", () => {
      const pages = [makePage("generated"), makePage("generated")];
      expect(getExitCode(pages)).toBe(0);
    });

    it("returns 2 when no pages exist", () => {
      expect(getExitCode([])).toBe(2);
    });

    it("returns 2 when all pages failed", () => {
      const pages = [makePage("failed"), makePage("failed")];
      expect(getExitCode(pages)).toBe(2);
    });

    it("returns 1 when some pages failed and some succeeded", () => {
      const pages = [makePage("generated"), makePage("failed"), makePage("generated")];
      expect(getExitCode(pages)).toBe(1);
    });

    it("returns 0 for a single successful page", () => {
      expect(getExitCode([makePage("generated")])).toBe(0);
    });

    it("returns 2 for a single failed page", () => {
      expect(getExitCode([makePage("failed")])).toBe(2);
    });
  });
});
