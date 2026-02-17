import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createOrchestrator,
  generateDocumentation,
} from "../../src/orchestrator.js";
import type {
  CreateOpencodeFn,
  OrchestratorOptions,
} from "../../src/orchestrator.js";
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
import type { SessionClient } from "../../src/session.js";

// Mock fs/promises for generateDocumentation tests
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("file content"),
}));

/*
 * Tests for src/orchestrator.ts — OpenCode server lifecycle (T022)
 *
 * Verifies that:
 *   - createOrchestrator starts the OpenCode server with correct config
 *   - config.model is set to "providerID/modelID"
 *   - config.permission.edit is set to "allow"
 *   - config.permission.bash is set to "allow"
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

// ── Tests ────────────────────────────────────────────────────────────────

describe("orchestrator", () => {
  describe("createOrchestrator", () => {
    it("calls createOpencode with the correct model string", async () => {
      const factory = makeMockFactory();
      const model = makeModel({ providerID: "opencode", modelID: "gpt-5-nano" });
      const options = makeOptions();

      await createOrchestrator(model, options, factory);

      expect(factory).toHaveBeenCalledOnce();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.model).toBe("opencode/gpt-5-nano");
    });

    it("sets config.permission.edit to 'allow'", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions();

      await createOrchestrator(model, options, factory);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.permission.edit).toBe("allow");
    });

    it("sets config.permission.bash to 'allow'", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions();

      await createOrchestrator(model, options, factory);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.permission.bash).toBe("allow");
    });

    it("returns the SDK client from the factory result", async () => {
      const mockClient = { session: { create: vi.fn(), prompt: vi.fn() } };
      const factory = makeMockFactory({ client: mockClient });
      const model = makeModel();
      const options = makeOptions();

      const result = await createOrchestrator(model, options, factory);

      expect(result.client).toBe(mockClient);
    });

    it("returns a shutdown function that calls server.close()", async () => {
      const closeFn = vi.fn();
      const factory = makeMockFactory({
        server: { url: "http://localhost:12345", close: closeFn },
      });
      const model = makeModel();
      const options = makeOptions();

      const result = await createOrchestrator(model, options, factory);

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

      const result = await createOrchestrator(model, options, factory);

      await result.shutdown();
      await result.shutdown();
      expect(closeFn).toHaveBeenCalledTimes(2);
    });

    it("constructs model string from providerID and modelID", async () => {
      const factory = makeMockFactory();
      const model = makeModel({ providerID: "github-copilot", modelID: "claude-opus-4" });
      const options = makeOptions();

      await createOrchestrator(model, options, factory);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.model).toBe("github-copilot/claude-opus-4");
    });

    it("works with different destination paths", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions({ destinationPath: "/another/output/path" });

      const result = await createOrchestrator(model, options, factory);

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
          createOrchestrator(model, options, factory),
        ).rejects.toThrow("Failed to start OpenCode server: EADDRINUSE: port already in use");
      });

      it("includes Node.js version guidance in the error message", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("spawn ENOENT"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory),
        ).rejects.toThrow("Node.js version issue (requires 20+)");
      });

      it("includes network problem guidance in the error message", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("ECONNREFUSED"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory),
        ).rejects.toThrow("network problem");
      });

      it("handles non-Error thrown values", async () => {
        const factory = vi.fn().mockRejectedValue("string error") as unknown as CreateOpencodeFn;
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory),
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
          await createOrchestrator(model, options, factory);
        } catch (err) {
          caughtError = err as Error;
        }

        expect(caughtError).toBeDefined();
        expect(caughtError!.message).toContain("Failed to start OpenCode server");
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
     * Create a mock sessionFn that returns a predefined page for each topic.
     * Optionally makes specific topic IDs fail.
     */
    function makeMockSessionFn(options?: {
      failTopicIds?: string[];
    }) {
      return vi.fn(
        async (
          _client: SessionClient,
          topic: PlannedTopic,
          _context: any,
        ): Promise<DocumentationPage> => {
          if (options?.failTopicIds?.includes(topic.id)) {
            throw new Error(`Session failed for "${topic.id}"`);
          }
          return makeSuccessfulPage(topic);
        },
      );
    }

    const mockClient: SessionClient = {
      session: {
        create: vi.fn(),
        prompt: vi.fn(),
      },
    };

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
      const sessionFn = makeMockSessionFn();

      const result = await generateDocumentation(
        mockClient,
        plan,
        opts,
        onProgress,
        sessionFn,
      );

      expect(result).toEqual([]);
      expect(sessionFn).not.toHaveBeenCalled();
    });

    it("processes a single topic successfully", async () => {
      const group = makeGroup("user-feature", "User Feature", "vertical", ["user/index.ts"]);
      const topic = makeTopic("user-feature", "User Feature", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn();

      const result = await generateDocumentation(
        mockClient,
        plan,
        opts,
        onProgress,
        sessionFn,
      );

      expect(result).toHaveLength(1);
      expect(result[0]!.topicId).toBe("user-feature");
      expect(result[0]!.status).toBe("generated");
      expect(sessionFn).toHaveBeenCalledOnce();
    });

    it("processes multiple topics serially", async () => {
      const group1 = makeGroup("user-feature", "User Feature", "vertical", ["user/index.ts"]);
      const group2 = makeGroup("order-feature", "Order Feature", "vertical", ["order/index.ts"]);
      const group3 = makeGroup("controllers-layer", "Controllers", "horizontal", ["user.controller.ts"]);
      const topic1 = makeTopic("user-feature", "User Feature", group1);
      const topic2 = makeTopic("order-feature", "Order Feature", group2);
      const topic3 = makeTopic("controllers-layer", "Controllers", group3);
      const plan = makePlan([topic1, topic2, topic3]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn();

      const result = await generateDocumentation(
        mockClient,
        plan,
        opts,
        onProgress,
        sessionFn,
      );

      expect(result).toHaveLength(3);
      expect(sessionFn).toHaveBeenCalledTimes(3);
      // Verify serial ordering: first call gets topic1, second gets topic2, etc.
      expect(sessionFn.mock.calls[0]![1].id).toBe("user-feature");
      expect(sessionFn.mock.calls[1]![1].id).toBe("order-feature");
      expect(sessionFn.mock.calls[2]![1].id).toBe("controllers-layer");
    });

    it("passes the client to each session call", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

      expect(sessionFn.mock.calls[0]![0]).toBe(mockClient);
    });

    // ── GenerationContext construction ──────────────────────────────────

    it("derives projectName from the source path basename", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions({ source: "/home/dev/my-project/src" });
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

      const context = sessionFn.mock.calls[0]![2];
      expect(context.projectName).toBe("src");
    });

    it("populates allGroups from the plan", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

      const context = sessionFn.mock.calls[0]![2];
      expect(context.allGroups).toHaveLength(2);
      expect(context.allGroups[0].id).toBe("user-feature");
      expect(context.allGroups[1].id).toBe("order-feature");
    });

    it("includes the template from getPageTemplate()", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

      const context = sessionFn.mock.calls[0]![2];
      expect(context.template).toContain("{title}");
      expect(context.template).toContain("## Overview");
    });

    it("accumulates completedPages across serial iterations", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const group3 = makeGroup("product-feature", "Product", "vertical", ["product.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const topic3 = makeTopic("product-feature", "Product", group3);
      const plan = makePlan([topic1, topic2, topic3]);
      const opts = makeCLIOptions();

      // Capture completedPages snapshots at each call
      const snapshots: Array<Array<{ id: string; title: string; path: string }>> = [];
      const sessionFn = vi.fn(
        async (
          _client: SessionClient,
          topic: PlannedTopic,
          context: any,
        ): Promise<DocumentationPage> => {
          // Snapshot completedPages at call time
          snapshots.push([...context.completedPages]);
          return makeSuccessfulPage(topic);
        },
      );

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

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
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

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
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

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
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

      expect(progressUpdates[0]).toMatchObject({
        phase: "generation",
        completedSessions: 0,
        failedSessions: 0,
      });
    });

    it("emits 'generating' status before calling sessionFn", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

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
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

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
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

      const lastUpdate = progressUpdates[progressUpdates.length - 1]!;
      expect(lastUpdate.completedSessions).toBe(2);
      expect(lastUpdate.failedSessions).toBe(0);
    });

    // ── Error handling ──────────────────────────────────────────────────

    it("handles session failure gracefully and continues", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn({ failTopicIds: ["user-feature"] });

      const result = await generateDocumentation(
        mockClient,
        plan,
        opts,
        onProgress,
        sessionFn,
      );

      expect(result).toHaveLength(2);
      // First topic failed
      expect(result[0]!.status).toBe("failed");
      expect(result[0]!.error).toContain("user-feature");
      expect(result[0]!.content).toBe("");
      // Second topic succeeded
      expect(result[1]!.status).toBe("generated");
    });

    it("tracks failedSessions correctly in progress", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn({ failTopicIds: ["user-feature"] });

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

      const lastUpdate = progressUpdates[progressUpdates.length - 1]!;
      expect(lastUpdate.completedSessions).toBe(1);
      expect(lastUpdate.failedSessions).toBe(1);
    });

    it("emits 'failed' status in group statuses on error", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn({ failTopicIds: ["user-feature"] });

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

      const lastUpdate = progressUpdates[progressUpdates.length - 1]!;
      expect(lastUpdate.groupStatuses![0]!.status).toBe("failed");
    });

    it("does not add failed topics to completedPages context", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();

      // Capture completedPages at each call
      const snapshots: Array<Array<{ id: string; title: string; path: string }>> = [];
      const sessionFn = vi.fn(
        async (
          _client: SessionClient,
          topic: PlannedTopic,
          context: any,
        ): Promise<DocumentationPage> => {
          snapshots.push([...context.completedPages]);
          if (topic.id === "user-feature") {
            throw new Error(`Session failed for "${topic.id}"`);
          }
          return makeSuccessfulPage(topic);
        },
      );

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

      // The second call should have 0 completedPages (first one failed)
      expect(snapshots[1]).toHaveLength(0);
    });

    it("handles all topics failing", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn({
        failTopicIds: ["user-feature", "order-feature"],
      });

      const result = await generateDocumentation(
        mockClient,
        plan,
        opts,
        onProgress,
        sessionFn,
      );

      expect(result).toHaveLength(2);
      expect(result.every((p) => p.status === "failed")).toBe(true);

      const lastUpdate = progressUpdates[progressUpdates.length - 1]!;
      expect(lastUpdate.completedSessions).toBe(0);
      expect(lastUpdate.failedSessions).toBe(2);
    });

    it("handles non-Error thrown values in session", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const sessionFn = vi.fn().mockRejectedValue("string error");

      const result = await generateDocumentation(
        mockClient,
        plan,
        opts,
        onProgress,
        sessionFn,
      );

      expect(result[0]!.status).toBe("failed");
      expect(result[0]!.error).toBe("string error");
    });

    // ── Group status initialization ─────────────────────────────────────

    it("initializes all group statuses as 'queued'", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const topic1 = makeTopic("user-feature", "User", group1);
      const topic2 = makeTopic("order-feature", "Order", group2);
      const plan = makePlan([topic1, topic2]);
      const opts = makeCLIOptions();
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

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
      const sessionFn = makeMockSessionFn();

      await generateDocumentation(mockClient, plan, opts, onProgress, sessionFn);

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
      const sessionFn = makeMockSessionFn();

      const result = await generateDocumentation(
        mockClient,
        plan,
        opts,
        onProgress,
        sessionFn,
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
      const sessionFn = makeMockSessionFn();

      const result = await generateDocumentation(
        mockClient,
        plan,
        opts,
        onProgress,
        sessionFn,
      );

      expect(result.map((p) => p.topicId)).toEqual(["alpha", "beta", "gamma"]);
    });
  });
});
