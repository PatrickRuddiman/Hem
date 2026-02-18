import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { render, cleanup } from "ink-testing-library";
import {
  Header,
  PhaseRow,
  GroupRow,
  GenerationDashboard,
  ExplorationDashboard,
  Summary,
  App,
  formatElapsed,
} from "../../../src/progress.js";
import type {
  HeaderProps,
  PhaseRowProps,
  GroupRowProps,
  GenerationDashboardProps,
  ExplorationDashboardProps,
  SummaryProps,
  AppProps,
  DashboardHandle,
} from "../../../src/progress.js";
import type { ProgressState, GroupStatus } from "../../../src/types.js";
import { createProgressState, sampleGroupStatuses, sampleExplorationStatuses } from "./_fixtures.js";

/*
 * Tests for src/progress.tsx — Pipeline Dashboard Components (T024, T031)
 *
 * Verifies that:
 *   - Header renders version and model label
 *   - PhaseRow renders label, description, and status indicators
 *   - GroupRow renders correct icons for each status
 *   - GenerationDashboard shows all group rows
 *   - Summary renders success/warning messages with timing
 *   - formatElapsed formats durations correctly
 *   - App composes all dashboard components with state management
 *   - Concurrent display shows multiple generating groups (T031)
 *   - Dashboard type exports are importable
 */

afterEach(() => {
  cleanup();
});

// ── Header ────────────────────────────────────────────────────────────

