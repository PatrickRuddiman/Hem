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
  it("logs provider and model info line on construction", () => {
    const log = vi.fn();
    new LogDashboard(
      createProgressState({
        providerLabel: "Anthropic",
        modelLabel: "anthropic/claude-sonnet-4",
      }),
      log,
    );

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "[info] Provider: Anthropic, Model: anthropic/claude-sonnet-4",
    );
  });

  it("logs correct provider and model for OpenCode Zen on construction", () => {
    const log = vi.fn();
    new LogDashboard(
      createProgressState({
        providerLabel: "OpenCode Zen",
        modelLabel: "opencode/gpt-5-nano",
      }),
      log,
    );

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "[info] Provider: OpenCode Zen, Model: opencode/gpt-5-nano",
    );
  });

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
      phase: "exploration",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });

    expect(log).toHaveBeenCalledWith(
      "[grouping] 12 groups (8 feature, 4 layer)",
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
      indexFiles: ["index.md", "architecture.md"],
      completedAt: 1154000,
      totalPages: 14,
    });

    expect(log).toHaveBeenCalledWith(
      "[indexing] Generated index.md, architecture.md",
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
          groupId: "user-feature",
          label: "UserController",
          status: "generating",
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Starting UserController...",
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
            groupId: "user-feature",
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
          groupId: "user-feature",
          label: "UserController",
          status: "generating",
        },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      groupStatuses: [
        {
          groupId: "user-feature",
          label: "UserController",
          status: "completed",
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Completed UserController",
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
            groupId: "payment-feature",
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
          groupId: "payment-feature",
          label: "API rate limit exceeded",
          status: "generating",
        },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      groupStatuses: [
        {
          groupId: "payment-feature",
          label: "API rate limit exceeded",
          status: "failed",
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Failed API rate limit exceeded",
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
        groupId: "a",
        label: "A",
        status: "generating",
      },
    ];

    dashboard.updateState({ groupStatuses: statuses });
    dashboard.updateState({ groupStatuses: statuses });

    const startLogs = log.mock.calls.filter(
      (c) => c[0] === "[generation] Starting A...",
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
        groupId: "a",
        label: "A",
        status: "completed",
      },
    ];

    dashboard.updateState({ groupStatuses: statuses });
    dashboard.updateState({ groupStatuses: statuses });

    const completeLogs = log.mock.calls.filter(
      (c) => c[0] === "[generation] Completed A",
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
    log.mockClear();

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
    // grouping -> exploration
    dashboard.updateState({
      phase: "exploration",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });
    // exploration group starts
    dashboard.updateState({
      explorationStatuses: [
        { groupId: "x", label: "X Group", status: "generating" },
      ],
    });
    // exploration group completes
    dashboard.updateState({
      explorationStatuses: [
        { groupId: "x", label: "X Group", status: "completed" },
      ],
    });
    // exploration -> generation
    dashboard.updateState({ phase: "generation" });
    // group starts
    dashboard.updateState({
      groupStatuses: [
        { groupId: "a", label: "A", status: "generating" },
      ],
    });
    // group completes
    dashboard.updateState({
      groupStatuses: [
        { groupId: "a", label: "A", status: "completed" },
      ],
      completedSessions: 1,
    });
    // generation -> organization
    dashboard.updateState({ phase: "organization" });
    // organization -> crossref
    dashboard.updateState({ phase: "crossref" });
    // crossref -> architecture
    dashboard.updateState({ phase: "architecture" });
    // architecture -> indexing
    dashboard.updateState({ phase: "indexing" });
    // indexing -> complete
    dashboard.updateState({
      phase: "complete",
      indexFiles: ["index.md", "architecture.md"],
      completedAt: 1154000,
      totalPages: 14,
    });

    expect(log.mock.calls.map((c) => c[0])).toEqual([
      "[info] Provider: Anthropic, Model: anthropic/claude-sonnet-4",
      "[discovery] Found 47 files (3 binary skipped)",
      "[grouping] 12 groups (8 feature, 4 layer)",
      "[exploration] Starting X Group...",
      "[exploration] Completed X Group",
      "[exploration] 1/1 groups explored",
      "[generation] Starting A...",
      "[generation] Completed A",
      "[indexing] Generated index.md, architecture.md",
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
        { groupId: "a", label: "A", status: "generating" },
        { groupId: "b", label: "B", status: "generating" },
        { groupId: "c", label: "C", status: "completed" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[generation] Starting A...");
    expect(log).toHaveBeenCalledWith("[generation] Starting B...");
    expect(log).toHaveBeenCalledWith("[generation] Completed C");
    expect(log).toHaveBeenCalledTimes(4);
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
    log.mockClear();

    dashboard.updateState({
      phase: "grouping",
      totalFiles: 47,
      binaryFilesSkipped: 3,
    });

    dashboard.updateState({
      phase: "exploration",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });

    dashboard.updateState({
      phase: "generation",
      explorationStatuses: [],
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
        { groupId: "user", label: "User", status: "generating" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[generation] Starting User...");

    dashboard.updateState({
      groupStatuses: [
        { groupId: "user", label: "User", status: "completed" },
      ],
    });

    expect(log).toHaveBeenCalledWith("[generation] Completed User");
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
          { groupId: "a", label: "A", status: "completed" },
          { groupId: "b", label: "B", status: "completed" },
          { groupId: "c", label: "C", status: "completed" },
          { groupId: "d", label: "D", status: "completed" },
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
          { groupId: "a", label: "A", status: "completed" },
          { groupId: "b", label: "B", status: "failed" },
          { groupId: "c", label: "C", status: "completed" },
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
        { groupId: "user-feature", label: "User Feature", status: "generating" },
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
          { groupId: "user-feature", label: "User Feature", status: "generating" },
        ],
      }),
      log,
    );
    // Mark as started first
    dashboard.updateState({
      explorationStatuses: [
        { groupId: "user-feature", label: "User Feature", status: "generating" },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      explorationStatuses: [
        { groupId: "user-feature", label: "User Feature", status: "completed" },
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
          { groupId: "payment-feature", label: "Payment Feature", status: "generating" },
        ],
      }),
      log,
    );
    dashboard.updateState({
      explorationStatuses: [
        { groupId: "payment-feature", label: "Payment Feature", status: "generating" },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      explorationStatuses: [
        {
          groupId: "payment-feature",
          label: "Payment Feature",
          status: "failed",
          error: "LLM request timed out",
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[exploration] Failed Payment Feature: LLM request timed out",
    );
  });

  it("logs exploration group failure without error when error is undefined", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "exploration",
        explorationStatuses: [
          { groupId: "payment-feature", label: "Payment Feature", status: "generating" },
        ],
      }),
      log,
    );
    dashboard.updateState({
      explorationStatuses: [
        { groupId: "payment-feature", label: "Payment Feature", status: "generating" },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      explorationStatuses: [
        { groupId: "payment-feature", label: "Payment Feature", status: "failed" },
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
      { groupId: "a", label: "A", status: "generating" },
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
      { groupId: "a", label: "A", status: "completed" },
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
          { groupId: "a", label: "A", status: "completed" },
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
        { groupId: "user", label: "User Feature", status: "generating" },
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
    // grouping -> exploration
    dashboard.updateState({
      phase: "exploration",
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });
    // exploration group starts
    dashboard.updateState({
      explorationStatuses: [
        { groupId: "a", label: "A Group", status: "generating" },
      ],
    });
    // exploration group completes
    dashboard.updateState({
      explorationStatuses: [
        { groupId: "a", label: "A Group", status: "completed" },
      ],
    });
    // exploration -> generation
    dashboard.updateState({ phase: "generation" });
    // generation -> organization
    dashboard.updateState({ phase: "organization" });
    // organization -> crossref
    dashboard.updateState({ phase: "crossref" });
    // crossref -> architecture
    dashboard.updateState({ phase: "architecture" });
    // architecture -> indexing
    dashboard.updateState({ phase: "indexing" });
    // indexing -> complete
    dashboard.updateState({
      phase: "complete",
      indexFiles: ["index.md"],
      completedAt: 1154000,
      totalPages: 14,
    });

    expect(log.mock.calls.map((c) => c[0])).toEqual([
      "[info] Provider: Anthropic, Model: anthropic/claude-sonnet-4",
      "[discovery] Found 47 files",
      "[grouping] 12 groups (8 feature, 4 layer)",
      "[exploration] Starting A Group...",
      "[exploration] Completed A Group",
      "[exploration] 1/1 groups explored",
      "[indexing] Generated index.md",
      "Done: 14 pages generated in 2m 34s",
    ]);
  });
});

// ══════════════════════════════════════════════════════════════════════
// Sub-Agent Progress Logging Tests
// ══════════════════════════════════════════════════════════════════════

describe("progress — LogDashboard sub-agent progress", () => {
  it("logs generation group start with agent count when multi-agent", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 3 }),
      log,
    );

    dashboard.updateState({
      groupStatuses: [
        {
          groupId: "user-feature",
          label: "UserController",
          status: "generating",
          subAgentProgress: { completed: 0, total: 4 },
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Starting UserController... (4 agents)",
    );
  });

  it("logs generation group completion with agent count when multi-agent", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 3,
        groupStatuses: [
          {
            groupId: "user-feature",
            label: "UserController",
            status: "generating",
            subAgentProgress: { completed: 0, total: 4 },
          },
        ],
      }),
      log,
    );
    dashboard.updateState({
      groupStatuses: [
        {
          groupId: "user-feature",
          label: "UserController",
          status: "generating",
          subAgentProgress: { completed: 0, total: 4 },
        },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      groupStatuses: [
        {
          groupId: "user-feature",
          label: "UserController",
          status: "completed",
          subAgentProgress: { completed: 4, total: 4 },
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Completed UserController (4/4 agents)",
    );
  });

  it("logs generation group failure with agent count when multi-agent", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "generation",
        totalPages: 3,
        groupStatuses: [
          {
            groupId: "payment",
            label: "PaymentController",
            status: "generating",
            subAgentProgress: { completed: 0, total: 4 },
          },
        ],
      }),
      log,
    );
    dashboard.updateState({
      groupStatuses: [
        {
          groupId: "payment",
          label: "PaymentController",
          status: "generating",
          subAgentProgress: { completed: 0, total: 4 },
        },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      groupStatuses: [
        {
          groupId: "payment",
          label: "PaymentController",
          status: "failed",
          subAgentProgress: { completed: 1, total: 4 },
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[generation] Failed PaymentController (1/4 agents)",
    );
  });

  it("does not include agent info in log when subAgentProgress total is 1", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "generation", totalPages: 1 }),
      log,
    );

    dashboard.updateState({
      groupStatuses: [
        {
          groupId: "a",
          label: "A",
          status: "generating",
          subAgentProgress: { completed: 0, total: 1 },
        },
      ],
    });

    expect(log).toHaveBeenCalledWith("[generation] Starting A...");
  });

  it("logs exploration group start with agent count when multi-agent", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({ phase: "exploration" }),
      log,
    );

    dashboard.updateState({
      explorationStatuses: [
        {
          groupId: "user-feature",
          label: "User Feature",
          status: "generating",
          subAgentProgress: { completed: 0, total: 6 },
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[exploration] Starting User Feature... (6 agents)",
    );
  });

  it("logs exploration group completion with agent count when multi-agent", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "exploration",
        explorationStatuses: [
          {
            groupId: "user-feature",
            label: "User Feature",
            status: "generating",
            subAgentProgress: { completed: 0, total: 6 },
          },
        ],
      }),
      log,
    );
    dashboard.updateState({
      explorationStatuses: [
        {
          groupId: "user-feature",
          label: "User Feature",
          status: "generating",
          subAgentProgress: { completed: 0, total: 6 },
        },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      explorationStatuses: [
        {
          groupId: "user-feature",
          label: "User Feature",
          status: "completed",
          subAgentProgress: { completed: 6, total: 6 },
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[exploration] Completed User Feature (6/6 agents)",
    );
  });

  it("logs exploration group failure with agent count and error when multi-agent", () => {
    const log = vi.fn();
    const dashboard = new LogDashboard(
      createProgressState({
        phase: "exploration",
        explorationStatuses: [
          {
            groupId: "payment",
            label: "Payment Feature",
            status: "generating",
            subAgentProgress: { completed: 0, total: 4 },
          },
        ],
      }),
      log,
    );
    dashboard.updateState({
      explorationStatuses: [
        {
          groupId: "payment",
          label: "Payment Feature",
          status: "generating",
          subAgentProgress: { completed: 0, total: 4 },
        },
      ],
    });
    log.mockClear();

    dashboard.updateState({
      explorationStatuses: [
        {
          groupId: "payment",
          label: "Payment Feature",
          status: "failed",
          error: "All 4 sub-agents failed",
          subAgentProgress: { completed: 0, total: 4 },
        },
      ],
    });

    expect(log).toHaveBeenCalledWith(
      "[exploration] Failed Payment Feature (0/4 agents): All 4 sub-agents failed",
    );
  });
});
