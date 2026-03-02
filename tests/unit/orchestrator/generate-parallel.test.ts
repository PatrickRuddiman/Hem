import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  generateDocumentation,
  runDocAgent,
} from "../../../src/orchestrator.js";
import { AuthExpiredError } from "../../../src/auth.js";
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

// Mock computeMaxConcurrency with a deterministic implementation so tests
// are formula-independent and don't depend on host resources (memory/CPU).
// When the user supplies an explicit concurrency value we honour it
// (clamped to the fake ceiling of 10); when omitted we return 10 — high
// enough that the "default concurrency" test can saturate all groups.
vi.mock("../../../src/resources.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/resources.js")>();
  return {
    ...actual,
    computeMaxConcurrency: vi.fn().mockImplementation((userRequested?: number) => {
      const resourceLimit = 10;
      if (userRequested != null && userRequested > 0) {
        return Math.min(userRequested, resourceLimit);
      }
      return resourceLimit;
    }),
  };
});

describe("orchestrator", () => {
  describe("generateDocumentation — parallel execution & advanced scenarios", () => {
    let progressUpdates: Array<Partial<ProgressState>>;
    let onProgress: (state: Partial<ProgressState>) => void;

    beforeEach(() => {
      vi.clearAllMocks();
      progressUpdates = [];
      onProgress = (state) => progressUpdates.push(state);
    });

    // ── Parallel execution (T030) ──────────────────────────────────────

    it("uses p-limit with the configured concurrency level", async () => {
      const groups = ["a", "b", "c", "d", "e", "f"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions({ concurrency: 2 });

      let active = 0;
      let maxActive = 0;
      const mockAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _context: GenerationContext,
          ): Promise<void> => {
            active++;
            if (active > maxActive) maxActive = active;
            await new Promise((resolve) => setTimeout(resolve, 10));
            active--;
            return;
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(6);
      expect(maxActive).toBeLessThanOrEqual(2);
      expect(maxActive).toBeGreaterThanOrEqual(1);
    });

    it("uses Promise.allSettled so failures don't block other groups", async () => {
      const groups = ["a", "b", "c"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failGroupIds: ["b"] });

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(3);
      const statusMap = Object.fromEntries(results.map((r) => [r.groupId, r.status]));
      expect(statusMap["a"]).toBe("generated");
      expect(statusMap["b"]).toBe("failed");
      expect(statusMap["c"]).toBe("generated");
    });

    it("processes groups concurrently with default concurrency", async () => {
      const groups = ["a", "b", "c"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions();

      let active = 0;
      let maxActive = 0;
      const mockAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _context: GenerationContext,
          ): Promise<void> => {
            active++;
            if (active > maxActive) maxActive = active;
            await new Promise((resolve) => setTimeout(resolve, 10));
            active--;
            return;
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(maxActive).toBe(3);
    });

    it("respects concurrency of 1 for serial-like execution", async () => {
      const groups = ["a", "b", "c"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions({ concurrency: 1 });

      let active = 0;
      let maxActive = 0;
      const mockAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _context: GenerationContext,
          ): Promise<void> => {
            active++;
            if (active > maxActive) maxActive = active;
            await new Promise((resolve) => setTimeout(resolve, 10));
            active--;
            return;
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(maxActive).toBe(1);
    });

    it("updates progress independently from each parallel task", async () => {
      const groups = ["a", "b"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(progressUpdates.length).toBeGreaterThanOrEqual(3);

      const generatingUpdates = progressUpdates.filter((u) =>
        u.groupStatuses?.some((g) => g.status === "generating"),
      );
      expect(generatingUpdates.length).toBeGreaterThanOrEqual(1);

      const sessionCountUpdates = progressUpdates.filter(
        (u) => u.completedSessions !== undefined,
      );
      const lastSessionUpdate = sessionCountUpdates[sessionCountUpdates.length - 1]!;
      expect(lastSessionUpdate.completedSessions).toBe(2);
      expect(lastSessionUpdate.failedSessions).toBe(0);
    });

    // ── Resilient parallel execution (T032) ───────────────────────────────

    it("does not let one group failure prevent other groups from completing (T032)", async () => {
      const groups = ["a", "b", "c", "d", "e"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions({ concurrency: 3 });
      const mockAgent = makeMockAgent({ failGroupIds: ["c"] });

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(5);
      const succeeded = results.filter((r) => r.status === "generated");
      const failed = results.filter((r) => r.status === "failed");
      expect(succeeded).toHaveLength(4);
      expect(failed).toHaveLength(1);
      expect(failed[0]!.groupId).toBe("c");
    });

    it("retries within parallel tasks and succeeds on retry (T032)", async () => {
      const groups = ["a", "b"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions({ concurrency: 2 });

      const callCounts: Record<string, number> = {};
      const mockAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _context: GenerationContext,
          ): Promise<void> => {
            callCounts[group.id] = (callCounts[group.id] ?? 0) + 1;
            if (group.id === "a" && callCounts[group.id] === 1) {
              throw new Error("transient error");
            }
            return;
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(2);
      expect(results.every((r) => r.status === "generated")).toBe(true);
      expect(callCounts["a"]).toBe(2);
      expect(callCounts["b"]).toBe(1);
    });

    it("collects final completedSessions and failedSessions counts accurately (T032)", async () => {
      const groups = ["a", "b", "c", "d"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions({ concurrency: 4 });
      const mockAgent = makeMockAgent({ failGroupIds: ["a", "c"] });

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const sessionCountUpdates = progressUpdates.filter(
        (u) => u.completedSessions !== undefined || u.failedSessions !== undefined,
      );
      const final = sessionCountUpdates[sessionCountUpdates.length - 1]!;
      expect(final.completedSessions).toBe(2);
      expect(final.failedSessions).toBe(2);
    });

    it("emits per-group warnings with error details for all failed groups (T032)", async () => {
      const groups = ["a", "b", "c"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failGroupIds: ["a", "c"] });

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates.length).toBeGreaterThanOrEqual(1);
      const warnings = warningUpdates[warningUpdates.length - 1]!.warnings!;
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toContain("Failed to generate");
      expect(warnings[0]).toContain("a");
      expect(warnings[0]).toContain("Session failed");
      expect(warnings[1]).toContain("c");
    });

    it("maps fulfilled Promise.allSettled results to successful results (T032)", async () => {
      const groups = ["a", "b", "c"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(3);
      results.forEach((result) => {
        expect(result.status).toBe("generated");
        expect(result.error).toBeUndefined();
      });
    });

    it("extracts failed group info from rejected results in Promise.allSettled (T032)", async () => {
      const groups = ["a", "b"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failGroupIds: ["b"] });

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      const failedResult = results.find((r) => r.groupId === "b")!;
      expect(failedResult.status).toBe("failed");
      expect(failedResult.error).toContain("Session failed");
    });

    it("maintains independent progress for each parallel group during failures (T032)", async () => {
      const groups = ["a", "b", "c"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions({ concurrency: 1 });
      const mockAgent = makeMockAgent({ failGroupIds: ["b"] });

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const groupUpdates = progressUpdates.filter((u) => u.groupStatuses);
      const finalGroupUpdate = groupUpdates[groupUpdates.length - 1]!;
      const statuses = Object.fromEntries(
        finalGroupUpdate.groupStatuses!.map((g) => [g.groupId, g.status]),
      );
      expect(statuses["a"]).toBe("completed");
      expect(statuses["b"]).toBe("failed");
      expect(statuses["c"]).toBe("completed");
    });

    it("does not emit warnings when no groups fail (T032)", async () => {
      const groups = ["a", "b"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent();

      await generateDocumentation(mockAgent, groups, opts, onProgress);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates).toHaveLength(0);
    });

    it("handles concurrent failures across multiple groups with retry (T032)", async () => {
      const groups = ["a", "b", "c", "d", "e", "f"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions({ concurrency: 3 });
      const mockAgent = makeMockAgent({ failGroupIds: ["b", "d", "f"] });

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(6);
      const succeeded = results.filter((r) => r.status === "generated");
      const failed = results.filter((r) => r.status === "failed");
      expect(succeeded).toHaveLength(3);
      expect(failed).toHaveLength(3);
      expect(mockAgent.run).toHaveBeenCalledTimes(9);

      const warningUpdates = progressUpdates.filter((u) => u.warnings);
      expect(warningUpdates.length).toBeGreaterThanOrEqual(1);
      const warnings = warningUpdates[warningUpdates.length - 1]!.warnings!;
      expect(warnings).toHaveLength(3);
    });

    // ── AuthExpiredError propagation (T046) ──────────────────────────────

    it("does not retry when agent.run throws AuthExpiredError (T046)", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = {
        run: vi.fn(
          async (): Promise<void> => {
            throw new AuthExpiredError("anthropic");
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await expect(
        generateDocumentation(mockAgent, groups, opts, onProgress),
      ).rejects.toThrow(AuthExpiredError);

      expect(mockAgent.run).toHaveBeenCalledTimes(1);
    });

    it("re-throws AuthExpiredError from Promise.allSettled results (T046)", async () => {
      const groups = ["a", "b"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions();

      const mockAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _context: GenerationContext,
          ): Promise<void> => {
            if (group.id === "b") {
              throw new AuthExpiredError("openai");
            }
            return;
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await expect(
        generateDocumentation(mockAgent, groups, opts, onProgress),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("preserves providerName on re-thrown AuthExpiredError (T046)", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = {
        run: vi.fn(
          async (): Promise<void> => {
            throw new AuthExpiredError("github-copilot");
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      let caughtError: AuthExpiredError | undefined;
      try {
        await generateDocumentation(mockAgent, groups, opts, onProgress);
      } catch (err) {
        caughtError = err as AuthExpiredError;
      }

      expect(caughtError).toBeInstanceOf(AuthExpiredError);
      expect(caughtError!.providerName).toBe("github-copilot");
    });

    it("does not treat non-AuthExpiredError as auth failure (T046)", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();
      const mockAgent = makeMockAgent({ failGroupIds: ["user-feature"] });

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(results).toHaveLength(1);
      expect(results[0]!.status).toBe("failed");
      expect(mockAgent.run).toHaveBeenCalledTimes(2);
    });

    it("re-throws AuthExpiredError even when other groups succeed (T046)", async () => {
      const groups = ["a", "b", "c"].map((id) =>
        makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]),
      );
      const opts = makeCLIOptions({ concurrency: 1 });

      const mockAgent = {
        run: vi.fn(
          async (
            group: FileGroup,
            _context: GenerationContext,
          ): Promise<void> => {
            if (group.id === "b") {
              throw new AuthExpiredError("anthropic");
            }
            return;
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      await expect(
        generateDocumentation(mockAgent, groups, opts, onProgress),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("AuthExpiredError during retry is also propagated without further retry (T046)", async () => {
      const group = makeGroup("user-feature", "User", "vertical", ["user.ts"]);
      const groups = [group];
      const opts = makeCLIOptions();

      let callCount = 0;
      const mockAgent = {
        run: vi.fn(
          async (): Promise<void> => {
            callCount++;
            if (callCount === 1) {
              throw new Error("transient network error");
            }
            throw new AuthExpiredError("openai");
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const { results } = await generateDocumentation(
        mockAgent,
        groups,
        opts,
        onProgress,
      );

      expect(mockAgent.run).toHaveBeenCalledTimes(2);
      expect(results).toHaveLength(1);
      expect(results[0]!.status).toBe("failed");
    });

    // ── Verbose logging ─────────────────────────────────────────────────────

    describe("verbose logging", () => {
      it("should write verbose logs to stderr when verbose=true", async () => {
        const group = makeGroup("a", "A", "vertical", ["a.ts"]);
        const groups = [group];
        const opts = makeCLIOptions({ verbose: true });
        const mockAgent = makeMockAgent();

        const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);

        await generateDocumentation(mockAgent, groups, opts, onProgress);

        const stderrCalls = stderrSpy.mock.calls.map((c) => String(c[0]));
        expect(stderrCalls.some((c) => c.includes("[orchestrator]"))).toBe(true);

        stderrSpy.mockRestore();
      });

      it("should log after doc agent writes files when verbose=true", async () => {
        const group = makeGroup("a", "A", "vertical", ["a.ts"]);
        const context: GenerationContext = {
          projectName: "test",
          sourceRoot: "/project",
          destinationPath: "/project/docs",
          allGroups: [],
          explorationFindings: [],
          existingDocs: [],
        };

        const verbose = vi.fn();

        const mockAgent = {
          run: vi.fn(async (): Promise<void> => {
            return;
          }),
        } as unknown as DocumentationAgent;

        await runDocAgent(
          mockAgent,
          group,
          context,
          verbose,
        );

        const calls = verbose.mock.calls.map((c) => c[0] as string);
        expect(calls.some((c) => c.includes("Doc agent completed"))).toBe(true);
      });

      it("should log retry attempt when verbose=true", async () => {
        const group = makeGroup("a", "A", "vertical", ["a.ts"]);
        const groups = [group];
        const opts = makeCLIOptions({ verbose: true });

        let callCount = 0;
        const mockAgent = {
          run: vi.fn(async (g: FileGroup): Promise<void> => {
            callCount++;
            if (callCount === 1) throw new Error("First attempt fails");
            return;
          }),
        } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

        const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);

        await generateDocumentation(mockAgent, groups, opts, onProgress);

        const stderrCalls = stderrSpy.mock.calls.map((c) => String(c[0]));
        expect(stderrCalls.some((c) => c.includes("Retrying"))).toBe(true);

        stderrSpy.mockRestore();
      });
    });
  });
});
