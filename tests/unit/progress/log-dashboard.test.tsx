import { describe, it, expect, vi } from "vitest";
import { LogDashboard } from "../../../src/progress.js";
import type { GroupStatus } from "../../../src/types.js";
import { createProgressState } from "./_fixtures.js";

/*
 * Tests for src/progress.tsx — LogDashboard (T049)
 *
 * Verifies that:
 *   - LogDashboard logs phase transitions with correct messages
 *   - Group start/complete/fail events are logged once
 *   - Full pipeline lifecycle produces correct log sequence
 *   - Verbose mode suppresses phase logs but keeps group + summary logs
 *   - waitUntilExit resolves immediately
 */

describe("progress — LogDashboard (T049)", () => {
  it("logs discovery phase transition with file count", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "discovery", totalFiles: 0 }),
      log,
    );

    dashboard.updateState({
      phase: "grouping",
      totalFiles: 47,
      binaryFilesSkipped: 3,
    });

    expect(log).toHaveBeenCalledWith(
      "[discovery] Found 47 files (3 binary skipped)",
    );
  });

  it("logs discovery without binary count when zero", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "discovery", totalFiles: 0 }),
      log,
    );

    dashboard.updateState({
      phase: "grouping",
      totalFiles: 30,
      binaryFilesSkipped: 0,
    });

    expect(log).toHaveBeenCalledWith("[discovery] Found 30 files");
  });

  it("logs grouping phase transition with group counts", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "grouping" }),
      log,
    );

    dashboard.updateState({
      phase: "planning",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });

    expect(log).toHaveBeenCalledWith(
      "[grouping] 12 groups (8 feature, 4 layer)",
    );
  });

  it("logs planning phase transition with page count", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "planning" }),
      log,
    );

    dashboard.updateState({ phase: "generation", totalPages: 14 });

    expect(log).toHaveBeenCalledWith(
      "[planning] 14 documentation pages planned",
    );
  });

  it("logs dedup phase transition with duplicate count", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "dedup" }),
      log,
    );

    dashboard.updateState({
      phase: "indexing",
      dedupResult: { duplicatesFound: 5 },
    });

    expect(log).toHaveBeenCalledWith(
      "[dedup] 5 duplicate concepts consolidated",
    );
  });

  it("logs indexing phase transition with generated files", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "indexing" }),
      log,
    );

    dashboard.updateState({
      phase: "complete",
      indexFiles: ["index.md", "architecture.md", "topic-index.md"],
      completedAt: 1154000,
      totalPages: 14,
    });

    expect(log).toHaveBeenCalledWith(
      "[indexing] Generated index.md, architecture.md, topic-index.md",
    );
  });

  it("logs Done message on complete phase", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "indexing",
        totalPages: 14,
        startedAt: 1000000,
      }),
      log,
    );

    dashboard.updateState({
      phase: "complete",
      completedAt: 1154000,
      indexFiles: ["index.md"],
    });

    expect(log).toHaveBeenCalledWith("Done: 14 pages generated in 2m 34s");
  });

  it("logs Done message on error phase", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 14,
        failedSessions: 2,
        startedAt: 1000000,
      }),
      log,
    );

    dashboard.updateState({
      phase: "error",
      completedAt: 1060000,
    });

    expect(log).toHaveBeenCalledWith("Done: 12 pages generated in 1m 0s");
  });

  it("logs generation group start", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 3 }),
      log,
    );

    dashboard.updateState({
      groupStatuses: [
        {
          topicId: "user-feature",
          outputPath: "features/user.md",
          label: "UserController",
          status: "generating",
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Starting features/user.md...",
    );
  });

  it("logs generation group completion", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 3,
        groupStatuses: [
          {
            topicId: "user-feature",
            outputPath: "features/user.md",
            label: "UserController",
            status: "generating",
          },
        ],
      }),
      log,
    );
    // Mark as started first
    dashboard.updateState({
      groupStatuses: [
        {
          topicId: "user-feature",
          outputPath: "features/user.md",
          label: "UserController",
          status: "generating",
        },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      groupStatuses: [
        {
          topicId: "user-feature",
          outputPath: "features/user.md",
          label: "UserController",
          status: "completed",
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Completed features/user.md",
    );
  });

  it("logs generation group failure with label", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 3,
        groupStatuses: [
          {
            topicId: "payment-feature",
            outputPath: "features/payment.md",
            label: "API rate limit exceeded",
            status: "generating",
          },
        ],
      }),
      log,
    );
    // Mark as started
    dashboard.updateState({
      groupStatuses: [
        {
          topicId: "payment-feature",
          outputPath: "features/payment.md",
          label: "API rate limit exceeded",
          status: "generating",
        },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      groupStatuses: [
        {
          topicId: "payment-feature",
          outputPath: "features/payment.md",
          label: "API rate limit exceeded",
          status: "failed",
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Failed features/payment.md: API rate limit exceeded",
    );
  });

  it("does not log the same group start twice", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 1 }),
      log,
    );

    const statuses: GroupStatus[] = [
      {
        topicId: "a",
        outputPath: "a.md",
        label: "A",
        status: "generating",
      },
    ];

    dashboard.updateState({ groupStatuses: statuses });
    dashboard.updateState({ groupStatuses: statuses });

    const startLogs = log.mock.calls.filter(
      (c) => c[0] === "[generation] Starting a.md...",
    );
    expect(startLogs).toHaveLength(1);
  });

  it("does not log the same group completion twice", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 1 }),
      log,
    );

    const statuses: GroupStatus[] = [
      {
        topicId: "a",
        outputPath: "a.md",
        label: "A",
        status: "completed",
      },
    ];

    dashboard.updateState({ groupStatuses: statuses });
    dashboard.updateState({ groupStatuses: statuses });

    const completeLogs = log.mock.calls.filter(
      (c) => c[0] === "[generation] Completed a.md",
    );
    expect(completeLogs).toHaveLength(1);
  });

  it("waitUntilExit resolves immediately", async () => {
    const dashboard = new LogDashboard(createProgressState());
    const result = await dashboard.waitUntilExit();
    expect(result).toBeUndefined();
  });

  it("does not emit logs when phase doesn't change", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "discovery" }),
      log,
    );

    dashboard.updateState({ totalFiles: 10 });

    expect(log).not.toHaveBeenCalled();
  });

  it("handles full pipeline lifecycle", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "discovery",
        startedAt: 1000000,
      }),
      log,
    );

    // discovery -> grouping
    dashboard.updateState({
      phase: "grouping",
      totalFiles: 47,
      binaryFilesSkipped: 3,
    });
    // grouping -> planning
    dashboard.updateState({
      phase: "planning",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });
    // planning -> generation
    dashboard.updateState({ phase: "generation", totalPages: 14 });
    // group starts
    dashboard.updateState({
      groupStatuses: [
        { topicId: "a", outputPath: "features/a.md", label: "A", status: "generating" },
      ],
    });
    // group completes
    dashboard.updateState({
      groupStatuses: [
        { topicId: "a", outputPath: "features/a.md", label: "A", status: "completed" },
      ],
      completedSessions: 1,
    });
    // generation -> dedup
    dashboard.updateState({ phase: "dedup" });
    // dedup -> indexing
    dashboard.updateState({
      phase: "indexing",
      dedupResult: { duplicatesFound: 2 },
    });
    // indexing -> complete
    dashboard.updateState({
      phase: "complete",
      indexFiles: ["index.md", "architecture.md", "topic-index.md"],
      completedAt: 1154000,
    });

    expect(log.mock.calls.map((c) => c[0])).toEqual([
      "[discovery] Found 47 files (3 binary skipped)",
      "[grouping] 12 groups (8 feature, 4 layer)",
      "[planning] 14 documentation pages planned",
      "[generation] Starting features/a.md...",
      "[generation] Completed features/a.md",
      "[dedup] 2 duplicate concepts consolidated",
      "[indexing] Generated index.md, architecture.md, topic-index.md",
      "Done: 14 pages generated in 2m 34s",
    ]);
  });

  it("handles multiple groups changing status in single update", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 3 }),
      log,
    );

    dashboard.updateState({
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "generating" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "generating" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "completed" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[generation] Starting a.md...");
    expect(log).toHaveBeenCalledWith("[generation] Starting b.md...");
    expect(log).toHaveBeenCalledWith("[generation] Completed c.md");
    expect(log).toHaveBeenCalledTimes(3);
  });

  it("returns same interface shape as Ink dashboard", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(createProgressState(), log);
    expect(typeof dashboard.updateState).toBe("function");
    expect(typeof dashboard.waitUntilExit).toBe("function");
  });

  it("defaults to console.log when no logger provided", () => {
    const dashboard = new LogDashboard(createProgressState());
    // Just verify construction doesn't throw
    expect(dashboard).toBeDefined();
  });

  it("logs Done with '...' when completedAt is undefined on error", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 5,
        failedSessions: 0,
        startedAt: 1000000,
      }),
      log,
    );

    dashboard.updateState({ phase: "error" });

    expect(log).toHaveBeenCalledWith("Done: 5 pages generated in ...");
  });

  // ── Verbose mode tests ──────────────────────────────────────────────

  it("suppresses phase transition logs when verbose is true", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "discovery", totalFiles: 0 }),
      log,
      true, // verbose
    );

    dashboard.updateState({
      phase: "grouping",
      totalFiles: 47,
      binaryFilesSkipped: 3,
    });

    dashboard.updateState({
      phase: "planning",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });

    dashboard.updateState({
      phase: "generation",
      totalPages: 12,
    });

    // No phase transition logs should have been emitted
    expect(log).not.toHaveBeenCalled();
  });

  it("still emits terminal summary when verbose is true", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 5,
        failedSessions: 0,
        startedAt: 1000000,
      }),
      log,
      true, // verbose
    );

    dashboard.updateState({
      phase: "complete",
      completedAt: 1060000,
    });

    expect(log).toHaveBeenCalledWith("Done: 5 pages generated in 1m 0s");
  });

  it("still emits group status changes when verbose is true", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 1 }),
      log,
      true, // verbose
    );

    dashboard.updateState({
      groupStatuses: [
        { topicId: "user", outputPath: "features/user.md", label: "User", status: "generating" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[generation] Starting features/user.md...");

    dashboard.updateState({
      groupStatuses: [
        { topicId: "user", outputPath: "features/user.md", label: "User", status: "completed" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[generation] Completed features/user.md");
  });

  // ── Merge phase logging tests (T035) ────────────────────────────────

  it("logs merge phase transition with result counts", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "merge" }),
      log,
    );

    dashboard.updateState({
      phase: "indexing",
      mergeResult: { preserved: 3, updated: 5, added: 2 },
    });

    expect(log).toHaveBeenCalledWith(
      "[merge] Preserved: 3 | Updated: 5 | Added: 2",
    );
  });

  it("does not log merge phase when mergeResult is undefined", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "merge" }),
      log,
    );

    dashboard.updateState({
      phase: "indexing",
    });

    // No merge log should be emitted without mergeResult
    const mergeLogs = log.mock.calls.filter(
      (c) => typeof c[0] === "string" && (c[0] as string).startsWith("[merge]"),
    );
    expect(mergeLogs).toHaveLength(0);
  });

  it("logs merge phase with zero counts", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "merge" }),
      log,
    );

    dashboard.updateState({
      phase: "indexing",
      mergeResult: { preserved: 0, updated: 0, added: 0 },
    });

    expect(log).toHaveBeenCalledWith(
      "[merge] Preserved: 0 | Updated: 0 | Added: 0",
    );
  });

  it("suppresses merge phase log when verbose is true", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "merge" }),
      log,
      true, // verbose
    );

    dashboard.updateState({
      phase: "indexing",
      mergeResult: { preserved: 1, updated: 2, added: 3 },
    });

    const mergeLogs = log.mock.calls.filter(
      (c) => typeof c[0] === "string" && (c[0] as string).startsWith("[merge]"),
    );
    expect(mergeLogs).toHaveLength(0);
  });

  it("includes merge phase in full pipeline lifecycle", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "discovery",
        startedAt: 1000000,
      }),
      log,
    );

    // discovery -> grouping
    dashboard.updateState({
      phase: "grouping",
      totalFiles: 47,
      binaryFilesSkipped: 0,
    });
    // grouping -> planning
    dashboard.updateState({
      phase: "planning",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });
    // planning -> generation
    dashboard.updateState({ phase: "generation", totalPages: 14 });
    // generation -> dedup
    dashboard.updateState({ phase: "dedup" });
    // dedup -> merge
    dashboard.updateState({
      phase: "merge",
      dedupResult: { duplicatesFound: 2 },
    });
    // merge -> indexing
    dashboard.updateState({
      phase: "indexing",
      mergeResult: { preserved: 3, updated: 5, added: 6 },
    });
    // indexing -> complete
    dashboard.updateState({
      phase: "complete",
      indexFiles: ["index.md"],
      completedAt: 1154000,
    });

    expect(log.mock.calls.map((c) => c[0])).toEqual([
      "[discovery] Found 47 files",
      "[grouping] 12 groups (8 feature, 4 layer)",
      "[planning] 14 documentation pages planned",
      "[dedup] 2 duplicate concepts consolidated",
      "[merge] Preserved: 3 | Updated: 5 | Added: 6",
      "[indexing] Generated index.md",
      "Done: 14 pages generated in 2m 34s",
    ]);
  });
});

