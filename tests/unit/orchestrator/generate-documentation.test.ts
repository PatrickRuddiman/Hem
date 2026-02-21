import { describe, it, expect, vi, beforeEach } from "vitest";
import { generateDocumentation } from "../../../src/orchestrator.js";
import type { FileGroup, GenerationContext } from "../../../src/types.js";
import type { DocumentationAgent } from "../../../src/agents/documentation-agent.js";
import {
  makeGroup,
  makeCLIOptions,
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

    it("returns an empty array when groups is empty", async () => {
      const groups: FileGroup[] = [];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toEqual([]);
      expect(mockAgent.run).not.toHaveBeenCalled();
    });

    it("processes a single group successfully", async () => {
      const group = makeGroup("user-feature", "User Feature", "vertical", ["user/index.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(1);
      expect(results[0]!.groupId).toBe("user-feature");
      expect(results[0]!.status).toBe("generated");
      expect(mockAgent.run).toHaveBeenCalledOnce();
    });

    it("processes multiple groups in parallel", async () => {
      const group1 = makeGroup("user-feature", "User Feature", "vertical", ["user/index.ts"]);
      const group2 = makeGroup("order-feature", "Order Feature", "vertical", ["order/index.ts"]);
      const group3 = makeGroup("controllers-layer", "Controllers", "horizontal", ["user.controller.ts"]);
      const groups = [group1, group2, group3];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(3);
      expect(mockAgent.run).toHaveBeenCalledTimes(3);
      const processedIds = mockAgent.run.mock.calls.map((c: any[]) => c[0].id);
      expect(processedIds).toContain("user-feature");
      expect(processedIds).toContain("order-feature");
      expect(processedIds).toContain("controllers-layer");
    });

    it("passes the group to each agent.run call", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      expect(mockAgent.run.mock.calls[0]![0]).toBe(group);
    });

    // ── GenerationContext construction ──────────────────────────────────

    it("derives projectName from the source path basename when name is not set", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions({ source: "/home/dev/my-project/src" });
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const context = mockAgent.run.mock.calls[0]![1];
      expect(context.projectName).toBe("src");
    });

    it("uses options.name as projectName when provided", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions({ source: "/home/dev/my-project/src", name: "my-project" });
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const context = mockAgent.run.mock.calls[0]![1];
      expect(context.projectName).toBe("my-project");
    });

    it("populates allGroups from the groups array", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const context = mockAgent.run.mock.calls[0]![1];
      expect(context.allGroups).toHaveLength(2);
      expect(context.allGroups[0].id).toBe("user-feature");
      expect(context.allGroups[1].id).toBe("order-feature");
    });

    it("includes destinationPath in context", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions({ destination: "/project/docs" });
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const context = mockAgent.run.mock.calls[0]![1];
      expect(context.destinationPath).toContain("project/docs");
    });

    // ── Progress updates ────────────────────────────────────────────────

    it("emits initial progress with phase 'generation'", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      expect(progressUpdates[0]).toMatchObject({
        phase: "generation",
        completedSessions: 0,
        failedSessions: 0,
      });
    });

    it("emits 'generating' status before calling agent.run", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const generatingUpdate = progressUpdates.find((u) =>
        u.groupStatuses?.some((g) => g.status === "generating"),
      );
      expect(generatingUpdate).toBeDefined();
    });

    it("emits 'completed' status after successful generation", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const lastUpdate = progressUpdates[progressUpdates.length - 1]!;
      expect(lastUpdate.groupStatuses).toBeDefined();
      expect(lastUpdate.groupStatuses![0]!.status).toBe("completed");
      expect(lastUpdate.completedSessions).toBe(1);
      expect(lastUpdate.failedSessions).toBe(0);
    });

    it("tracks progress for multiple groups with correct session counts", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const lastUpdate = progressUpdates[progressUpdates.length - 1]!;
      expect(lastUpdate.completedSessions).toBe(2);
      expect(lastUpdate.failedSessions).toBe(0);
    });

    // ── Error handling (with retry — T026) ────────────────────────────────

    it("handles session failure gracefully after retry and continues", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failGroupIds: ["user-feature"] });

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(2);
      expect(results[0]!.status).toBe("failed");
      expect(results[0]!.error).toContain("user-feature");
      expect(results[1]!.status).toBe("generated");
      expect(mockAgent.run).toHaveBeenCalledTimes(3);
    });

    it("retries once before marking as failed", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failGroupIds: ["user-feature"] });

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      expect(mockAgent.run).toHaveBeenCalledTimes(2);
    });

    it("succeeds on retry when first attempt fails", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();

      let callCount = 0;
      const mockAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _context: GenerationContext,
          ): Promise<void> => {
            callCount++;
            if (callCount === 1) {
              throw new Error("transient failure");
            }
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(1);
      expect(results[0]!.status).toBe("generated");
      expect(mockAgent.run).toHaveBeenCalledTimes(2);
    });

    it("emits 'generating' progress before retry attempt", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failGroupIds: ["user-feature"] });

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const generatingUpdates = progressUpdates.filter(
        (u) => u.groupStatuses?.some((g) => g.status === "generating"),
      );
      expect(generatingUpdates.length).toBeGreaterThanOrEqual(2);
    });

    it("tracks failedSessions correctly in progress after retry fails", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failGroupIds: ["user-feature"] });

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const sessionCountUpdates = progressUpdates.filter(
        (u) => u.completedSessions !== undefined || u.failedSessions !== undefined,
      );
      const lastSessionUpdate = sessionCountUpdates[sessionCountUpdates.length - 1]!;
      expect(lastSessionUpdate.completedSessions).toBe(1);
      expect(lastSessionUpdate.failedSessions).toBe(1);
    });

    it("emits 'failed' status in group statuses after retry fails", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failGroupIds: ["user-feature"] });

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const groupUpdates = progressUpdates.filter((u) => u.groupStatuses);
      const lastGroupUpdate = groupUpdates[groupUpdates.length - 1]!;
      expect(lastGroupUpdate.groupStatuses![0]!.status).toBe("failed");
    });

    it("handles all groups failing after retry", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({
        failGroupIds: ["user-feature", "order-feature"],
      });

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(2);
      expect(results.every((r) => r.status === "failed")).toBe(true);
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
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = {
        run: vi.fn().mockRejectedValue("string error"),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results[0]!.status).toBe("failed");
      expect(results[0]!.error).toBe("string error");
      expect(mockAgent.run).toHaveBeenCalledTimes(2);
    });

    // ── Warnings emission (T026) ──────────────────────────────────────────

    it("emits warnings for failed groups after all processing", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failGroupIds: ["user-feature"] });

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates.length).toBeGreaterThanOrEqual(1);
      const lastWarningUpdate = warningUpdates[warningUpdates.length - 1]!;
      expect(lastWarningUpdate.warnings).toHaveLength(1);
      expect(lastWarningUpdate.warnings![0]).toContain("Failed to generate");
      expect(lastWarningUpdate.warnings![0]).toContain("user-feature");
    });

    it("emits warnings with error messages for each failed group", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({
        failGroupIds: ["user-feature", "order-feature"],
      });

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates.length).toBeGreaterThanOrEqual(1);
      const lastWarningUpdate = warningUpdates[warningUpdates.length - 1]!;
      expect(lastWarningUpdate.warnings).toHaveLength(2);
      expect(lastWarningUpdate.warnings![0]).toContain("user-feature");
      expect(lastWarningUpdate.warnings![1]).toContain("order-feature");
    });

    it("does not emit warnings when all groups succeed", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates).toHaveLength(0);
    });

    // ── Group status initialization ─────────────────────────────────────

    it("initializes all group statuses as 'queued'", async () => {
      const group1 = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order-feature", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const initial = progressUpdates[0]!;
      expect(initial.groupStatuses).toBeDefined();
      expect(initial.groupStatuses!.every((g) => g.status === "queued")).toBe(true);
    });

    it("sets correct groupId and label in group statuses", async () => {
      const group = makeGroup("user-feature", "User Feature", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const initial = progressUpdates[0]!;
      expect(initial.groupStatuses![0]!.groupId).toBe("user-feature");
      expect(initial.groupStatuses![0]!.label).toBe("User Feature");
    });

    // ── Return value structure ──────────────────────────────────────────

    it("returns results with correct groupId and status", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results[0]!.groupId).toBe("user-feature");
      expect(results[0]!.status).toBe("generated");
    });

    it("returns results in the same order as input groups", async () => {
      const group1 = makeGroup("alpha", "Alpha", "vertical", ["alpha.ts"]);
      const group2 = makeGroup("beta", "Beta", "vertical", ["beta.ts"]);
      const group3 = makeGroup("gamma", "Gamma", "vertical", ["gamma.ts"]);
      const groups = [group1, group2, group3];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results.map((r) => r.groupId)).toEqual(["alpha", "beta", "gamma"]);
    });
  });
});
