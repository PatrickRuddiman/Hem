import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  generateDocumentation,
  LARGE_PROJECT_THRESHOLD,
} from "../../../src/orchestrator.js";
import type { FileGroup, GenerationContext } from "../../../src/types.js";
import type { DocumentationAgent } from "../../../src/agents/documentation-agent.js";
import type { ExplorationAgent } from "../../../src/agents/exploration-agent.js";
import {
  makeGroup,
  makeLargeGroup,
  makeCLIOptions,
  makeMockAgent,
  makeMockExplorationAgent,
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

  // ── Multi-agent documentation ───────────────────────────────────────
  describe("multi-agent documentation", () => {
    let progressUpdates: Array<Partial<ProgressState>>;
    let onProgress: (state: Partial<ProgressState>) => void;

    beforeEach(() => {
      vi.clearAllMocks();
      progressUpdates = [];
      onProgress = (state) => progressUpdates.push(state);
    });

    it("partitions large groups and calls agent multiple times", async () => {
      // Create groups whose total file count exceeds LARGE_PROJECT_THRESHOLD
      // Each group needs enough files for partitioning (>= MIN_FILES_PER_AGENT * 2 = 6)
      const group1 = makeLargeGroup("feature-a", "Feature A", 120);
      const group2 = makeLargeGroup("feature-b", "Feature B", 120);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      // Both groups should succeed
      expect(results).toHaveLength(2);
      expect(results.every((r) => r.status === "generated")).toBe(true);

      // Agent should be called more than 2 times (once per sub-group, not once per group)
      expect(mockAgent.run.mock.calls.length).toBeGreaterThan(2);
    });

    it("reports subAgentProgress in group statuses for large projects", async () => {
      const group = makeLargeGroup("feature-a", "Feature A", LARGE_PROJECT_THRESHOLD + 50);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      // Find progress updates that include subAgentProgress
      const subProgressUpdates = progressUpdates.filter(
        (u) => u.groupStatuses?.some((g) => g.subAgentProgress),
      );
      expect(subProgressUpdates.length).toBeGreaterThanOrEqual(1);

      // The final subAgentProgress should have completed === total
      const lastWithSubProgress = subProgressUpdates[subProgressUpdates.length - 1]!;
      const groupStatus = lastWithSubProgress.groupStatuses!.find(
        (g) => g.groupId === "feature-a",
      );
      expect(groupStatus).toBeDefined();
      expect(groupStatus!.subAgentProgress).toBeDefined();
      expect(groupStatus!.subAgentProgress!.completed).toBe(
        groupStatus!.subAgentProgress!.total,
      );
      expect(groupStatus!.subAgentProgress!.total).toBeGreaterThan(1);
    });

    it("does not use multi-agent path below threshold", async () => {
      // Total files below LARGE_PROJECT_THRESHOLD
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      // Should call agent exactly once per group (no partitioning)
      expect(mockAgent.run).toHaveBeenCalledTimes(2);

      // No subAgentProgress should be present
      const subProgressUpdates = progressUpdates.filter(
        (u) => u.groupStatuses?.some((g) => g.subAgentProgress),
      );
      expect(subProgressUpdates).toHaveLength(0);
    });

    it("handles partial sub-agent failures gracefully", async () => {
      // Two groups totalling > threshold
      const group1 = makeLargeGroup("feature-a", "Feature A", 120);
      const group2 = makeLargeGroup("feature-b", "Feature B", 120);
      const groups = [group1, group2];
      const opts = makeCLIOptions();

      // Make agent fail for specific sub-group IDs
      let callCount = 0;
      const mockAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _context: GenerationContext,
          ): Promise<void> => {
            callCount++;
            // Fail the first sub-agent call (both attempts) for feature-a
            if (group.id === "feature-a:sub-1") {
              throw new Error(`Sub-agent failed for "${group.id}"`);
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

      // Both groups should still succeed since not ALL sub-agents failed
      expect(results).toHaveLength(2);
      expect(results.every((r) => r.status === "generated")).toBe(true);
    });

    it("marks group as failed when all sub-agents fail", async () => {
      // Single group exceeding threshold
      const group = makeLargeGroup("feature-a", "Feature A", LARGE_PROJECT_THRESHOLD + 50);
      const groups = [group];
      const opts = makeCLIOptions();

      // Make agent always fail
      const mockAgent = {
        run: vi.fn().mockRejectedValue(new Error("always fails")),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(1);
      expect(results[0]!.status).toBe("failed");
      expect(results[0]!.error).toContain("All");
      expect(results[0]!.error).toContain("sub-agents failed");

      // Check group status was marked as failed
      const groupUpdates = progressUpdates.filter((u) => u.groupStatuses);
      const lastGroupUpdate = groupUpdates[groupUpdates.length - 1]!;
      expect(lastGroupUpdate.groupStatuses![0]!.status).toBe("failed");
    });

    it("multi-agent doc respects exploration gate (streaming pattern)", async () => {
      // Create large groups to trigger multi-agent doc path
      const group1 = makeLargeGroup("feature-a", "Feature A", 120);
      const group2 = makeLargeGroup("feature-b", "Feature B", 120);
      const groups = [group1, group2];
      const opts = makeCLIOptions();

      // Track the order of exploration and doc agent calls
      const callOrder: string[] = [];

      const mockExplorationAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _sourceRoot: string,
            _allGroups: Array<{ id: string; label: string; files: string[] }>,
          ) => {
            callOrder.push(`explore:${group.id}`);
            // Add a small delay to simulate real exploration work
            await new Promise((resolve) => setTimeout(resolve, 10));
            return {
              groupId: group.id,
              questions: [],
              integrations: [],
              complexitySignals: [],
              crossGroupDependencies: [],
              styleGuides: [],
              summary: `Exploration findings for ${group.id}`,
            };
          },
        ),
      } as unknown as ExplorationAgent & { run: ReturnType<typeof vi.fn> };

      const mockDocAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _context: GenerationContext,
          ): Promise<void> => {
            callOrder.push(`doc:${group.id}`);
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(
        mockDocAgent,
        groups,
        opts,
        onProgress,
        mockExplorationAgent,
      );

      // Doc agents should have been called (sub-agents of the groups)
      expect(mockDocAgent.run).toHaveBeenCalled();

      // All exploration calls should come before their group's doc agent calls
      // (the gate ensures doc waits for exploration)
      // Note: multi-agent exploration creates sub-groups like "feature-a:sub-1",
      // and mergeExplorationFindings resolves the gate for the original group ID
      // only after all sub-agents complete. So the last exploration sub-agent
      // call for a group must come before any doc call for that group.
      for (const group of groups) {
        // Find ALL exploration calls for this group (including sub-groups)
        const exploreIdxes = callOrder
          .map((c, idx) => (c.startsWith(`explore:${group.id}`) ? idx : -1))
          .filter((idx) => idx >= 0);
        const docIdxes = callOrder
          .map((c, idx) => (c.startsWith(`doc:${group.id}`) ? idx : -1))
          .filter((idx) => idx >= 0);

        // At least one exploration call should exist for this group
        expect(exploreIdxes.length).toBeGreaterThan(0);

        // The last exploration call for this group
        const lastExploreIdx = Math.max(...exploreIdxes);

        // all doc agent calls for this group should come after the last exploration
        for (const docIdx of docIdxes) {
          expect(docIdx).toBeGreaterThan(lastExploreIdx);
        }
      }
    });
  });
});