// ══════════════════════════════════════════════════════════════════════
// Exploration Phase Logging Tests (T038)
// ══════════════════════════════════════════════════════════════════════

describe("progress — LogDashboard exploration phase (T038)", () => {
  it("logs exploration phase transition with group count", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "exploration",
        explorationStatuses: [
          { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
          { topicId: "b", outputPath: "b.md", label: "B", status: "completed" },
          { topicId: "c", outputPath: "c.md", label: "C", status: "completed" },
          { topicId: "d", outputPath: "d.md", label: "D", status: "completed" },
        ],
      }),
      log,
    );

    dashboard.updateState({ phase: "generation" });

    expect(log).toHaveBeenCalledWith("[exploration] 4/4 groups explored");
  });

  it("logs exploration phase transition with failed count", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "exploration",
        explorationStatuses: [
          { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
          { topicId: "b", outputPath: "b.md", label: "B", status: "failed" },
          { topicId: "c", outputPath: "c.md", label: "C", status: "completed" },
        ],
      }),
      log,
    );

    dashboard.updateState({ phase: "generation" });

    expect(log).toHaveBeenCalledWith("[exploration] 2/3 groups explored (1 failed)");
  });

  it("logs exploration group start", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "exploration" }),
      log,
    );

    dashboard.updateState({
      explorationStatuses: [
        { topicId: "user-feature", outputPath: "features/user.md", label: "User Feature", status: "generating" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[exploration] Starting User Feature...");
  });

  it("logs exploration group completion", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "exploration",
        explorationStatuses: [
          { topicId: "user-feature", outputPath: "features/user.md", label: "User Feature", status: "generating" },
        ],
      }),
      log,
    );
    // Mark as started first
    dashboard.updateState({
      explorationStatuses: [
        { topicId: "user-feature", outputPath: "features/user.md", label: "User Feature", status: "generating" },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      explorationStatuses: [
        { topicId: "user-feature", outputPath: "features/user.md", label: "User Feature", status: "completed" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[exploration] Completed User Feature");
  });

  it("logs exploration group failure", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "exploration",
        explorationStatuses: [
          { topicId: "payment-feature", outputPath: "features/payment.md", label: "Payment Feature", status: "generating" },
        ],
      }),
      log,
    );
    dashboard.updateState({
      explorationStatuses: [
        { topicId: "payment-feature", outputPath: "features/payment.md", label: "Payment Feature", status: "generating" },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      explorationStatuses: [
        { topicId: "payment-feature", outputPath: "features/payment.md", label: "Payment Feature", status: "failed" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[exploration] Failed Payment Feature");
  });

  it("does not log the same exploration group start twice", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "exploration" }),
      log,
    );

    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "a.md", label: "A", status: "generating" },
    ];

    dashboard.updateState({ explorationStatuses: statuses });
    dashboard.updateState({ explorationStatuses: statuses });

    const startLogs = log.mock.calls.filter(
      (c) => c[0] === "[exploration] Starting A...",
    );
    expect(startLogs).toHaveLength(1);
  });

  it("does not log the same exploration group completion twice", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "exploration" }),
      log,
    );

    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
    ];

    dashboard.updateState({ explorationStatuses: statuses });
    dashboard.updateState({ explorationStatuses: statuses });

    const completeLogs = log.mock.calls.filter(
      (c) => c[0] === "[exploration] Completed A",
    );
    expect(completeLogs).toHaveLength(1);
  });

  it("suppresses exploration phase log when verbose is true", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "exploration",
        explorationStatuses: [
          { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        ],
      }),
      log,
      true, // verbose
    );

    dashboard.updateState({ phase: "generation" });

    const explorationLogs = log.mock.calls.filter(
      (c) => typeof c[0] === "string" && (c[0] as string).startsWith("[exploration]"),
    );
    expect(explorationLogs).toHaveLength(0);
  });

  it("still emits exploration group status changes when verbose is true", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "exploration" }),
      log,
      true, // verbose
    );

    dashboard.updateState({
      explorationStatuses: [
        { topicId: "user", outputPath: "features/user.md", label: "User Feature", status: "generating" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[exploration] Starting User Feature...");
  });

  it("includes exploration phase in full pipeline lifecycle", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "discovery",
        startedAt: 1000000,
      }),
      log,
    );

    // discovery -> grouping
    dashboard.updateState({
      phase: "grouping",
      totalFiles: 47,
      binaryFilesSkipped: 0,
    });
    // grouping -> planning
    dashboard.updateState({
      phase: "planning",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });
    // planning -> exploration
    dashboard.updateState({
      phase: "exploration",
      totalPages: 14,
      explorationStatuses: [],
    });
    // exploration group starts
    dashboard.updateState({
      explorationStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A Group", status: "generating" },
      ],
    });
    // exploration group completes
    dashboard.updateState({
      explorationStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A Group", status: "completed" },
      ],
    });
    // exploration -> generation
    dashboard.updateState({ phase: "generation" });
    // generation -> dedup
    dashboard.updateState({ phase: "dedup" });
    // dedup -> merge
    dashboard.updateState({
      phase: "merge",
      dedupResult: { duplicatesFound: 2 },
    });
    // merge -> indexing
    dashboard.updateState({
      phase: "indexing",
      mergeResult: { preserved: 1, updated: 2, added: 3 },
    });
    // indexing -> complete
    dashboard.updateState({
      phase: "complete",
      indexFiles: ["index.md"],
      completedAt: 1154000,
    });

    expect(log.mock.calls.map((c) => c[0])).toEqual([
      "[discovery] Found 47 files",
      "[grouping] 12 groups (8 feature, 4 layer)",
      "[planning] 14 documentation pages planned",
      "[exploration] Starting A Group...",
      "[exploration] Completed A Group",
      "[exploration] 1/1 groups explored",
      "[dedup] 2 duplicate concepts consolidated",
      "[merge] Preserved: 1 | Updated: 2 | Added: 3",
      "[indexing] Generated index.md",
      "Done: 14 pages generated in 2m 34s",
    ]);
  });
});
