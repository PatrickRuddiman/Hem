import { describe, it, expect, vi, beforeEach } from "vitest";
import { generateDocumentation } from "../../../src/orchestrator.js";
import type { DocumentationPage, PlannedTopic } from "../../../src/types.js";
import type { DocumentationAgent } from "../../../src/agents/documentation-agent.js";
import {
  makeGroup,
  makeTopic,
  makePlan,
  makeCLIOptions,
  makeSuccessfulPage,
  makeMockAgent,
  type ProgressState,
} from "./_fixtures.js";

// Mock fs/promises for generateDocumentation tests
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("file content"),
}));

describe("orchestrator", () => {
  describe("generateDocumentation", () => {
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

      const { pages: result } = await generateDocumentation(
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

      const { pages: result } = await generateDocumentation(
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

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(3);
      expect(mockAgent.run).toHaveBeenCalledTimes(3);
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
      const opts = makeCLIOptions({ concurrency: 1 });

      const snapshots: Array<Array<{ id: string; title: string; path: string }>> = [];
      const mockAgent = {
        run: vi.fn(
          async (
            topic: PlannedTopic,
            context: any,
          ): Promise<DocumentationPage> => {
            snapshots.push([...context.completedPages]);
            return makeSuccessfulPage(topic);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(snapshots[0]).toHaveLength(0);
      expect(snapshots[1]).toHaveLength(1);
      expect(snapshots[1]![0]!.id).toBe("user-feature");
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
      const mockAgent = makeMockAgent({ failTopicIds: ["user-feature"] });

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(2);
      expect(result[0]!.status).toBe("failed");
      expect(result[0]!.error).toContain("user-feature");
      expect(result[0]!.content).toBe("");
      expect(result[1]!.status).toBe("generated");
      expect(mockAgent.run).toHaveBeenCalledTimes(3);
    });

    it("retries once before marking as failed", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failTopicIds: ["user-feature"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      expect(mockAgent.run).toHaveBeenCalledTimes(2);
    });

    it("succeeds on retry when first attempt fails", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions();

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

      const { pages: result } = await generateDocumentation(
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

      const generatingUpdates = progressUpdates.filter(
        (u) => u.groupStatuses?.some((g) => g.status === "generating"),
      );
      expect(generatingUpdates.length).toBeGreaterThanOrEqual(2);
    });

    it("writes output on successful retry", async () => {
      const { writeFile: mockWriteFile } = await import("node:fs/promises");
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User", group);
      const plan = makePlan([topic]);
      const opts = makeCLIOptions({ destination: "/project/docs" });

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
      const opts = makeCLIOptions({ concurrency: 1 });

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

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(2);
      expect(result.every((p) => p.status === "failed")).toBe(true);
      expect(mockAgent.run).toHaveBeenCalledTimes(4);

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

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result[0]!.status).toBe("failed");
      expect(result[0]!.error).toBe("string error");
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

      const { pages: result } = await generateDocumentation(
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

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result.map((p) => p.topicId)).toEqual(["alpha", "beta", "gamma"]);
    });

    // ── TSG topic generation ─────────────────────────────────────────────

    it("generates TSG topics from plan.tsgTopics alongside regular groups", async () => {
      const group = makeGroup("auth-feature", "Auth Feature", "vertical", ["auth.ts"]);
      const topic = makeTopic("auth-feature", "Auth Feature", group);

      // Create a TSG topic (level: "tsg", output in tsgs/ folder)
      const tsgGroup = makeGroup("tsg-auth-errors", "Auth Error TSG", "vertical", ["auth.ts"]);
      const tsgTopic: PlannedTopic = {
        id: "tsg-auth-errors",
        title: "Troubleshooting: Authentication Errors",
        group: tsgGroup,
        outputPath: "tsgs/auth-errors.md",
        level: "tsg",
        dependsOn: ["auth-feature"],
        tsgSymptoms: ["401 Unauthorized", "Token expired"],
      };

      const plan = makePlan([topic]);
      plan.tsgTopics = [tsgTopic];

      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      // Should have generated both the regular topic AND the TSG topic
      expect(result).toHaveLength(2);
      const topicIds = result.map((p) => p.topicId);
      expect(topicIds).toContain("auth-feature");
      expect(topicIds).toContain("tsg-auth-errors");
      expect(mockAgent.run).toHaveBeenCalledTimes(2);
    });

    it("handles empty tsgTopics array gracefully", async () => {
      const group = makeGroup("user-feature", "User Feature", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User Feature", group);
      const plan = makePlan([topic]);
      plan.tsgTopics = [];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(1);
      expect(result[0]!.topicId).toBe("user-feature");
    });

    it("handles undefined tsgTopics gracefully", async () => {
      const group = makeGroup("user-feature", "User Feature", "vertical", ["user.ts"]);
      const topic = makeTopic("user-feature", "User Feature", group);
      const plan = makePlan([topic]);
      // Simulate a plan without tsgTopics set (defensive coding test)
      (plan as any).tsgTopics = undefined;
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(1);
      expect(result[0]!.topicId).toBe("user-feature");
    });
  });
});
