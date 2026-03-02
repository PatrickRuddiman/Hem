import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  runExploration,
  computeAgentsPerGroup,
  partitionGroupFiles,
  mergeExplorationFindings,
  LARGE_PROJECT_THRESHOLD,
  MAX_EXPLORATION_AGENTS_PER_GROUP,
} from "../../../src/orchestrator.js";
import { AuthExpiredError } from "../../../src/auth.js";
import type { ExplorationFindings, ProgressState, GroupStatus } from "../../../src/types.js";
import {
  makeGroup,
  makeLargeGroup,
  makeCLIOptions,
  makeMockExplorationAgent,
  makeExplorationFindings,
} from "./_fixtures.js";

vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("file content"),
}));

describe("multi-agent exploration", () => {
  let progressUpdates: Array<Partial<ProgressState>>;
  let onProgress: (state: Partial<ProgressState>) => void;

  beforeEach(() => {
    vi.clearAllMocks();
    progressUpdates = [];
    onProgress = (state) => progressUpdates.push(state);
  });

  // ── computeAgentsPerGroup ──────────────────────────────────────────

  describe("computeAgentsPerGroup", () => {
    it("returns 1 below threshold", () => {
      expect(computeAgentsPerGroup(0)).toBe(1);
      expect(computeAgentsPerGroup(50)).toBe(1);
      expect(computeAgentsPerGroup(199)).toBe(1);
    });

    it("returns 4 at threshold", () => {
      expect(computeAgentsPerGroup(LARGE_PROJECT_THRESHOLD)).toBe(4);
    });

    it("scales between 4 and MAX for intermediate values", () => {
      // ratio = 300/200 = 1.5, round(4 * 1.5) = 6
      expect(computeAgentsPerGroup(300)).toBe(6);
    });

    it("caps at MAX_EXPLORATION_AGENTS_PER_GROUP", () => {
      expect(computeAgentsPerGroup(400)).toBe(MAX_EXPLORATION_AGENTS_PER_GROUP);
      expect(computeAgentsPerGroup(1000)).toBe(MAX_EXPLORATION_AGENTS_PER_GROUP);
      expect(computeAgentsPerGroup(5000)).toBe(MAX_EXPLORATION_AGENTS_PER_GROUP);
    });
  });

  // ── partitionGroupFiles ────────────────────────────────────────────

  describe("partitionGroupFiles", () => {
    it("returns original group when agentCount is 1", () => {
      const group = makeGroup("test", "Test", "vertical", ["a.ts", "b.ts", "c.ts"]);
      const result = partitionGroupFiles(group, 1);
      expect(result).toHaveLength(1);
      expect(result[0]).toBe(group);
    });

    it("returns original group when files < MIN_FILES_PER_AGENT * 2", () => {
      // Only 5 files, MIN_FILES_PER_AGENT * 2 = 6
      const group = makeGroup("test", "Test", "vertical", [
        "a.ts", "b.ts", "c.ts", "d.ts", "e.ts",
      ]);
      const result = partitionGroupFiles(group, 4);
      expect(result).toHaveLength(1);
      expect(result[0]).toBe(group);
    });

    it("splits files across sub-groups with round-robin", () => {
      const group = makeGroup("test", "Test", "vertical", [
        "a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts", "h.ts", "i.ts",
      ]);
      const result = partitionGroupFiles(group, 3);
      expect(result).toHaveLength(3);

      // Each sub-group should have 3 files (9 / 3 = 3 each via round-robin)
      expect(result[0]!.files).toHaveLength(3);
      expect(result[1]!.files).toHaveLength(3);
      expect(result[2]!.files).toHaveLength(3);
    });

    it("uses correct sub-group IDs and labels", () => {
      const group = makeGroup("mygroup", "My Group", "vertical", [
        "a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts",
      ]);
      const result = partitionGroupFiles(group, 2);
      expect(result).toHaveLength(2);
      expect(result[0]!.id).toBe("mygroup:sub-1");
      expect(result[0]!.label).toBe("My Group (part 1/2)");
      expect(result[1]!.id).toBe("mygroup:sub-2");
      expect(result[1]!.label).toBe("My Group (part 2/2)");
    });

    it("preserves all files without loss or duplication", () => {
      const filePaths = Array.from({ length: 20 }, (_, i) => `file-${i}.ts`);
      const group = makeGroup("test", "Test", "vertical", filePaths);
      const result = partitionGroupFiles(group, 4);

      const allFiles = result.flatMap((g) => g.files.map((f) => f.path));
      // All files accounted for
      expect(allFiles).toHaveLength(20);
      // No duplicates
      expect(new Set(allFiles).size).toBe(20);
    });

    it("sorts files by path before assignment for determinism", () => {
      const group = makeGroup("test", "Test", "vertical", [
        "z.ts", "a.ts", "m.ts", "b.ts", "y.ts", "c.ts",
      ]);
      const result = partitionGroupFiles(group, 2);

      // Files sorted: a.ts, b.ts, c.ts, m.ts, y.ts, z.ts
      // Round-robin: sub-1 gets [a.ts, c.ts, y.ts], sub-2 gets [b.ts, m.ts, z.ts]
      expect(result[0]!.files.map((f) => f.path)).toEqual(["a.ts", "c.ts", "y.ts"]);
      expect(result[1]!.files.map((f) => f.path)).toEqual(["b.ts", "m.ts", "z.ts"]);
    });

    it("limits effective agents based on MIN_FILES_PER_AGENT", () => {
      // 7 files with agentCount=4 → floor(7/3) = 2 effective agents
      const group = makeGroup("test", "Test", "vertical", [
        "a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts",
      ]);
      const result = partitionGroupFiles(group, 4);
      expect(result).toHaveLength(2);
    });
  });

  // ── mergeExplorationFindings ───────────────────────────────────────

  describe("mergeExplorationFindings", () => {
    it("returns empty findings for empty input", () => {
      const result = mergeExplorationFindings("test-group", []);
      expect(result.groupId).toBe("test-group");
      expect(result.questions).toEqual([]);
      expect(result.integrations).toEqual([]);
      expect(result.complexitySignals).toEqual([]);
      expect(result.crossGroupDependencies).toEqual([]);
      expect(result.styleGuides).toEqual([]);
      expect(result.summary).toBe("");
    });

    it("returns single finding with updated groupId for single-element array", () => {
      const findings = makeExplorationFindings("sub-1");
      const result = mergeExplorationFindings("original-group", [findings]);
      expect(result.groupId).toBe("original-group");
      expect(result.questions).toEqual(findings.questions);
      expect(result.integrations).toEqual(findings.integrations);
    });

    it("deduplicates questions by question text", () => {
      const f1: ExplorationFindings = {
        groupId: "sub-1",
        questions: [
          { question: "How does it work?", context: "ctx1", category: "conceptual" },
          { question: "Is it fast?", context: "ctx2", category: "operational" },
        ],
        integrations: [],
        complexitySignals: [],
        crossGroupDependencies: [],
        styleGuides: [],
        summary: "Summary A",
      };
      const f2: ExplorationFindings = {
        groupId: "sub-2",
        questions: [
          { question: "How does it work?", context: "ctx3", category: "conceptual" },
          { question: "Is it secure?", context: "ctx4", category: "operational" },
        ],
        integrations: [],
        complexitySignals: [],
        crossGroupDependencies: [],
        styleGuides: [],
        summary: "Summary B",
      };

      const result = mergeExplorationFindings("group", [f1, f2]);
      expect(result.questions).toHaveLength(3); // "How does it work?" deduped
      const questionTexts = result.questions.map((q) => q.question);
      expect(questionTexts).toContain("How does it work?");
      expect(questionTexts).toContain("Is it fast?");
      expect(questionTexts).toContain("Is it secure?");
    });

    it("deduplicates integrations by name, merging locations and questions", () => {
      const f1: ExplorationFindings = {
        groupId: "sub-1",
        questions: [],
        integrations: [
          {
            name: "PostgreSQL",
            type: "database",
            sourceLocations: ["db/conn.ts"],
            operationalQuestions: ["How to connect?"],
          },
        ],
        complexitySignals: [],
        crossGroupDependencies: [],
        styleGuides: [],
        summary: "",
      };
      const f2: ExplorationFindings = {
        groupId: "sub-2",
        questions: [],
        integrations: [
          {
            name: "PostgreSQL",
            type: "database",
            sourceLocations: ["db/queries.ts"],
            operationalQuestions: ["How to troubleshoot?"],
          },
          {
            name: "Redis",
            type: "database",
            sourceLocations: ["cache/redis.ts"],
            operationalQuestions: ["How to flush?"],
          },
        ],
        complexitySignals: [],
        crossGroupDependencies: [],
        styleGuides: [],
        summary: "",
      };

      const result = mergeExplorationFindings("group", [f1, f2]);
      expect(result.integrations).toHaveLength(2); // PostgreSQL merged, Redis separate

      const pg = result.integrations.find((i) => i.name === "PostgreSQL")!;
      expect(pg.sourceLocations).toContain("db/conn.ts");
      expect(pg.sourceLocations).toContain("db/queries.ts");
      expect(pg.operationalQuestions).toContain("How to connect?");
      expect(pg.operationalQuestions).toContain("How to troubleshoot?");

      const redis = result.integrations.find((i) => i.name === "Redis")!;
      expect(redis.sourceLocations).toEqual(["cache/redis.ts"]);
    });

    it("deduplicates complexity signals by description", () => {
      const f1: ExplorationFindings = {
        groupId: "sub-1",
        questions: [],
        integrations: [],
        complexitySignals: [
          { type: "data-flow", description: "Complex data flow", involvedFiles: ["a.ts"], diagramType: "flowchart" },
        ],
        crossGroupDependencies: [],
        styleGuides: [],
        summary: "",
      };
      const f2: ExplorationFindings = {
        groupId: "sub-2",
        questions: [],
        integrations: [],
        complexitySignals: [
          { type: "data-flow", description: "Complex data flow", involvedFiles: ["b.ts"], diagramType: "flowchart" },
          { type: "state-machine", description: "State transitions", involvedFiles: ["c.ts"], diagramType: "state" },
        ],
        crossGroupDependencies: [],
        styleGuides: [],
        summary: "",
      };

      const result = mergeExplorationFindings("group", [f1, f2]);
      expect(result.complexitySignals).toHaveLength(2);
    });

    it("merges cross-group dependencies into unique set", () => {
      const f1: ExplorationFindings = {
        groupId: "sub-1",
        questions: [],
        integrations: [],
        complexitySignals: [],
        crossGroupDependencies: ["dep-a", "dep-b"],
        styleGuides: [],
        summary: "",
      };
      const f2: ExplorationFindings = {
        groupId: "sub-2",
        questions: [],
        integrations: [],
        complexitySignals: [],
        crossGroupDependencies: ["dep-b", "dep-c"],
        styleGuides: [],
        summary: "",
      };

      const result = mergeExplorationFindings("group", [f1, f2]);
      expect(result.crossGroupDependencies).toHaveLength(3);
      expect(result.crossGroupDependencies).toContain("dep-a");
      expect(result.crossGroupDependencies).toContain("dep-b");
      expect(result.crossGroupDependencies).toContain("dep-c");
    });

    it("deduplicates style guides by filePath", () => {
      const f1: ExplorationFindings = {
        groupId: "sub-1",
        questions: [],
        integrations: [],
        complexitySignals: [],
        crossGroupDependencies: [],
        styleGuides: [
          { name: "ESLint", filePath: ".eslintrc.js", type: "linter", description: "Linter config" },
        ],
        summary: "",
      };
      const f2: ExplorationFindings = {
        groupId: "sub-2",
        questions: [],
        integrations: [],
        complexitySignals: [],
        crossGroupDependencies: [],
        styleGuides: [
          { name: "ESLint", filePath: ".eslintrc.js", type: "linter", description: "Linter config" },
          { name: "Prettier", filePath: ".prettierrc", type: "formatter", description: "Formatter config" },
        ],
        summary: "",
      };

      const result = mergeExplorationFindings("group", [f1, f2]);
      expect(result.styleGuides).toHaveLength(2);
    });

    it("joins summaries with double newline", () => {
      const f1: ExplorationFindings = {
        groupId: "sub-1",
        questions: [],
        integrations: [],
        complexitySignals: [],
        crossGroupDependencies: [],
        styleGuides: [],
        summary: "Part A handles auth.",
      };
      const f2: ExplorationFindings = {
        groupId: "sub-2",
        questions: [],
        integrations: [],
        complexitySignals: [],
        crossGroupDependencies: [],
        styleGuides: [],
        summary: "Part B handles data.",
      };

      const result = mergeExplorationFindings("group", [f1, f2]);
      expect(result.summary).toBe("Part A handles auth.\n\nPart B handles data.");
    });
  });

  // ── runExploration — multi-agent path ──────────────────────────────

  describe("runExploration — multi-agent path", () => {
    it("partitions large groups and calls agent multiple times", async () => {
      // Create enough files to exceed threshold (200+)
      const group1 = makeLargeGroup("large", "Large Group", 120);
      const group2 = makeLargeGroup("big", "Big Group", 100);
      const groups = [group1, group2]; // total = 220 > 200
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      expect(findings).toHaveLength(2);
      // Multi-agent path should call run more than 2 times (at least once per sub-group)
      expect(explorationAgent.run.mock.calls.length).toBeGreaterThan(2);
    });

    it("merges sub-findings and reports correct groupId", async () => {
      const group1 = makeLargeGroup("large", "Large Group", 120);
      const group2 = makeLargeGroup("big", "Big Group", 100);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      // Merged findings should have the original group IDs, not sub-group IDs
      expect(findings[0]!.groupId).toBe("large");
      expect(findings[1]!.groupId).toBe("big");
    });

    it("reports subAgentProgress in exploration statuses", async () => {
      const group1 = makeLargeGroup("large", "Large Group", 120);
      const group2 = makeLargeGroup("big", "Big Group", 100);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      // Check that at least some progress updates include subAgentProgress
      const statusUpdates = progressUpdates.filter(
        (u) => u.explorationStatuses !== undefined,
      );
      expect(statusUpdates.length).toBeGreaterThan(0);

      // The initial status should have subAgentProgress
      const firstStatuses = statusUpdates[0]!.explorationStatuses!;
      for (const status of firstStatuses) {
        expect(status.subAgentProgress).toBeDefined();
      }
    });

    it("calls onGroupComplete with merged findings", async () => {
      const group1 = makeLargeGroup("large", "Large Group", 120);
      const group2 = makeLargeGroup("big", "Big Group", 100);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();
      const onGroupComplete = vi.fn();

      await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
        onGroupComplete,
      );

      expect(onGroupComplete).toHaveBeenCalledTimes(2);
      // Should be called with original group IDs
      const callGroupIds = onGroupComplete.mock.calls.map(
        (c: unknown[]) => c[0] as string,
      );
      expect(callGroupIds).toContain("large");
      expect(callGroupIds).toContain("big");
    });

    it("handles partial sub-agent failures gracefully", async () => {
      const group1 = makeLargeGroup("large", "Large Group", 120);
      const group2 = makeLargeGroup("big", "Big Group", 100);
      const groups = [group1, group2];
      const opts = makeCLIOptions();

      // Make an agent that fails for some sub-groups but succeeds for others
      let callCount = 0;
      const runFn = vi.fn(async () => {
        callCount++;
        // Fail every other sub-agent call
        if (callCount % 3 === 0) {
          throw new Error("Sub-agent failure");
        }
        return makeExplorationFindings("sub");
      });
      const explorationAgent = { run: runFn } as any;

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      // Should still produce results since not all sub-agents failed
      expect(findings.length).toBeGreaterThan(0);
    });

    it("marks group as failed when all sub-agents fail", async () => {
      // One group with enough files to be above threshold
      const group1 = makeLargeGroup("large", "Large Group", 210);
      const groups = [group1];
      const opts = makeCLIOptions();

      // Make an agent that always fails
      const runFn = vi.fn(async () => {
        throw new Error("Always fails");
      });
      const explorationAgent = { run: runFn } as any;

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      // No findings since all sub-agents failed
      expect(findings).toHaveLength(0);

      // Check that the group was marked as failed
      const statusUpdates = progressUpdates.filter(
        (u) => u.explorationStatuses !== undefined,
      );
      const lastStatuses = statusUpdates[statusUpdates.length - 1]!.explorationStatuses!;
      const failedGroup = lastStatuses.find((s: GroupStatus) => s.groupId === "large");
      expect(failedGroup?.status).toBe("failed");
    });

    it("propagates AuthExpiredError from sub-agents", async () => {
      const group1 = makeLargeGroup("large", "Large Group", 120);
      const group2 = makeLargeGroup("big", "Big Group", 100);
      const groups = [group1, group2];
      const opts = makeCLIOptions();

      const runFn = vi.fn(async () => {
        throw new AuthExpiredError("Token expired");
      });
      const explorationAgent = { run: runFn } as any;

      await expect(
        runExploration(explorationAgent, groups, opts, onProgress),
      ).rejects.toThrow(AuthExpiredError);
    });
  });

  // ── runExploration — regression (single-agent path) ────────────────

  describe("runExploration — regression (single-agent path)", () => {
    it("uses single agent per group below threshold", async () => {
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2]; // total = 2 files, well below 200
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      expect(findings).toHaveLength(2);
      // Single-agent path: exactly one call per group
      expect(explorationAgent.run).toHaveBeenCalledTimes(2);
    });

    it("does not include subAgentProgress in statuses below threshold", async () => {
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group1];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      const statusUpdates = progressUpdates.filter(
        (u) => u.explorationStatuses !== undefined,
      );
      for (const update of statusUpdates) {
        for (const status of update.explorationStatuses!) {
          expect(status.subAgentProgress).toBeUndefined();
        }
      }
    });
  });
});
