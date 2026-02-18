import { describe, it, expect, vi, beforeEach } from "vitest";
import { runMergePhase } from "../../../src/orchestrator.js";
import type {
  DocumentationPage,
  ProgressState,
  MergeDecision,
} from "../../../src/types.js";
import type { MergeAgent } from "../../../src/agents/merge-agent.js";
import type { MergePromptParams } from "../../../src/agents/merge-agent.js";
import { AuthExpiredError } from "../../../src/auth.js";

// ── Mocks ──────────────────────────────────────────────────────────────

// Mock fs/promises — writeFile and mkdir are used when writing deprecated docs
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("mock content"),
}));

// ── Helpers ────────────────────────────────────────────────────────────

function makeGeneratedPage(
  topicId: string,
  outputPath: string,
  content: string = `# ${topicId}\n\nGenerated docs.`,
): DocumentationPage {
  return {
    topicId,
    title: topicId,
    content,
    outputPath,
    sections: [],
    relatedFiles: [],
    crossReferences: [],
    status: "generated",
    error: undefined,
  };
}

function makeFailedPage(topicId: string, outputPath: string): DocumentationPage {
  return {
    topicId,
    title: topicId,
    content: "",
    outputPath,
    sections: [],
    relatedFiles: [],
    crossReferences: [],
    status: "failed",
    error: "Generation failed",
  };
}

function makeMergeDecision(
  outputPath: string,
  action: MergeDecision["action"],
  overrides?: Partial<MergeDecision>,
): MergeDecision {
  return {
    outputPath,
    action,
    rationale: `Decision: ${action}`,
    preservedSections: [],
    updatedSections: [],
    addedSections: [],
    ...overrides,
  };
}

function makeMockMergeAgent(
  decisions: Map<string, MergeDecision>,
  options?: { failPaths?: string[] },
): MergeAgent & { run: ReturnType<typeof vi.fn> } {
  const runFn = vi.fn(
    async (params: MergePromptParams): Promise<MergeDecision> => {
      if (options?.failPaths?.includes(params.outputPath)) {
        throw new Error(`Merge failed for "${params.outputPath}"`);
      }
      const decision = decisions.get(params.outputPath);
      if (!decision) {
        throw new Error(
          `No decision configured for "${params.outputPath}"`,
        );
      }
      return decision;
    },
  );
  return { run: runFn } as unknown as MergeAgent & {
    run: ReturnType<typeof vi.fn>;
  };
}

// ── Tests ──────────────────────────────────────────────────────────────

