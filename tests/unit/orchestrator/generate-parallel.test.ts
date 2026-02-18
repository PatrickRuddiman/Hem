import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  generateDocumentation,
  generateAndWriteDoc,
} from "../../../src/orchestrator.js";
import { AuthExpiredError } from "../../../src/auth.js";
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
      const opts = makeCLIOptions({ concurrency: 2 });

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

      const { pages: result } = await generateDocumentation(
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
      const mockAgent = makeMockAgent({ failTopicIds: ["b"] });

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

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
      const groups = ["a", "b", "c", "d", "e"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions({ concurrency: 3 });
      const mockAgent = makeMockAgent({ failTopicIds: ["c"] });

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(5);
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

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(2);
      expect(result.every((p) => p.status === "generated")).toBe(true);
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
      const mockAgent = makeMockAgent({ failTopicIds: ["a", "c"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

      const sessionCountUpdates = progressUpdates.filter(
        (u) => u.completedSessions !== undefined || u.failedSessions !== undefined,
      );
      const final = sessionCountUpdates[sessionCountUpdates.length - 1]!;
      expect(final.completedSessions).toBe(2);
      expect(final.failedSessions).toBe(2);
    });

    it("emits per-group warnings with error details for all failed groups (T032)", async () => {
      const groups = ["a", "b", "c"].map((id) => {
        const g = makeGroup(id, id.toUpperCase(), "vertical", [`${id}.ts`]);
        return makeTopic(id, id.toUpperCase(), g);
      });
      const plan = makePlan(groups);
      const opts = makeCLIOptions();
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

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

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
      const mockAgent = makeMockAgent({ failTopicIds: ["b"] });

      const { pages: result } = await generateDocumentation(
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
      const opts = makeCLIOptions({ concurrency: 1 });
      const mockAgent = makeMockAgent({ failTopicIds: ["b"] });

      await generateDocumentation(mockAgent, plan, opts, onProgress);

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
      const mockAgent = makeMockAgent({ failTopicIds: ["b", "d", "f"] });

      const { pages: result } = await generateDocumentation(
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
      expect(mockAgent.run).toHaveBeenCalledTimes(9);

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
      const mockAgent = makeMockAgent({ failTopicIds: ["user-feature"] });

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

      expect(result).toHaveLength(1);
      expect(result[0]!.status).toBe("failed");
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

      let callCount = 0;
      const mockAgent = {
        run: vi.fn(
          async (): Promise<DocumentationPage> => {
            callCount++;
            if (callCount === 1) {
              throw new Error("transient network error");
            }
            throw new AuthExpiredError("openai");
          },
        ),
      } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };

      const { pages: result } = await generateDocumentation(
        mockAgent,
        plan,
        opts,
        onProgress,
      );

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
        const context = {
          projectName: "test",
          sourceRoot: "/project",
          allGroups: [],
          completedPages: [],
          template: "",
          explorationFindings: [],
          existingDocs: [],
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
});