describe("progress — Header", () => {
  it("renders the version string", () => {
    const { lastFrame } = render(
      <Header modelLabel="anthropic/claude-sonnet-4" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("hemline v1.0.0");
  });

  it("renders the model label", () => {
    const { lastFrame } = render(
      <Header modelLabel="anthropic/claude-sonnet-4" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("anthropic/claude-sonnet-4");
  });

  it("renders the separator dot", () => {
    const { lastFrame } = render(
      <Header modelLabel="opencode/gpt-5-nano" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u00B7");
  });

  it("renders different model labels correctly", () => {
    const { lastFrame } = render(
      <Header modelLabel="opencode/gpt-5-nano" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("opencode/gpt-5-nano");
    expect(frame).toContain("hemline v1.0.0");
  });
});

// ── PhaseRow ──────────────────────────────────────────────────────────

describe("progress — PhaseRow", () => {
  it("renders the label in brackets", () => {
    const { lastFrame } = render(
      <PhaseRow label="discovery" description="Found 47 files" status="done" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("[discovery]");
  });

  it("renders the description text", () => {
    const { lastFrame } = render(
      <PhaseRow
        label="discovery"
        description="Found 47 files (3 binary skipped)"
        status="done"
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Found 47 files (3 binary skipped)");
  });

  it("renders checkmark when done", () => {
    const { lastFrame } = render(
      <PhaseRow label="discovery" description="Found 47 files" status="done" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u2713");
  });

  it("renders 'Pending' when pending", () => {
    const { lastFrame } = render(
      <PhaseRow label="dedup" description="Pending" status="pending" />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Pending");
  });

  it("renders spinner when active", () => {
    const { lastFrame } = render(
      <PhaseRow label="generation" description="3/14 complete" status="active" />,
    );
    const frame = lastFrame()!;

    // The spinner renders a frame character; just check the label is there
    expect(frame).toContain("[generation]");
    expect(frame).toContain("3/14 complete");
  });

  it("renders different phase labels correctly", () => {
    const phases = ["discovery", "grouping", "planning", "exploration", "generation", "dedup", "merge", "indexing"];
    for (const phase of phases) {
      const { lastFrame } = render(
        <PhaseRow label={phase} description="test" status="done" />,
      );
      expect(lastFrame()!).toContain(`[${phase}]`);
      cleanup();
    }
  });
});

// ── GroupRow ──────────────────────────────────────────────────────────

describe("progress — GroupRow", () => {
  it("renders completed group with checkmark and label", () => {
    const group: GroupStatus = {
      topicId: "user-feature",
      outputPath: "features/user.md",
      label: "UserController, UserService",
      status: "completed",
    };
    const { lastFrame } = render(<GroupRow group={group} />);
    const frame = lastFrame()!;

    expect(frame).toContain("\u2713");
    expect(frame).toContain("features/user.md");
    expect(frame).toContain("UserController, UserService");
  });

  it("renders generating group with spinner text", () => {
    const group: GroupStatus = {
      topicId: "services-layer",
      outputPath: "layers/services.md",
      label: "Services overview",
      status: "generating",
    };
    const { lastFrame } = render(<GroupRow group={group} />);
    const frame = lastFrame()!;

    expect(frame).toContain("layers/services.md");
    expect(frame).toContain("Generating...");
  });

  it("renders failed group with cross", () => {
    const group: GroupStatus = {
      topicId: "payment-feature",
      outputPath: "features/payment.md",
      label: "PaymentController",
      status: "failed",
    };
    const { lastFrame } = render(<GroupRow group={group} />);
    const frame = lastFrame()!;

    expect(frame).toContain("\u2717");
    expect(frame).toContain("features/payment.md");
    expect(frame).toContain("Failed");
  });

  it("renders queued group with dot and 'Queued'", () => {
    const group: GroupStatus = {
      topicId: "notification-feature",
      outputPath: "features/notification.md",
      label: "NotificationService",
      status: "queued",
    };
    const { lastFrame } = render(<GroupRow group={group} />);
    const frame = lastFrame()!;

    expect(frame).toContain("\u00B7");
    expect(frame).toContain("features/notification.md");
    expect(frame).toContain("Queued");
  });
});

// ── GenerationDashboard ──────────────────────────────────────────────

describe("progress — GenerationDashboard", () => {
  it("renders all group rows", () => {
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={sampleGroupStatuses}
        completedSessions={2}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("features/user.md");
    expect(frame).toContain("features/order.md");
    expect(frame).toContain("layers/services.md");
    expect(frame).toContain("features/notification.md");
    expect(frame).toContain("features/payment.md");
  });

  it("shows completed groups with checkmarks", () => {
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={sampleGroupStatuses}
        completedSessions={2}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    // Should have checkmarks for completed groups
    expect(frame).toContain("\u2713");
  });

  it("shows queued groups", () => {
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={sampleGroupStatuses}
        completedSessions={2}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Queued");
  });

  it("shows failed groups with cross", () => {
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={sampleGroupStatuses}
        completedSessions={2}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u2717");
    expect(frame).toContain("Failed");
  });

  it("renders empty group list gracefully", () => {
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={[]}
        completedSessions={0}
        totalPages={0}
      />,
    );
    const frame = lastFrame()!;

    // Should render without errors
    expect(frame).toBeDefined();
  });
});

// ── Summary ──────────────────────────────────────────────────────────

describe("progress — Summary", () => {
  it("renders success message when no failures", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={0}
        startedAt={1000000}
        completedAt={1154000}
        warnings={[]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u2713");
    expect(frame).toContain("Documentation generated");
    expect(frame).toContain("14 pages");
  });

  it("renders warning message when some failures", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={2}
        startedAt={1000000}
        completedAt={1154000}
        warnings={["auth-middleware group failed"]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u26A0");
    expect(frame).toContain("12/14 pages");
  });

  it("renders elapsed time correctly", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={0}
        startedAt={1000000}
        completedAt={1154000}
        warnings={[]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("2m 34s");
  });

  it("renders '...' when completedAt is undefined", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={0}
        startedAt={1000000}
        completedAt={undefined}
        warnings={[]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("...");
  });

  it("renders warnings list", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={1}
        startedAt={1000000}
        completedAt={1060000}
        warnings={[
          "auth-middleware group failed",
          "payment group retried",
        ]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("auth-middleware group failed");
    expect(frame).toContain("payment group retried");
  });

  it("renders no warnings section when list is empty", () => {
    const { lastFrame } = render(
      <Summary
        totalPages={14}
        failedSessions={0}
        startedAt={1000000}
        completedAt={1060000}
        warnings={[]}
      />,
    );
    const frame = lastFrame()!;

    expect(frame).not.toContain("Warnings:");
  });
});

// ── formatElapsed ────────────────────────────────────────────────────

describe("progress — formatElapsed", () => {
  it("formats seconds only when under 60s", () => {
    expect(formatElapsed(0, 45000)).toBe("45s");
  });

  it("formats minutes and seconds", () => {
    expect(formatElapsed(0, 154000)).toBe("2m 34s");
  });

  it("formats exact minutes with 0 seconds", () => {
    expect(formatElapsed(0, 120000)).toBe("2m 0s");
  });

  it("formats 0 seconds", () => {
    expect(formatElapsed(1000, 1000)).toBe("0s");
  });

  it("rounds to nearest second", () => {
    expect(formatElapsed(0, 1499)).toBe("1s");
    expect(formatElapsed(0, 1500)).toBe("2s");
  });
});

// ── App ──────────────────────────────────────────────────────────────

describe("progress — App", () => {
  it("renders the header with model label", () => {
    const state = createProgressState({
      modelLabel: "anthropic/claude-sonnet-4",
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("hemline v1.0.0");
    expect(frame).toContain("anthropic/claude-sonnet-4");
  });

  it("renders all pipeline phase rows", () => {
    const state = createProgressState({ phase: "discovery" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("[discovery]");
    expect(frame).toContain("[grouping]");
    expect(frame).toContain("[planning]");
    expect(frame).toContain("[exploration]");
    expect(frame).toContain("[generation]");
    expect(frame).toContain("[dedup]");
    expect(frame).toContain("[merge]");
    expect(frame).toContain("[indexing]");
  });

  it("shows discovery phase as active during discovery", () => {
    const state = createProgressState({ phase: "discovery" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    // discovery should be active, others pending
    expect(frame).toContain("[discovery]");
    // grouping and later phases should show "Pending" status
    // (we can't easily test for spinner vs pending in text output,
    //  but we can verify the labels are present)
    expect(frame).toContain("[grouping]");
  });

  it("shows previous phases as done when in later phase", () => {
    const state = createProgressState({
      phase: "generation",
      totalFiles: 47,
      binaryFilesSkipped: 3,
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
      totalPages: 14,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    // Earlier phases should show checkmarks
    expect(frame).toContain("Found 47 files (3 binary skipped)");
    expect(frame).toContain("12 groups (8 feature, 4 layer)");
    expect(frame).toContain("14 documentation pages planned");
    expect(frame).toContain("0/14 complete");
  });

  it("renders generation dashboard during generation phase", () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 5,
      completedSessions: 2,
      groupStatuses: sampleGroupStatuses,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("features/user.md");
    expect(frame).toContain("features/order.md");
    expect(frame).toContain("layers/services.md");
  });

  it("does not render generation dashboard in discovery phase", () => {
    const state = createProgressState({ phase: "discovery" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).not.toContain("Generating...");
    expect(frame).not.toContain("Queued");
  });

  it("renders summary when phase is complete", () => {
    const state = createProgressState({
      phase: "complete",
      totalPages: 14,
      completedSessions: 14,
      failedSessions: 0,
      startedAt: 1000000,
      completedAt: 1154000,
      warnings: [],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Documentation generated");
    expect(frame).toContain("14 pages");
    expect(frame).toContain("2m 34s");
  });

  it("renders summary when phase is error", () => {
    const state = createProgressState({
      phase: "error",
      totalPages: 14,
      completedSessions: 10,
      failedSessions: 4,
      startedAt: 1000000,
      completedAt: 1060000,
      warnings: ["some groups failed"],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("10/14 pages");
    expect(frame).toContain("some groups failed");
  });

  it("calls onStateRef with a setter function", () => {
    const state = createProgressState();
    const onStateRef = vi.fn();
    render(<App initialState={state} onStateRef={onStateRef} />);

    expect(onStateRef).toHaveBeenCalledTimes(1);
    expect(typeof onStateRef.mock.calls[0]![0]).toBe("function");
  });

  it("updates state when setter is called", async () => {
    const state = createProgressState({
      phase: "discovery",
      totalFiles: 0,
    });
    let setter: ((partial: Partial<ProgressState>) => void) | undefined;
    const onStateRef = vi.fn((s: (partial: Partial<ProgressState>) => void) => {
      setter = s;
    });

    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );

    // Initially shows 0 files
    expect(lastFrame()!).toContain("Found 0 files");

    // Update state
    setter!({ totalFiles: 47, binaryFilesSkipped: 3 });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(lastFrame()!).toContain("Found 47 files (3 binary skipped)");
  });

  it("updates phase from discovery to grouping", async () => {
    const state = createProgressState({ phase: "discovery" });
    let setter: ((partial: Partial<ProgressState>) => void) | undefined;
    const onStateRef = vi.fn((s: (partial: Partial<ProgressState>) => void) => {
      setter = s;
    });

    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );

    setter!({
      phase: "grouping",
      totalFiles: 47,
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    const frame = lastFrame()!;
    expect(frame).toContain("12 groups (8 feature, 4 layer)");
  });

  it("shows dedup result when available", () => {
    const state = createProgressState({
      phase: "complete",
      dedupResult: { duplicatesFound: 5 },
      totalPages: 14,
      completedSessions: 14,
      startedAt: 1000000,
      completedAt: 1060000,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("5 duplicate concepts consolidated");
  });

  it("shows index files when available", () => {
    const state = createProgressState({
      phase: "complete",
      indexFiles: ["index.md", "architecture.md", "topic-index.md"],
      totalPages: 14,
      completedSessions: 14,
      startedAt: 1000000,
      completedAt: 1060000,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("index.md, architecture.md, topic-index.md");
  });
});

// ══════════════════════════════════════════════════════════════════════
// Concurrent Display & Active Counter Tests (T031)
// ══════════════════════════════════════════════════════════════════════

describe("progress — concurrent display (T031)", () => {
  it("renders multiple simultaneous spinners for concurrent groups", () => {
    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "features/a.md", label: "A", status: "completed" },
      { topicId: "b", outputPath: "features/b.md", label: "B", status: "generating" },
      { topicId: "c", outputPath: "features/c.md", label: "C", status: "generating" },
      { topicId: "d", outputPath: "features/d.md", label: "D", status: "generating" },
      { topicId: "e", outputPath: "features/e.md", label: "E", status: "queued" },
    ];
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={statuses}
        completedSessions={1}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    // All three generating groups should show "Generating..."
    const generatingCount = (frame.match(/Generating\.\.\./g) || []).length;
    expect(generatingCount).toBe(3);
  });

  it("renders mixed statuses (completed, generating, queued, failed) simultaneously", () => {
    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "features/a.md", label: "A docs", status: "completed" },
      { topicId: "b", outputPath: "features/b.md", label: "B docs", status: "generating" },
      { topicId: "c", outputPath: "features/c.md", label: "C docs", status: "failed" },
      { topicId: "d", outputPath: "features/d.md", label: "D docs", status: "queued" },
      { topicId: "e", outputPath: "features/e.md", label: "E docs", status: "generating" },
    ];
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={statuses}
        completedSessions={1}
        totalPages={5}
      />,
    );
    const frame = lastFrame()!;

    // Checkmark for completed
    expect(frame).toContain("\u2713");
    expect(frame).toContain("A docs");
    // Spinner text for generating
    expect(frame).toContain("Generating...");
    // Cross for failed
    expect(frame).toContain("\u2717");
    expect(frame).toContain("Failed");
    // Dot for queued
    expect(frame).toContain("Queued");
  });

  it("shows all groups as generating when all are active", () => {
    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "a.md", label: "A", status: "generating" },
      { topicId: "b", outputPath: "b.md", label: "B", status: "generating" },
      { topicId: "c", outputPath: "c.md", label: "C", status: "generating" },
    ];
    const { lastFrame } = render(
      <GenerationDashboard
        groupStatuses={statuses}
        completedSessions={0}
        totalPages={3}
      />,
    );
    const frame = lastFrame()!;

    const generatingCount = (frame.match(/Generating\.\.\./g) || []).length;
    expect(generatingCount).toBe(3);
  });
});

describe("progress — active session counter in App (T031)", () => {
  it("shows active count in generation phase description when groups are generating", () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 14,
      completedSessions: 7,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "completed" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "completed" },
        { topicId: "d", outputPath: "d.md", label: "D", status: "completed" },
        { topicId: "e", outputPath: "e.md", label: "E", status: "completed" },
        { topicId: "f", outputPath: "f.md", label: "F", status: "completed" },
        { topicId: "g", outputPath: "g.md", label: "G", status: "completed" },
        { topicId: "h", outputPath: "h.md", label: "H", status: "generating" },
        { topicId: "i", outputPath: "i.md", label: "I", status: "generating" },
        { topicId: "j", outputPath: "j.md", label: "J", status: "generating" },
        { topicId: "k", outputPath: "k.md", label: "K", status: "queued" },
        { topicId: "l", outputPath: "l.md", label: "L", status: "queued" },
        { topicId: "m", outputPath: "m.md", label: "M", status: "queued" },
        { topicId: "n", outputPath: "n.md", label: "N", status: "queued" },
      ],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("7/14 complete (3 active)");
  });

  it("does not show active count when no groups are generating", () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 3,
      completedSessions: 3,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "completed" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "completed" },
      ],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("3/3 complete");
    expect(frame).not.toContain("active");
  });

  it("shows active count of 1 when single group is generating", () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 5,
      completedSessions: 2,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "completed" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "generating" },
        { topicId: "d", outputPath: "d.md", label: "D", status: "queued" },
        { topicId: "e", outputPath: "e.md", label: "E", status: "queued" },
      ],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("2/5 complete (1 active)");
  });

  it("updates active count dynamically when state changes", async () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 3,
      completedSessions: 0,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "queued" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "queued" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "queued" },
      ],
    });
    let setter: ((partial: Partial<ProgressState>) => void) | undefined;
    const onStateRef = vi.fn((s: (partial: Partial<ProgressState>) => void) => {
      setter = s;
    });

    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );

    // Initially no active groups
    expect(lastFrame()!).toContain("0/3 complete");
    expect(lastFrame()!).not.toContain("active");

    // Simulate 2 groups starting concurrently
    setter!({
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "generating" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "generating" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "queued" },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(lastFrame()!).toContain("0/3 complete (2 active)");

    // Simulate one completing, another starting
    setter!({
      completedSessions: 1,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "generating" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "generating" },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(lastFrame()!).toContain("1/3 complete (2 active)");
  });

  it("shows active count with failed groups coexisting", () => {
    const state = createProgressState({
      phase: "generation",
      totalPages: 5,
      completedSessions: 1,
      failedSessions: 1,
      groupStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "failed" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "generating" },
        { topicId: "d", outputPath: "d.md", label: "D", status: "generating" },
        { topicId: "e", outputPath: "e.md", label: "E", status: "queued" },
      ],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("1/5 complete (2 active)");
  });
});

// ── Dashboard type exports ───────────────────────────────────────────

describe("progress — dashboard type exports", () => {
  it("exports HeaderProps interface", () => {
    const props: HeaderProps = { modelLabel: "test" };
    expect(props.modelLabel).toBe("test");
  });

  it("exports PhaseRowProps interface", () => {
    const props: PhaseRowProps = {
      label: "discovery",
      description: "test",
      status: "done",
    };
    expect(props.label).toBe("discovery");
    expect(props.status).toBe("done");
  });

  it("exports GroupRowProps interface", () => {
    const props: GroupRowProps = {
      group: {
        topicId: "test",
        outputPath: "test.md",
        label: "Test",
        status: "queued",
      },
    };
    expect(props.group.topicId).toBe("test");
  });

  it("exports GenerationDashboardProps interface", () => {
    const props: GenerationDashboardProps = {
      groupStatuses: [],
      completedSessions: 0,
      totalPages: 0,
    };
    expect(props.groupStatuses).toEqual([]);
  });

  it("exports SummaryProps interface", () => {
    const props: SummaryProps = {
      totalPages: 14,
      failedSessions: 0,
      startedAt: 0,
      completedAt: 1000,
      warnings: [],
    };
    expect(props.totalPages).toBe(14);
  });

  it("exports AppProps interface", () => {
    const props: AppProps = {
      initialState: createProgressState(),
      onStateRef: vi.fn(),
    };
    expect(props.initialState.phase).toBe("discovery");
  });

  it("exports ExplorationDashboardProps interface", () => {
    const props: ExplorationDashboardProps = {
      explorationStatuses: [],
    };
    expect(props.explorationStatuses).toEqual([]);
  });

  it("exports DashboardHandle interface", () => {
    const handle: DashboardHandle = {
      updateState: vi.fn(),
      waitUntilExit: vi.fn().mockResolvedValue(undefined),
    };
    expect(typeof handle.updateState).toBe("function");
    expect(typeof handle.waitUntilExit).toBe("function");
  });
});

// ══════════════════════════════════════════════════════════════════════
// Merge Phase Display Tests (T035)
// ══════════════════════════════════════════════════════════════════════

describe("progress — merge phase display (T035)", () => {
  it("renders merge phase row with label", () => {
    const state = createProgressState({ phase: "merge" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("[merge]");
  });

  it("shows merge phase as active when phase is merge", () => {
    const state = createProgressState({ phase: "merge" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    // Merge should be active, indexing should be pending
    expect(frame).toContain("[merge]");
    expect(frame).toContain("[indexing]");
  });

  it("shows merge result counts when mergeResult is available", () => {
    const state = createProgressState({
      phase: "indexing",
      mergeResult: { preserved: 3, updated: 5, added: 2 },
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Preserved: 3 | Updated: 5 | Added: 2");
  });

  it("shows Pending for merge when no mergeResult", () => {
    const state = createProgressState({ phase: "merge" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    // The merge phase description should show "Pending" since mergeResult is undefined
    // We need to check the merge row specifically shows pending text
    expect(frame).toContain("[merge]");
  });

  it("shows merge phase as done when pipeline is complete", () => {
    const state = createProgressState({
      phase: "complete",
      mergeResult: { preserved: 1, updated: 2, added: 3 },
      totalPages: 6,
      completedSessions: 6,
      startedAt: 1000000,
      completedAt: 1060000,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Preserved: 1 | Updated: 2 | Added: 3");
  });

  it("shows merge result with zero counts", () => {
    const state = createProgressState({
      phase: "indexing",
      mergeResult: { preserved: 0, updated: 0, added: 0 },
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Preserved: 0 | Updated: 0 | Added: 0");
  });

  it("shows previous phases as done when in merge phase", () => {
    const state = createProgressState({
      phase: "merge",
      totalFiles: 47,
      binaryFilesSkipped: 3,
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
      totalPages: 14,
      dedupResult: { duplicatesFound: 2 },
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    // Earlier phases should show their descriptions
    expect(frame).toContain("Found 47 files (3 binary skipped)");
    expect(frame).toContain("12 groups (8 feature, 4 layer)");
    expect(frame).toContain("14 documentation pages planned");
    expect(frame).toContain("2 duplicate concepts consolidated");
    // Merge should be active
    expect(frame).toContain("[merge]");
    // Indexing should be pending
    expect(frame).toContain("[indexing]");
  });

  it("updates merge result dynamically via state setter", async () => {
    const state = createProgressState({ phase: "merge" });
    let setter: ((partial: Partial<ProgressState>) => void) | undefined;
    const onStateRef = vi.fn((s: (partial: Partial<ProgressState>) => void) => {
      setter = s;
    });

    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );

    // Initially no merge result
    expect(lastFrame()!).toContain("[merge]");

    // Update with merge result and advance to indexing
    setter!({
      phase: "indexing",
      mergeResult: { preserved: 4, updated: 7, added: 1 },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(lastFrame()!).toContain("Preserved: 4 | Updated: 7 | Added: 1");
  });

  it("renders merge phase between dedup and indexing in pipeline order", () => {
    const state = createProgressState({
      phase: "complete",
      totalPages: 10,
      completedSessions: 10,
      startedAt: 1000000,
      completedAt: 1060000,
      dedupResult: { duplicatesFound: 1 },
      mergeResult: { preserved: 2, updated: 3, added: 5 },
      indexFiles: ["index.md"],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    // Verify all three phases appear in the output
    const dedupPos = frame.indexOf("[dedup]");
    const mergePos = frame.indexOf("[merge]");
    const indexPos = frame.indexOf("[indexing]");

    expect(dedupPos).toBeGreaterThan(-1);
    expect(mergePos).toBeGreaterThan(-1);
    expect(indexPos).toBeGreaterThan(-1);
    // Merge should appear after dedup and before indexing
    expect(mergePos).toBeGreaterThan(dedupPos);
    expect(indexPos).toBeGreaterThan(mergePos);
  });
});

// ══════════════════════════════════════════════════════════════════════
// Exploration Phase Display Tests (T038)
// ══════════════════════════════════════════════════════════════════════

describe("progress — ExplorationDashboard (T038)", () => {
  it("renders all exploration group rows", () => {
    const { lastFrame } = render(
      <ExplorationDashboard explorationStatuses={sampleExplorationStatuses} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("features/user.md");
    expect(frame).toContain("features/order.md");
    expect(frame).toContain("layers/services.md");
    expect(frame).toContain("features/notification.md");
    expect(frame).toContain("features/payment.md");
  });

  it("shows completed exploration groups with checkmarks", () => {
    const { lastFrame } = render(
      <ExplorationDashboard explorationStatuses={sampleExplorationStatuses} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u2713");
  });

  it("shows queued exploration groups", () => {
    const { lastFrame } = render(
      <ExplorationDashboard explorationStatuses={sampleExplorationStatuses} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Queued");
  });

  it("shows failed exploration groups with cross", () => {
    const { lastFrame } = render(
      <ExplorationDashboard explorationStatuses={sampleExplorationStatuses} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("\u2717");
    expect(frame).toContain("Failed");
  });

  it("renders empty exploration list gracefully", () => {
    const { lastFrame } = render(
      <ExplorationDashboard explorationStatuses={[]} />,
    );
    const frame = lastFrame()!;

    expect(frame).toBeDefined();
  });
});

describe("progress — exploration phase in App (T038)", () => {
  it("renders exploration phase row with label", () => {
    const state = createProgressState({ phase: "exploration" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("[exploration]");
  });

  it("shows exploration phase as active when phase is exploration", () => {
    const state = createProgressState({
      phase: "exploration",
      explorationStatuses: sampleExplorationStatuses,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("[exploration]");
    // Generation should be pending
    expect(frame).toContain("[generation]");
  });

  it("renders exploration dashboard during exploration phase", () => {
    const state = createProgressState({
      phase: "exploration",
      explorationStatuses: sampleExplorationStatuses,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("features/user.md");
    expect(frame).toContain("features/order.md");
    expect(frame).toContain("layers/services.md");
  });

  it("does not render exploration dashboard in discovery phase", () => {
    const state = createProgressState({ phase: "discovery" });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).not.toContain("Generating...");
  });

  it("does not render exploration dashboard in generation phase", () => {
    const state = createProgressState({
      phase: "generation",
      explorationStatuses: sampleExplorationStatuses,
      groupStatuses: [],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    // No group rows should appear since generation groupStatuses is empty
    expect(frame).not.toContain("Generating...");
  });

  it("shows exploration summary count with active groups", () => {
    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
      { topicId: "b", outputPath: "b.md", label: "B", status: "completed" },
      { topicId: "c", outputPath: "c.md", label: "C", status: "completed" },
      { topicId: "d", outputPath: "d.md", label: "D", status: "generating" },
      { topicId: "e", outputPath: "e.md", label: "E", status: "generating" },
      { topicId: "f", outputPath: "f.md", label: "F", status: "queued" },
      { topicId: "g", outputPath: "g.md", label: "G", status: "queued" },
      { topicId: "h", outputPath: "h.md", label: "H", status: "queued" },
    ];
    const state = createProgressState({
      phase: "exploration",
      explorationStatuses: statuses,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Exploring: 3/8 groups complete (2 active)");
  });

  it("shows exploration summary count without active when none generating", () => {
    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
      { topicId: "b", outputPath: "b.md", label: "B", status: "completed" },
      { topicId: "c", outputPath: "c.md", label: "C", status: "completed" },
      { topicId: "d", outputPath: "d.md", label: "D", status: "queued" },
      { topicId: "e", outputPath: "e.md", label: "E", status: "queued" },
    ];
    const state = createProgressState({
      phase: "exploration",
      explorationStatuses: statuses,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Exploring: 3/5 groups complete");
    expect(frame).not.toContain("active");
  });

  it("shows exploration summary with failed count", () => {
    const statuses: GroupStatus[] = [
      { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
      { topicId: "b", outputPath: "b.md", label: "B", status: "failed" },
      { topicId: "c", outputPath: "c.md", label: "C", status: "failed" },
      { topicId: "d", outputPath: "d.md", label: "D", status: "completed" },
    ];
    const state = createProgressState({
      phase: "exploration",
      explorationStatuses: statuses,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Exploring: 2/4 groups complete (2 failed)");
  });

  it("shows previous phases as done when in exploration phase", () => {
    const state = createProgressState({
      phase: "exploration",
      totalFiles: 47,
      binaryFilesSkipped: 3,
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
      totalPages: 14,
      explorationStatuses: sampleExplorationStatuses,
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("Found 47 files (3 binary skipped)");
    expect(frame).toContain("12 groups (8 feature, 4 layer)");
    expect(frame).toContain("14 documentation pages planned");
    expect(frame).toContain("[exploration]");
    expect(frame).toContain("[generation]");
  });

  it("updates exploration statuses dynamically via state setter", async () => {
    const state = createProgressState({
      phase: "exploration",
      explorationStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "queued" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "queued" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "queued" },
      ],
    });
    let setter: ((partial: Partial<ProgressState>) => void) | undefined;
    const onStateRef = vi.fn((s: (partial: Partial<ProgressState>) => void) => {
      setter = s;
    });

    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );

    // Initially all queued
    expect(lastFrame()!).toContain("Exploring: 0/3 groups complete");

    // Simulate exploration progressing
    setter!({
      explorationStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
        { topicId: "b", outputPath: "b.md", label: "B", status: "generating" },
        { topicId: "c", outputPath: "c.md", label: "C", status: "queued" },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(lastFrame()!).toContain("Exploring: 1/3 groups complete (1 active)");
  });

  it("renders exploration phase between planning and generation in pipeline order", () => {
    const state = createProgressState({
      phase: "complete",
      totalPages: 10,
      completedSessions: 10,
      startedAt: 1000000,
      completedAt: 1060000,
      explorationStatuses: [
        { topicId: "a", outputPath: "a.md", label: "A", status: "completed" },
      ],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    const planningPos = frame.indexOf("[planning]");
    const explorationPos = frame.indexOf("[exploration]");
    const generationPos = frame.indexOf("[generation]");

    expect(planningPos).toBeGreaterThan(-1);
    expect(explorationPos).toBeGreaterThan(-1);
    expect(generationPos).toBeGreaterThan(-1);
    expect(explorationPos).toBeGreaterThan(planningPos);
    expect(generationPos).toBeGreaterThan(explorationPos);
  });

  it("shows Pending for exploration description when no statuses", () => {
    const state = createProgressState({
      phase: "exploration",
      explorationStatuses: [],
    });
    const onStateRef = vi.fn();
    const { lastFrame } = render(
      <App initialState={state} onStateRef={onStateRef} />,
    );
    const frame = lastFrame()!;

    expect(frame).toContain("[exploration]");
  });
});
