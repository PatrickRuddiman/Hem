import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  generateDocumentation,
  runExploration,
} from "../../../src/orchestrator.js";
import { AuthExpiredError } from "../../../src/auth.js";
import type {
  ExplorationFindings,
  FileGroup,
  GenerationContext,
} from "../../../src/types.js";
import type { DocumentationAgent } from "../../../src/agents/documentation-agent.js";
import type { ExplorationAgent } from "../../../src/agents/exploration-agent.js";
import {
  makeGroup,
  makeCLIOptions,
  makeMockAgent,
  makeExplorationFindings,
  makeMockExplorationAgent,
  makeMockExplorationAgentWithRetry,
  type ProgressState,
} from "./_fixtures.js";

// Mock fs/promises for tests that write files
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("file content"),
}));

describe("orchestrator — two-phase pipeline (T008)", () => {
  let progressUpdates: Array<Partial<ProgressState>>;
  let onProgress: (state: Partial<ProgressState>) => void;

  beforeEach(() => {
    vi.clearAllMocks();
    progressUpdates = [];
    onProgress = (state) => progressUpdates.push(state);
  });

  // ── runExploration — Phase A ─────────────────────────────────────────

  describe("runExploration (Phase A)", () => {
    it("returns findings for all groups on success", async () => {
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      expect(findings).toHaveLength(2);
      expect(findings[0]!.groupId).toBe("user");
      expect(findings[1]!.groupId).toBe("order");
      expect(explorationAgent.run).toHaveBeenCalledTimes(2);
    });

    it("returns empty array when groups is empty", async () => {
      const groups: FileGroup[] = [];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      expect(findings).toEqual([]);
      expect(explorationAgent.run).not.toHaveBeenCalled();
    });

    it("collects only successful findings when some explorations fail", async () => {
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order", "Order", "vertical", ["order.ts"]);
      const group3 = makeGroup("product", "Product", "vertical", ["product.ts"]);
      const groups = [group1, group2, group3];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent({
        failGroupIds: ["order"],
      });

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      expect(findings).toHaveLength(2);
      expect(findings.map((f) => f.groupId)).toEqual(["user", "product"]);
    });

    it("does not abort when explorations fail — logs warnings instead", async () => {
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent({
        failGroupIds: ["order"],
      });

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      expect(findings).toHaveLength(1);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates.length).toBeGreaterThanOrEqual(1);
      const lastWarnings = warningUpdates[warningUpdates.length - 1]!.warnings!;
      expect(lastWarnings).toHaveLength(1);
      expect(lastWarnings[0]).toContain("order");
    });

    it("emits exploration phase with explorationStatuses", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      await runExploration(explorationAgent, groups, opts, onProgress);

      expect(progressUpdates[0]).toMatchObject({
        phase: "exploration",
      });
      expect(progressUpdates[0]!.explorationStatuses).toBeDefined();
      expect(
        progressUpdates[0]!.explorationStatuses!.every(
          (s) => s.status === "queued",
        ),
      ).toBe(true);
    });

    it("emits 'generating' status during exploration", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      await runExploration(explorationAgent, groups, opts, onProgress);

      const generatingUpdate = progressUpdates.find((u) =>
        u.explorationStatuses?.some((s) => s.status === "generating"),
      );
      expect(generatingUpdate).toBeDefined();
    });

    it("emits 'completed' status after successful exploration", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      await runExploration(explorationAgent, groups, opts, onProgress);

      const completedUpdate = progressUpdates.find((u) =>
        u.explorationStatuses?.some((s) => s.status === "completed"),
      );
      expect(completedUpdate).toBeDefined();
    });

    it("emits 'failed' status for failed explorations", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent({
        failGroupIds: ["user"],
      });

      await runExploration(explorationAgent, groups, opts, onProgress);

      const failedUpdate = progressUpdates.find((u) =>
        u.explorationStatuses?.some((s) => s.status === "failed"),
      );
      expect(failedUpdate).toBeDefined();
    });

    it("respects concurrency limit for exploration", async () => {
      const groups = ["a", "b", "c", "d", "e", "f"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions({ concurrency: 2 });

      let active = 0;
      let maxActive = 0;
      const explorationAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _sourceRoot: string,
            _allGroups: any[],
          ): Promise<ExplorationFindings> => {
            active++;
            if (active > maxActive) maxActive = active;
            await new Promise((resolve) => setTimeout(resolve, 10));
            active--;
            return makeExplorationFindings(group.id);
          },
        ),
      } as unknown as ExplorationAgent & { run: ReturnType<typeof vi.fn> };

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      expect(findings).toHaveLength(6);
      expect(maxActive).toBeLessThanOrEqual(2);
      expect(maxActive).toBeGreaterThanOrEqual(1);
    });

    it("passes sourceRoot from resolved options.source to agent", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions({ source: "/my/project/src" });
      const explorationAgent = makeMockExplorationAgent();

      await runExploration(explorationAgent, groups, opts, onProgress);

      const sourceRoot = explorationAgent.run.mock.calls[0]![1];
      expect(sourceRoot).toBe("/my/project/src");
    });

    it("passes allGroups summaries to each agent call for cross-group awareness", async () => {
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      await runExploration(explorationAgent, groups, opts, onProgress);

      const allGroupsArg = explorationAgent.run.mock.calls[0]![2] as Array<{
        id: string;
        label: string;
        files: string[];
      }>;
      expect(allGroupsArg).toHaveLength(2);
      expect(allGroupsArg[0]!.id).toBe("user");
      expect(allGroupsArg[1]!.id).toBe("order");
    });

    it("passes the group object to agent.run", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      await runExploration(explorationAgent, groups, opts, onProgress);

      expect(explorationAgent.run.mock.calls[0]![0]).toBe(group);
    });

    it("re-throws AuthExpiredError immediately", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();

      const explorationAgent = {
        run: vi.fn(async () => {
          throw new AuthExpiredError("anthropic");
        }),
      } as unknown as ExplorationAgent & { run: ReturnType<typeof vi.fn> };

      await expect(
        runExploration(explorationAgent, groups, opts, onProgress),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("preserves providerName on re-thrown AuthExpiredError", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();

      const explorationAgent = {
        run: vi.fn(async () => {
          throw new AuthExpiredError("github-copilot");
        }),
      } as unknown as ExplorationAgent & { run: ReturnType<typeof vi.fn> };

      let caughtError: AuthExpiredError | undefined;
      try {
        await runExploration(explorationAgent, groups, opts, onProgress);
      } catch (err) {
        caughtError = err as AuthExpiredError;
      }

      expect(caughtError).toBeInstanceOf(AuthExpiredError);
      expect(caughtError!.providerName).toBe("github-copilot");
    });

    it("handles all explorations failing gracefully", async () => {
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent({
        failGroupIds: ["user", "order"],
      });

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      expect(findings).toEqual([]);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates.length).toBeGreaterThanOrEqual(1);
      const lastWarnings = warningUpdates[warningUpdates.length - 1]!.warnings!;
      expect(lastWarnings).toHaveLength(2);
    });

    it("retries exploration once on failure and succeeds on second attempt", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgentWithRetry({
        failCountByGroup: { user: 1 },
      });

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      // Should succeed after retry
      expect(findings).toHaveLength(1);
      expect(findings[0]!.groupId).toBe("user");

      // Agent should have been called twice (1 failure + 1 retry success)
      expect(explorationAgent.run).toHaveBeenCalledTimes(2);

      // Final status should be "completed"
      const completedUpdate = progressUpdates.findLast((u) =>
        u.explorationStatuses?.some(
          (s) => s.groupId === "user" && s.status === "completed",
        ),
      );
      expect(completedUpdate).toBeDefined();

      // No warnings should be emitted since retry succeeded
      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates).toHaveLength(0);
    });

    it("records error in GroupStatus when retry also fails", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgentWithRetry({
        failCountByGroup: { user: 2 },
      });

      const findings = await runExploration(
        explorationAgent,
        groups,
        opts,
        onProgress,
      );

      // No successful findings
      expect(findings).toEqual([]);

      // Agent should have been called twice (1 failure + 1 retry failure)
      expect(explorationAgent.run).toHaveBeenCalledTimes(2);

      // Final exploration status should be "failed" with an error message
      const failedUpdate = progressUpdates.findLast((u) =>
        u.explorationStatuses?.some(
          (s) => s.groupId === "user" && s.status === "failed",
        ),
      );
      expect(failedUpdate).toBeDefined();
      const failedStatus = failedUpdate!.explorationStatuses!.find(
        (s) => s.groupId === "user" && s.status === "failed",
      );
      expect(failedStatus).toBeDefined();
      expect(failedStatus!.error).toBeDefined();
      expect(failedStatus!.error).toContain("user");
    });

    it("emits explorationComplete flag after all explorations settle", async () => {
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent({
        failGroupIds: ["order"],
      });

      await runExploration(explorationAgent, groups, opts, onProgress);

      // explorationComplete should be emitted
      const completeUpdate = progressUpdates.find(
        (u) => u.explorationComplete === true,
      );
      expect(completeUpdate).toBeDefined();

      // explorationComplete should be the last progress emission
      // (or at least after all status updates)
      const completeIdx = progressUpdates.indexOf(completeUpdate!);
      const lastStatusIdx = progressUpdates.reduce(
        (maxIdx, u, idx) =>
          u.explorationStatuses ? idx : maxIdx,
        -1,
      );
      expect(completeIdx).toBeGreaterThan(lastStatusIdx);
    });

    it("does not retry AuthExpiredError during exploration", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();

      const explorationAgent = makeMockExplorationAgentWithRetry({
        failCountByGroup: { user: 1 },
        errorFactory: (groupId) => new AuthExpiredError(groupId),
      });

      await expect(
        runExploration(explorationAgent, groups, opts, onProgress),
      ).rejects.toThrow(AuthExpiredError);

      // Agent should have been called only once — no retry for AuthExpiredError
      expect(explorationAgent.run).toHaveBeenCalledTimes(1);
    });
  });

  // ── generateDocumentation with exploration — two-phase integration ───

  describe("generateDocumentation with exploration agent (Phase A + B)", () => {
    it("runs exploration before documentation when exploration agent is provided", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const docAgent = makeMockAgent();
      const explorationAgent = makeMockExplorationAgent();

      const callOrder: string[] = [];
      explorationAgent.run.mockImplementation(async () => {
        callOrder.push("explore");
        return makeExplorationFindings("user");
      });
      docAgent.run.mockImplementation(async (_group: FileGroup) => {
        callOrder.push("document");
      });

      await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
        explorationAgent,
      );

      expect(callOrder[0]).toBe("explore");
      expect(callOrder.slice(1).every((c) => c === "document")).toBe(true);
      expect(callOrder.length).toBeGreaterThanOrEqual(2);
    });

    it("passes explorationFindings array to GenerationContext", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const docAgent = makeMockAgent();
      const explorationAgent = makeMockExplorationAgent();

      await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
        explorationAgent,
      );

      const context = docAgent.run.mock.calls[0]![1] as any;
      expect(context.explorationFindings).toBeDefined();
      expect(context.explorationFindings).toHaveLength(1);
      expect(context.explorationFindings[0].groupId).toBe("user");
    });

    it("passes groupFindings for the specific group in context", async () => {
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions({ concurrency: 1 });
      const docAgent = makeMockAgent();
      const explorationAgent = makeMockExplorationAgent();

      await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
        explorationAgent,
      );

      // Check that each doc agent call gets its own group's findings
      const context1 = docAgent.run.mock.calls[0]![1] as any;
      const context2 = docAgent.run.mock.calls[1]![1] as any;

      expect(context1.groupFindings).toBeDefined();
      expect(context1.groupFindings.groupId).toBe("user");

      expect(context2.groupFindings).toBeDefined();
      expect(context2.groupFindings.groupId).toBe("order");
    });

    it("sets groupFindings to undefined when no findings exist for a group", async () => {
      const group1 = makeGroup("user", "User", "vertical", ["user.ts"]);
      const group2 = makeGroup("order", "Order", "vertical", ["order.ts"]);
      const groups = [group1, group2];
      const opts = makeCLIOptions({ concurrency: 1 });
      const docAgent = makeMockAgent();

      // Only return findings for user, not order
      const explorationAgent = makeMockExplorationAgent({
        failGroupIds: ["order"],
      });

      await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
        explorationAgent,
      );

      const context1 = docAgent.run.mock.calls[0]![1] as any;
      const context2 = docAgent.run.mock.calls[1]![1] as any;

      expect(context1.groupFindings).toBeDefined();
      expect(context1.groupFindings.groupId).toBe("user");
      expect(context2.groupFindings).toBeUndefined();
    });

    it("proceeds with documentation even when all explorations fail", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const docAgent = makeMockAgent();
      const explorationAgent = makeMockExplorationAgent({
        failGroupIds: ["user"],
      });

      const { results } = await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
        explorationAgent,
      );

      expect(results).toHaveLength(1);
      expect(results[0]!.status).toBe("generated");

      // Context should have empty explorationFindings
      const context = docAgent.run.mock.calls[0]![1] as any;
      expect(context.explorationFindings).toEqual([]);
      expect(context.groupFindings).toBeUndefined();
    });

    it("emits exploration phase progress before generation phase", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const docAgent = makeMockAgent();
      const explorationAgent = makeMockExplorationAgent();

      await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
        explorationAgent,
      );

      // Find the exploration and generation phase markers
      const explorationPhaseIdx = progressUpdates.findIndex(
        (u) => u.phase === "exploration",
      );
      const generationPhaseIdx = progressUpdates.findIndex(
        (u) => u.phase === "generation",
      );

      expect(explorationPhaseIdx).toBeGreaterThanOrEqual(0);
      expect(generationPhaseIdx).toBeGreaterThan(explorationPhaseIdx);
    });

    it("skips exploration phase when no exploration agent is provided", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const docAgent = makeMockAgent();

      await generateDocumentation(docAgent, groups, opts, onProgress);

      // No exploration phase should be emitted
      const explorationPhase = progressUpdates.find(
        (u) => u.phase === "exploration",
      );
      expect(explorationPhase).toBeUndefined();

      // Context should have empty explorationFindings
      const context = docAgent.run.mock.calls[0]![1] as any;
      expect(context.explorationFindings).toEqual([]);
    });

    it("populates existingDocs as empty array in context", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const docAgent = makeMockAgent();

      await generateDocumentation(docAgent, groups, opts, onProgress);

      const context = docAgent.run.mock.calls[0]![1] as any;
      expect(context.existingDocs).toEqual([]);
    });

    it("multiple groups each get correct exploration findings in parallel", async () => {
      const groups = ["a", "b", "c"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions({ concurrency: 3 });

      const findings = groups.map((g) => makeExplorationFindings(g.id));
      const explorationAgent = makeMockExplorationAgent({ findings });
      const docAgent = makeMockAgent();

      await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
        explorationAgent,
      );

      // All 3 groups must be generated
      expect(docAgent.run).toHaveBeenCalledTimes(3);

      // Each doc agent call should receive the full allFindings
      for (const call of docAgent.run.mock.calls) {
        const context = call[1] as any;
        expect(context.explorationFindings).toHaveLength(3);
      }
    });

    it("propagates AuthExpiredError from exploration phase", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const docAgent = makeMockAgent();

      const explorationAgent = {
        run: vi.fn(async () => {
          throw new AuthExpiredError("anthropic");
        }),
      } as unknown as ExplorationAgent & { run: ReturnType<typeof vi.fn> };

      await expect(
        generateDocumentation(
          docAgent,
          groups,
          opts,
          onProgress,
          explorationAgent,
        ),
      ).rejects.toThrow(AuthExpiredError);

      // Documentation agent should NOT have been called
      expect(docAgent.run).not.toHaveBeenCalled();
    });

    it("documentation retry uses same groupContext with findings", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const explorationAgent = makeMockExplorationAgent();

      let userCallCount = 0;
      const contextSnapshots: any[] = [];
      const docAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            context: GenerationContext,
          ): Promise<void> => {
            if (group.id === "user") {
              userCallCount++;
              contextSnapshots.push({
                explorationFindings: [...context.explorationFindings],
                groupFindings: context.groupFindings,
              });
              if (userCallCount === 1) {
                throw new Error("transient failure");
              }
            }
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const { results } = await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
        explorationAgent,
      );

      expect(results.length).toBeGreaterThanOrEqual(1);
      const userResult = results.find((r) => r.groupId === "user");
      expect(userResult).toBeDefined();
      expect(userResult!.status).toBe("generated");
      // "user" group: 1 failure + 1 retry = 2 calls for "user"
      expect(userCallCount).toBe(2);

      // Both attempts for "user" should have the same findings
      expect(contextSnapshots[0].groupFindings).toBeDefined();
      expect(contextSnapshots[0].groupFindings.groupId).toBe("user");
      expect(contextSnapshots[1].groupFindings).toBeDefined();
      expect(contextSnapshots[1].groupFindings.groupId).toBe("user");
    });

    it("handles exploration with verbose logging", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions({ verbose: true });
      const docAgent = makeMockAgent();
      const explorationAgent = makeMockExplorationAgent();

      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockReturnValue(true);

      await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
        explorationAgent,
      );

      const stderrCalls = stderrSpy.mock.calls.map((c) => String(c[0]));
      // Check that exploration and documentation phases are logged
      expect(stderrCalls.some((c) => c.includes("Exploration"))).toBe(true);
      expect(stderrCalls.some((c) => c.includes("Documentation"))).toBe(true);

      stderrSpy.mockRestore();
    });
  });

  // ── Backward compatibility — existing tests should still pass ────────

  describe("backward compatibility (no exploration agent)", () => {
    it("works identically to original when no exploration agent given", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const docAgent = makeMockAgent();

      const { results } = await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(1);
      expect(results[0]!.status).toBe("generated");
      expect(results[0]!.groupId).toBe("user");
    });

    it("still handles retry logic without exploration agent", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const docAgent = makeMockAgent({ failGroupIds: ["user"] });

      const { results } = await generateDocumentation(
        docAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(1);
      expect(results[0]!.status).toBe("failed");
      expect(docAgent.run).toHaveBeenCalledTimes(2);
    });

    it("still emits generation phase progress without exploration", async () => {
      const group = makeGroup("user", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const docAgent = makeMockAgent();

      await generateDocumentation(docAgent, groups, opts, onProgress);

      const generationPhase = progressUpdates.find(
        (u) => u.phase === "generation",
      );
      expect(generationPhase).toBeDefined();
    });
  });
});