describe("orchestrator", () => {
  describe("runMergePhase (T034)", () => {
    let progressUpdates: Array<Partial<ProgressState>>;
    let onProgress: (state: Partial<ProgressState>) => void;

    beforeEach(() => {
      vi.clearAllMocks();
      progressUpdates = [];
      onProgress = (state) => progressUpdates.push(state);
    });

    // ── Phase activation ──────────────────────────────────────────────

    it("reports merge phase in progress updates", async () => {
      const pages = [makeGeneratedPage("user-feature", "features/user.md")];
      const existingDocs = [
        { path: "features/user.md", content: "# Old User" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "use-generated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(progressUpdates[0]).toMatchObject({ phase: "merge" });
    });

    // ── use-generated ─────────────────────────────────────────────────

    it("keeps generated content when decision is use-generated", async () => {
      const pages = [
        makeGeneratedPage("user-feature", "features/user.md", "# New Content"),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Old Content" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "use-generated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(result).toHaveLength(1);
      expect(result[0]!.content).toBe("# New Content");
    });

    it("counts use-generated as updated in merge results", async () => {
      const pages = [makeGeneratedPage("user-feature", "features/user.md")];
      const existingDocs = [
        { path: "features/user.md", content: "# Old" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "use-generated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      const mergeUpdate = progressUpdates.find((u) => u.mergeResult);
      expect(mergeUpdate!.mergeResult!.updated).toBe(1);
    });

    // ── preserve-existing ─────────────────────────────────────────────

    it("replaces generated content with existing when decision is preserve-existing", async () => {
      const pages = [
        makeGeneratedPage("user-feature", "features/user.md", "# New"),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Old and Accurate" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "preserve-existing"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(result[0]!.content).toBe("# Old and Accurate");
    });

    it("counts preserve-existing as preserved in merge results", async () => {
      const pages = [makeGeneratedPage("user-feature", "features/user.md")];
      const existingDocs = [
        { path: "features/user.md", content: "# Old" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "preserve-existing"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      const mergeUpdate = progressUpdates.find((u) => u.mergeResult);
      expect(mergeUpdate!.mergeResult!.preserved).toBe(1);
    });

    // ── merge ─────────────────────────────────────────────────────────

    it("uses mergedContent when decision is merge", async () => {
      const pages = [
        makeGeneratedPage("user-feature", "features/user.md", "# Generated"),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Existing" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "merge", {
            mergedContent: "# Merged\n\nBest of both.",
          }),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(result[0]!.content).toBe("# Merged\n\nBest of both.");
    });

    it("counts merge as updated in merge results", async () => {
      const pages = [makeGeneratedPage("user-feature", "features/user.md")];
      const existingDocs = [
        { path: "features/user.md", content: "# Old" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "merge", {
            mergedContent: "# Merged",
          }),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      const mergeUpdate = progressUpdates.find((u) => u.mergeResult);
      expect(mergeUpdate!.mergeResult!.updated).toBe(1);
    });

    // ── mark-deprecated ───────────────────────────────────────────────

    it("prepends deprecation notice when decision is mark-deprecated", async () => {
      const pages = [
        makeGeneratedPage("user-feature", "features/user.md", "# New"),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Old Feature" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "mark-deprecated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(result[0]!.content).toContain("DEPRECATED");
      expect(result[0]!.content).toContain("# Old Feature");
    });

    it("counts mark-deprecated as updated in merge results", async () => {
      const pages = [makeGeneratedPage("user-feature", "features/user.md")];
      const existingDocs = [
        { path: "features/user.md", content: "# Old" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "mark-deprecated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      const mergeUpdate = progressUpdates.find((u) => u.mergeResult);
      expect(mergeUpdate!.mergeResult!.updated).toBe(1);
    });

    // ── remove ────────────────────────────────────────────────────────

    it("marks page as failed with remove message when decision is remove", async () => {
      const pages = [
        makeGeneratedPage("user-feature", "features/user.md", "# Content"),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Obsolete" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "remove"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(result[0]!.content).toBe("");
      expect(result[0]!.status).toBe("failed");
      expect(result[0]!.error).toContain("obsolete");
    });

    // ── No existing counterpart (new page) ────────────────────────────

    it("counts pages with no existing counterpart as added", async () => {
      const pages = [
        makeGeneratedPage("user-feature", "features/user.md"),
        makeGeneratedPage("order-feature", "features/order.md"),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Old" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "use-generated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      const mergeUpdate = progressUpdates.find((u) => u.mergeResult);
      expect(mergeUpdate!.mergeResult!.added).toBe(1);
      expect(mergeUpdate!.mergeResult!.updated).toBe(1);
    });

    // ── Skip failed pages ─────────────────────────────────────────────

    it("skips failed pages and does not call merge agent for them", async () => {
      const pages = [
        makeFailedPage("user-feature", "features/user.md"),
        makeGeneratedPage("order-feature", "features/order.md"),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Old User" },
        { path: "features/order.md", content: "# Old Order" },
      ];
      const decisions = new Map([
        [
          "features/order.md",
          makeMergeDecision("features/order.md", "use-generated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      // Should only call merge agent for the non-failed order page
      // + 1 call for unmatched user.md existing doc
      // Actually: failed page is skipped, so user.md has no generated counterpart
      // → user.md is unmatched, order.md is matched
      expect(agent.run).toHaveBeenCalledTimes(2);
    });

    // ── Unmatched existing docs ───────────────────────────────────────

    it("handles unmatched existing docs with mark-deprecated decision", async () => {
      const pages = [makeGeneratedPage("order-feature", "features/order.md")];
      const existingDocs = [
        { path: "legacy/old-feature.md", content: "# Old Feature\n\nOld content." },
      ];
      const decisions = new Map([
        [
          "legacy/old-feature.md",
          makeMergeDecision("legacy/old-feature.md", "mark-deprecated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      // Should have original page + deprecated page
      expect(result).toHaveLength(2);
      const deprecatedPage = result.find(
        (p) => p.outputPath === "legacy/old-feature.md",
      );
      expect(deprecatedPage).toBeDefined();
      expect(deprecatedPage!.content).toContain("DEPRECATED");
      expect(deprecatedPage!.content).toContain("# Old Feature");
    });

    it("handles unmatched existing docs with remove decision", async () => {
      const pages = [makeGeneratedPage("order-feature", "features/order.md")];
      const existingDocs = [
        { path: "legacy/old-feature.md", content: "# Obsolete" },
      ];
      const decisions = new Map([
        [
          "legacy/old-feature.md",
          makeMergeDecision("legacy/old-feature.md", "remove"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      // Should only have the generated page; removed doc is not added
      expect(result).toHaveLength(1);
      expect(result[0]!.outputPath).toBe("features/order.md");
    });

    it("preserves unmatched existing docs with preserve-existing decision", async () => {
      const pages = [makeGeneratedPage("order-feature", "features/order.md")];
      const existingDocs = [
        { path: "guides/setup.md", content: "# Setup Guide\n\nSetup content." },
      ];
      const decisions = new Map([
        [
          "guides/setup.md",
          makeMergeDecision("guides/setup.md", "preserve-existing"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(result).toHaveLength(2);
      const preservedPage = result.find(
        (p) => p.outputPath === "guides/setup.md",
      );
      expect(preservedPage).toBeDefined();
      expect(preservedPage!.content).toBe("# Setup Guide\n\nSetup content.");
    });

    it("extracts title from H1 heading for unmatched existing docs", async () => {
      const pages: DocumentationPage[] = [];
      const existingDocs = [
        { path: "guides/setup.md", content: "# My Setup Guide\n\nContent." },
      ];
      const decisions = new Map([
        [
          "guides/setup.md",
          makeMergeDecision("guides/setup.md", "preserve-existing"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(result[0]!.title).toBe("My Setup Guide");
    });

    it("uses path as title when no H1 heading found in unmatched existing docs", async () => {
      const pages: DocumentationPage[] = [];
      const existingDocs = [
        { path: "notes.md", content: "No heading here, just content." },
      ];
      const decisions = new Map([
        [
          "notes.md",
          makeMergeDecision("notes.md", "preserve-existing"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(result[0]!.title).toBe("notes.md");
    });

    // ── Error handling ────────────────────────────────────────────────

    it("falls back to generated content when merge agent fails for matched pages", async () => {
      const pages = [
        makeGeneratedPage(
          "user-feature",
          "features/user.md",
          "# Generated Content",
        ),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Old" },
      ];
      const agent = makeMockMergeAgent(new Map(), {
        failPaths: ["features/user.md"],
      });

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      // Should keep generated content on merge failure
      expect(result[0]!.content).toBe("# Generated Content");
    });

    it("preserves existing content when merge agent fails for unmatched docs", async () => {
      const pages: DocumentationPage[] = [];
      const existingDocs = [
        { path: "legacy/broken.md", content: "# Legacy Doc" },
      ];
      const agent = makeMockMergeAgent(new Map(), {
        failPaths: ["legacy/broken.md"],
      });

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(result).toHaveLength(1);
      expect(result[0]!.content).toBe("# Legacy Doc");
    });

    it("counts merge agent failures for unmatched docs as preserved", async () => {
      const pages: DocumentationPage[] = [];
      const existingDocs = [
        { path: "legacy/broken.md", content: "# Legacy Doc" },
      ];
      const agent = makeMockMergeAgent(new Map(), {
        failPaths: ["legacy/broken.md"],
      });

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      const mergeUpdate = progressUpdates.find((u) => u.mergeResult);
      expect(mergeUpdate!.mergeResult!.preserved).toBe(1);
    });

    it("propagates AuthExpiredError from merge agent", async () => {
      const pages = [makeGeneratedPage("user-feature", "features/user.md")];
      const existingDocs = [
        { path: "features/user.md", content: "# Old" },
      ];
      const agent = {
        run: vi.fn().mockRejectedValue(
          new AuthExpiredError("test-provider"),
        ),
      } as unknown as MergeAgent & { run: ReturnType<typeof vi.fn> };

      await expect(
        runMergePhase(
          agent,
          pages,
          existingDocs,
          "/project/docs",
          "/project/src",
          5,
          onProgress,
        ),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("propagates AuthExpiredError from unmatched existing doc merge", async () => {
      const pages: DocumentationPage[] = [];
      const existingDocs = [
        { path: "legacy/old.md", content: "# Old" },
      ];
      const agent = {
        run: vi.fn().mockRejectedValue(
          new AuthExpiredError("test-provider"),
        ),
      } as unknown as MergeAgent & { run: ReturnType<typeof vi.fn> };

      await expect(
        runMergePhase(
          agent,
          pages,
          existingDocs,
          "/project/docs",
          "/project/src",
          5,
          onProgress,
        ),
      ).rejects.toThrow(AuthExpiredError);
    });

    // ── MergeAgent invocation parameters ──────────────────────────────

    it("passes correct params to merge agent for matched pages", async () => {
      const pages = [
        makeGeneratedPage(
          "user-feature",
          "features/user.md",
          "# Generated User",
        ),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Existing User" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "use-generated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      const callParams = agent.run.mock.calls[0]![0] as MergePromptParams;
      expect(callParams.existingDocPath).toContain("features/user.md");
      expect(callParams.existingContent).toBe("# Existing User");
      expect(callParams.generatedContent).toBe("# Generated User");
      expect(callParams.outputPath).toBe("features/user.md");
      expect(callParams.sourceRoot).toBe("/project/src");
    });

    it("passes empty generatedContent for unmatched existing docs", async () => {
      const pages: DocumentationPage[] = [];
      const existingDocs = [
        { path: "legacy/old.md", content: "# Old Feature" },
      ];
      const decisions = new Map([
        ["legacy/old.md", makeMergeDecision("legacy/old.md", "remove")],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      const callParams = agent.run.mock.calls[0]![0] as MergePromptParams;
      expect(callParams.generatedContent).toBe("");
      expect(callParams.existingContent).toBe("# Old Feature");
    });

    // ── Multiple pages with mixed decisions ───────────────────────────

    it("handles multiple pages with mixed merge decisions", async () => {
      const pages = [
        makeGeneratedPage("user-feature", "features/user.md", "# New User"),
        makeGeneratedPage("order-feature", "features/order.md", "# New Order"),
        makeGeneratedPage("product-feature", "features/product.md", "# New Product"),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Old User" },
        { path: "features/order.md", content: "# Old Order" },
        { path: "legacy/removed.md", content: "# Removed Feature" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "preserve-existing"),
        ],
        [
          "features/order.md",
          makeMergeDecision("features/order.md", "merge", {
            mergedContent: "# Merged Order",
          }),
        ],
        [
          "legacy/removed.md",
          makeMergeDecision("legacy/removed.md", "remove"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      // 3 original pages, legacy/removed.md was removed (not added)
      expect(result).toHaveLength(3);

      // user: preserve-existing → old content
      const userPage = result.find((p) => p.outputPath === "features/user.md");
      expect(userPage!.content).toBe("# Old User");

      // order: merge → merged content
      const orderPage = result.find(
        (p) => p.outputPath === "features/order.md",
      );
      expect(orderPage!.content).toBe("# Merged Order");

      // product: no existing counterpart → keeps generated content
      const productPage = result.find(
        (p) => p.outputPath === "features/product.md",
      );
      expect(productPage!.content).toBe("# New Product");

      // Check merge result counts
      const mergeUpdate = progressUpdates.find((u) => u.mergeResult);
      expect(mergeUpdate!.mergeResult!.preserved).toBe(1);
      expect(mergeUpdate!.mergeResult!.updated).toBe(1); // merge counts as updated
      expect(mergeUpdate!.mergeResult!.added).toBe(1); // product has no existing
    });

    // ── Concurrency control ───────────────────────────────────────────

    it("respects concurrency limit for merge operations", async () => {
      let maxConcurrent = 0;
      let currentConcurrent = 0;

      const pages = [
        makeGeneratedPage("a", "features/a.md"),
        makeGeneratedPage("b", "features/b.md"),
        makeGeneratedPage("c", "features/c.md"),
        makeGeneratedPage("d", "features/d.md"),
      ];
      const existingDocs = [
        { path: "features/a.md", content: "# Old A" },
        { path: "features/b.md", content: "# Old B" },
        { path: "features/c.md", content: "# Old C" },
        { path: "features/d.md", content: "# Old D" },
      ];

      const agent = {
        run: vi.fn(async (params: MergePromptParams): Promise<MergeDecision> => {
          currentConcurrent++;
          maxConcurrent = Math.max(maxConcurrent, currentConcurrent);
          // Simulate async work
          await new Promise((resolve) => setTimeout(resolve, 10));
          currentConcurrent--;
          return makeMergeDecision(params.outputPath, "use-generated");
        }),
      } as unknown as MergeAgent & { run: ReturnType<typeof vi.fn> };

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        2, // concurrency = 2
        onProgress,
      );

      expect(maxConcurrent).toBeLessThanOrEqual(2);
      expect(agent.run).toHaveBeenCalledTimes(4);
    });

    // ── Verbose logging ───────────────────────────────────────────────

    it("calls verbose logger when provided", async () => {
      const verboseMessages: string[] = [];
      const verbose = (msg: string) => verboseMessages.push(msg);

      const pages = [makeGeneratedPage("user-feature", "features/user.md")];
      const existingDocs = [
        { path: "features/user.md", content: "# Old" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "merge", {
            mergedContent: "# Merged",
          }),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
        verbose,
      );

      expect(verboseMessages.some((m) => m.includes("Phase 6"))).toBe(true);
      expect(
        verboseMessages.some((m) => m.includes("Phase 6 complete")),
      ).toBe(true);
    });

    // ── Write operations for unmatched deprecated docs ────────────────

    it("writes deprecated file to disk for unmatched mark-deprecated docs", async () => {
      const { mkdir: mockMkdir, writeFile: mockWriteFile } =
        await import("node:fs/promises");

      const pages: DocumentationPage[] = [];
      const existingDocs = [
        {
          path: "legacy/old.md",
          content: "# Old Feature\n\nLegacy content.",
        },
      ];
      const decisions = new Map([
        [
          "legacy/old.md",
          makeMergeDecision("legacy/old.md", "mark-deprecated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      expect(mockMkdir).toHaveBeenCalledWith(
        expect.stringContaining("legacy"),
        { recursive: true },
      );
      expect(mockWriteFile).toHaveBeenCalledWith(
        expect.stringContaining("legacy/old.md"),
        expect.stringContaining("DEPRECATED"),
        "utf-8",
      );
    });

    // ── Empty scenarios ───────────────────────────────────────────────

    it("handles empty pages array with existing docs", async () => {
      const pages: DocumentationPage[] = [];
      const existingDocs = [
        { path: "guides/setup.md", content: "# Setup" },
      ];
      const decisions = new Map([
        [
          "guides/setup.md",
          makeMergeDecision("guides/setup.md", "preserve-existing"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      // The unmatched existing doc should be preserved
      expect(result).toHaveLength(1);
      expect(result[0]!.content).toBe("# Setup");
    });

    it("handles pages with no existing docs (all new)", async () => {
      const pages = [
        makeGeneratedPage("user-feature", "features/user.md"),
        makeGeneratedPage("order-feature", "features/order.md"),
      ];
      const existingDocs: Array<{ path: string; content: string }> = [];
      const agent = makeMockMergeAgent(new Map());

      const result = await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      // No merge needed — all pages are new (added)
      expect(result).toHaveLength(2);
      expect(agent.run).not.toHaveBeenCalled();

      const mergeUpdate = progressUpdates.find((u) => u.mergeResult);
      expect(mergeUpdate!.mergeResult!.added).toBe(2);
      expect(mergeUpdate!.mergeResult!.preserved).toBe(0);
      expect(mergeUpdate!.mergeResult!.updated).toBe(0);
    });

    // ── Merge result totals ───────────────────────────────────────────

    it("reports correct merge result totals in progress", async () => {
      const pages = [
        makeGeneratedPage("user", "features/user.md"),
        makeGeneratedPage("order", "features/order.md"),
        makeGeneratedPage("new-feature", "features/new.md"),
      ];
      const existingDocs = [
        { path: "features/user.md", content: "# Old User" },
        { path: "features/order.md", content: "# Old Order" },
      ];
      const decisions = new Map([
        [
          "features/user.md",
          makeMergeDecision("features/user.md", "preserve-existing"),
        ],
        [
          "features/order.md",
          makeMergeDecision("features/order.md", "use-generated"),
        ],
      ]);
      const agent = makeMockMergeAgent(decisions);

      await runMergePhase(
        agent,
        pages,
        existingDocs,
        "/project/docs",
        "/project/src",
        5,
        onProgress,
      );

      const mergeUpdate = progressUpdates.find((u) => u.mergeResult);
      expect(mergeUpdate!.mergeResult).toEqual({
        preserved: 1,
        updated: 1,
        added: 1,
      });
    });
  });
});
