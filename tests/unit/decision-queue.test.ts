import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  DecisionQueue,
  parseDecision,
  QUEUE_TIMEOUT_MS,
  type DecisionAction,
  type QueuedDecision,
  type RelayFn,
} from "../../src/decision-queue.js";

// Mock node:fs — we don't want real filesystem watchers in tests
vi.mock("node:fs", () => {
  const mockWatcher = {
    on: vi.fn().mockReturnThis(),
    close: vi.fn(),
  };
  return {
    watch: vi.fn().mockReturnValue(mockWatcher),
  };
});

import { watch } from "node:fs";

/** Extract the callback passed to `watch(path, opts, cb)`. */
function getWatchCallback(): (eventType: string, filename: string | null) => void {
  const mockWatch = vi.mocked(watch);
  // watch is called as watch(path, { recursive: true }, callback)
  // The callback is the last argument
  const lastCall = mockWatch.mock.calls[0]!;
  const cb = lastCall[lastCall.length - 1] as unknown as (
    eventType: string,
    filename: string | null,
  ) => void;
  return cb;
}

/*
 * Tests for src/decision-queue.ts
 *
 * Covers:
 *   - parseDecision(): structured DECISION grammar parsing
 *   - DecisionQueue: lifecycle (start/stop)
 *   - DecisionQueue: MERGE → immediate relay + pending read tracking
 *   - DecisionQueue: DELETE → queued when blocked by pending MERGE
 *   - DecisionQueue: DELETE → immediate relay when no pending MERGE
 *   - DecisionQueue: UPDATE-LINKS → immediate relay
 *   - DecisionQueue: freeform → immediate relay
 *   - DecisionQueue: releaseForWorker → releases queued decisions
 *   - DecisionQueue: timeout → releases queued decisions after deadline
 *   - DecisionQueue: fs.watch → releases queued decisions on file change
 *   - DecisionQueue: stop → releases all remaining queued decisions
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeTarget(label = "org-worker-1", id = "session-w1") {
  return { id, label };
}

function makeRelay(): { relay: RelayFn; calls: Array<{ target: { id: string; label: string }; text: string }> } {
  const calls: Array<{ target: { id: string; label: string }; text: string }> = [];
  const relay: RelayFn = async (target, text) => {
    calls.push({ target, text });
  };
  return { relay, calls };
}

function makeQueue(opts?: {
  relay?: RelayFn;
  timeoutMs?: number;
  verbose?: (msg: string) => void;
}) {
  const { relay } = makeRelay();
  return new DecisionQueue({
    destPath: "/project/docs",
    relay: opts?.relay ?? relay,
    timeoutMs: opts?.timeoutMs,
    verbose: opts?.verbose,
  });
}

// ── Tests ────────────────────────────────────────────────────────────────

describe("parseDecision", () => {
  it("should parse MERGE decision", () => {
    const result = parseDecision(
      "DECISION: @org-worker-2 MERGE auth/api-keys.md INTO auth/overview.md",
    );

    expect(result).toEqual({
      kind: "merge",
      worker: "org-worker-2",
      src: "auth/api-keys.md",
      dst: "auth/overview.md",
    });
  });

  it("should parse MERGE decision case-insensitively", () => {
    const result = parseDecision(
      "decision: @org-worker-1 merge a.md into b.md",
    );

    expect(result).toEqual({
      kind: "merge",
      worker: "org-worker-1",
      src: "a.md",
      dst: "b.md",
    });
  });

  it("should parse DELETE decision", () => {
    const result = parseDecision(
      "DECISION: @org-worker-3 DELETE auth/api-keys.md",
    );

    expect(result).toEqual({
      kind: "delete",
      worker: "org-worker-3",
      filePath: "auth/api-keys.md",
    });
  });

  it("should parse DELETE decision case-insensitively", () => {
    const result = parseDecision(
      "decision: @org-worker-1 delete old-file.md",
    );

    expect(result).toEqual({
      kind: "delete",
      worker: "org-worker-1",
      filePath: "old-file.md",
    });
  });

  it("should parse UPDATE-LINKS decision", () => {
    const result = parseDecision(
      "DECISION: @org-worker-1 UPDATE-LINKS guides/setup.md",
    );

    expect(result).toEqual({
      kind: "update-links",
      worker: "org-worker-1",
      filePath: "guides/setup.md",
    });
  });

  it("should parse UPDATE-LINKS decision case-insensitively", () => {
    const result = parseDecision(
      "decision: @org-worker-2 update-links foo/bar.md",
    );

    expect(result).toEqual({
      kind: "update-links",
      worker: "org-worker-2",
      filePath: "foo/bar.md",
    });
  });

  it("should parse free-form decision (no action verb)", () => {
    const result = parseDecision(
      "DECISION: @org-worker-1 Rename the overview section heading",
    );

    expect(result).toEqual({
      kind: "freeform",
      worker: "org-worker-1",
    });
  });

  it("should return undefined for non-DECISION messages", () => {
    expect(parseDecision("ACK: Updated 3 links")).toBeUndefined();
    expect(parseDecision("SUGGESTION: files look like duplicates")).toBeUndefined();
    expect(parseDecision("RENAMED: a.md → b.md")).toBeUndefined();
    expect(parseDecision("")).toBeUndefined();
  });

  it("should return undefined for DECISION without @worker tag", () => {
    // Technically this shouldn't happen but we should handle it gracefully
    expect(parseDecision("DECISION: merge files please")).toBeUndefined();
  });

  it("should prioritize MERGE over freeform when both patterns match", () => {
    const result = parseDecision(
      "DECISION: @org-worker-1 MERGE a.md INTO b.md and also do other stuff",
    );

    // MERGE regex matches first, so it should be parsed as MERGE
    expect(result?.kind).toBe("merge");
  });

  it("should prioritize DELETE over freeform when both patterns match", () => {
    const result = parseDecision(
      "DECISION: @org-worker-1 DELETE old-file.md because it's a duplicate",
    );

    expect(result?.kind).toBe("delete");
  });

  it("should handle paths with directories", () => {
    const result = parseDecision(
      "DECISION: @org-worker-2 MERGE deep/nested/file.md INTO another/deep/target.md",
    );

    expect(result).toEqual({
      kind: "merge",
      worker: "org-worker-2",
      src: "deep/nested/file.md",
      dst: "another/deep/target.md",
    });
  });
});

describe("DecisionQueue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ── Lifecycle ─────────────────────────────────────────────────────────

  describe("lifecycle", () => {
    it("should call fs.watch with recursive option on start()", () => {
      const queue = makeQueue();
      queue.start();

      expect(watch).toHaveBeenCalledWith(
        expect.stringContaining("/project/docs"),
        { recursive: true },
        expect.any(Function),
      );

      queue.stop();
    });

    it("should not start watcher twice on double start()", () => {
      const queue = makeQueue();
      queue.start();
      queue.start();

      expect(watch).toHaveBeenCalledTimes(1);
      queue.stop();
    });

    it("should close watcher on stop()", () => {
      const queue = makeQueue();
      queue.start();

      const mockWatcher = vi.mocked(watch).mock.results[0]!.value;
      queue.stop();

      expect(mockWatcher.close).toHaveBeenCalled();
    });

    it("should handle stop() without start() gracefully", () => {
      const queue = makeQueue();
      expect(() => queue.stop()).not.toThrow();
    });

    it("should handle fs.watch throwing (fallback to timeout)", () => {
      vi.mocked(watch).mockImplementationOnce(() => {
        throw new Error("ENOENT");
      });

      const verbose = vi.fn();
      const queue = makeQueue({ verbose });
      queue.start();

      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("timeout fallback"))).toBe(true);
      queue.stop();
    });
  });

  // ── MERGE ─────────────────────────────────────────────────────────────

  describe("MERGE handling", () => {
    it("should relay MERGE immediately", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
      });

      const action: DecisionAction = {
        kind: "merge",
        worker: "org-worker-1",
        src: "auth/api-keys.md",
        dst: "auth/overview.md",
      };

      await queue.handleDecision(action, makeTarget(), "relay text");

      expect(calls).toHaveLength(1);
      expect(calls[0]!.text).toBe("relay text");
    });

    it("should record pending read for source file", async () => {
      const { relay } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
      });

      const action: DecisionAction = {
        kind: "merge",
        worker: "org-worker-1",
        src: "auth/api-keys.md",
        dst: "auth/overview.md",
      };

      await queue.handleDecision(action, makeTarget(), "relay text");

      expect(queue.pendingReadSnapshot.get("auth/api-keys.md")).toBe("auth/overview.md");
    });
  });

  // ── DELETE ────────────────────────────────────────────────────────────

  describe("DELETE handling", () => {
    it("should relay DELETE immediately when no pending MERGE", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
      });

      const action: DecisionAction = {
        kind: "delete",
        worker: "org-worker-2",
        filePath: "auth/api-keys.md",
      };

      await queue.handleDecision(action, makeTarget("org-worker-2"), "delete relay");

      expect(calls).toHaveLength(1);
      expect(calls[0]!.text).toBe("delete relay");
    });

    it("should queue DELETE when file has pending MERGE read", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
      });

      // First: MERGE auth/api-keys.md INTO auth/overview.md
      const mergeAction: DecisionAction = {
        kind: "merge",
        worker: "org-worker-1",
        src: "auth/api-keys.md",
        dst: "auth/overview.md",
      };
      await queue.handleDecision(mergeAction, makeTarget(), "merge relay");

      // Then: DELETE auth/api-keys.md → should be queued
      const deleteAction: DecisionAction = {
        kind: "delete",
        worker: "org-worker-2",
        filePath: "auth/api-keys.md",
      };
      await queue.handleDecision(
        deleteAction,
        makeTarget("org-worker-2", "session-w2"),
        "delete relay",
      );

      // Only the MERGE was relayed, DELETE is queued
      expect(calls).toHaveLength(1);
      expect(calls[0]!.text).toBe("merge relay");
      expect(queue.pendingCount).toBe(1);
    });

    it("should release queued DELETE after timeout", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
        timeoutMs: 5000,
      });

      // MERGE → records pending read
      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "a.md", dst: "b.md" },
        makeTarget(),
        "merge",
      );

      // DELETE → queued
      await queue.handleDecision(
        { kind: "delete", worker: "org-worker-2", filePath: "a.md" },
        makeTarget("org-worker-2", "session-w2"),
        "delete",
      );

      expect(queue.pendingCount).toBe(1);

      // Advance timer past timeout
      vi.advanceTimersByTime(5001);

      // The DELETE should now have been relayed
      expect(calls).toHaveLength(2);
      expect(calls[1]!.text).toBe("delete");
      expect(queue.pendingCount).toBe(0);
    });
  });

  // ── UPDATE-LINKS ──────────────────────────────────────────────────────

  describe("UPDATE-LINKS handling", () => {
    it("should relay UPDATE-LINKS immediately", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
      });

      const action: DecisionAction = {
        kind: "update-links",
        worker: "org-worker-3",
        filePath: "guides/setup.md",
      };

      await queue.handleDecision(action, makeTarget("org-worker-3"), "update-links relay");

      expect(calls).toHaveLength(1);
      expect(calls[0]!.text).toBe("update-links relay");
    });
  });

  // ── Freeform ──────────────────────────────────────────────────────────

  describe("freeform handling", () => {
    it("should relay freeform decisions immediately", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
      });

      const action: DecisionAction = {
        kind: "freeform",
        worker: "org-worker-1",
      };

      await queue.handleDecision(action, makeTarget(), "freeform relay");

      expect(calls).toHaveLength(1);
      expect(calls[0]!.text).toBe("freeform relay");
    });
  });

  // ── releaseForWorker ──────────────────────────────────────────────────

  describe("releaseForWorker", () => {
    it("should release queued decisions targeting a specific worker", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
        timeoutMs: 60_000,
      });

      // MERGE records pending read
      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "a.md", dst: "b.md" },
        makeTarget(),
        "merge",
      );

      // DELETE queued, targeting org-worker-2
      await queue.handleDecision(
        { kind: "delete", worker: "org-worker-2", filePath: "a.md" },
        makeTarget("org-worker-2", "session-w2"),
        "delete",
      );

      expect(queue.pendingCount).toBe(1);

      // Worker 2 completes
      queue.releaseForWorker("org-worker-2");

      // Allow microtasks to flush (fire-and-forget relay)
      await vi.advanceTimersByTimeAsync(0);

      expect(calls).toHaveLength(2);
      expect(calls[1]!.text).toBe("delete");
      expect(queue.pendingCount).toBe(0);
    });

    it("should not release decisions targeting a different worker", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
        timeoutMs: 60_000,
      });

      // MERGE records pending read
      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "a.md", dst: "b.md" },
        makeTarget(),
        "merge",
      );

      // DELETE queued, targeting org-worker-2
      await queue.handleDecision(
        { kind: "delete", worker: "org-worker-2", filePath: "a.md" },
        makeTarget("org-worker-2", "session-w2"),
        "delete",
      );

      // Worker 3 completes (not the target)
      queue.releaseForWorker("org-worker-3");

      expect(queue.pendingCount).toBe(1); // still queued
      queue.stop(); // cleanup
    });
  });

  // ── stop() releases all ───────────────────────────────────────────────

  describe("stop()", () => {
    it("should release all queued decisions on stop", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
        timeoutMs: 60_000,
      });

      // MERGE + queued DELETE
      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "a.md", dst: "b.md" },
        makeTarget(),
        "merge",
      );
      await queue.handleDecision(
        { kind: "delete", worker: "org-worker-2", filePath: "a.md" },
        makeTarget("org-worker-2", "session-w2"),
        "delete-a",
      );

      // Second MERGE + queued DELETE
      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "c.md", dst: "d.md" },
        makeTarget(),
        "merge2",
      );
      await queue.handleDecision(
        { kind: "delete", worker: "org-worker-3", filePath: "c.md" },
        makeTarget("org-worker-3", "session-w3"),
        "delete-c",
      );

      expect(queue.pendingCount).toBe(2);

      queue.stop();

      // Allow microtasks to flush
      await vi.advanceTimersByTimeAsync(0);

      // 2 merges relayed immediately + 2 deletes released on stop
      expect(calls).toHaveLength(4);
      expect(queue.pendingCount).toBe(0);
    });
  });

  // ── fs.watch callback ─────────────────────────────────────────────────

  describe("fs.watch integration", () => {
    it("should release queued DELETE when merge target file is written", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
        timeoutMs: 60_000,
      });

      queue.start();

      // MERGE a.md INTO b.md → relay immediately, record pending read
      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "a.md", dst: "b.md" },
        makeTarget(),
        "merge",
      );

      // DELETE a.md → queued because a.md has pending read
      await queue.handleDecision(
        { kind: "delete", worker: "org-worker-2", filePath: "a.md" },
        makeTarget("org-worker-2", "session-w2"),
        "delete",
      );

      expect(queue.pendingCount).toBe(1);

      // Simulate fs.watch callback: the merge target "b.md" was written
      const watchCallback = getWatchCallback();

      watchCallback("change", "b.md");

      // Allow microtasks to flush (fire-and-forget relay)
      await vi.advanceTimersByTimeAsync(0);

      expect(calls).toHaveLength(2);
      expect(calls[1]!.text).toBe("delete");
      expect(queue.pendingCount).toBe(0);

      queue.stop();
    });

    it("should ignore null filenames from fs.watch", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
        timeoutMs: 60_000,
      });

      queue.start();

      // MERGE + queued DELETE
      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "a.md", dst: "b.md" },
        makeTarget(),
        "merge",
      );
      await queue.handleDecision(
        { kind: "delete", worker: "org-worker-2", filePath: "a.md" },
        makeTarget("org-worker-2", "session-w2"),
        "delete",
      );

      const watchCallback = getWatchCallback();

      // null filename should be ignored
      watchCallback("change", null);

      expect(queue.pendingCount).toBe(1); // still queued

      queue.stop();
    });

    it("should normalize backslashes in fs.watch filenames", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
        timeoutMs: 60_000,
      });

      queue.start();

      // MERGE with path using forward slashes
      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "auth/a.md", dst: "auth/b.md" },
        makeTarget(),
        "merge",
      );
      await queue.handleDecision(
        { kind: "delete", worker: "org-worker-2", filePath: "auth/a.md" },
        makeTarget("org-worker-2", "session-w2"),
        "delete",
      );

      const watchCallback = getWatchCallback();

      // Simulate Windows-style backslash path
      watchCallback("rename", "auth\\b.md");

      await vi.advanceTimersByTimeAsync(0);

      expect(calls).toHaveLength(2);
      expect(calls[1]!.text).toBe("delete");
      expect(queue.pendingCount).toBe(0);

      queue.stop();
    });

    it("should not release queued DELETE for unrelated file changes", async () => {
      const { relay, calls } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
        timeoutMs: 60_000,
      });

      queue.start();

      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "a.md", dst: "b.md" },
        makeTarget(),
        "merge",
      );
      await queue.handleDecision(
        { kind: "delete", worker: "org-worker-2", filePath: "a.md" },
        makeTarget("org-worker-2", "session-w2"),
        "delete",
      );

      const watchCallback = getWatchCallback();

      // Unrelated file change
      watchCallback("change", "unrelated.md");

      expect(queue.pendingCount).toBe(1); // still queued

      queue.stop();
    });
  });

  // ── Verbose logging ───────────────────────────────────────────────────

  describe("verbose logging", () => {
    it("should log when watcher starts", () => {
      const verbose = vi.fn();
      const queue = makeQueue({ verbose });

      queue.start();

      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("Watcher started"))).toBe(true);

      queue.stop();
    });

    it("should log when MERGE records pending read", async () => {
      const verbose = vi.fn();
      const { relay } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
        verbose,
      });

      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "a.md", dst: "b.md" },
        makeTarget(),
        "relay",
      );

      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("pending read recorded"))).toBe(true);
      queue.stop();
    });

    it("should log when DELETE is queued", async () => {
      const verbose = vi.fn();
      const { relay } = makeRelay();
      const queue = new DecisionQueue({
        destPath: "/project/docs",
        relay,
        verbose,
        timeoutMs: 60_000,
      });

      await queue.handleDecision(
        { kind: "merge", worker: "org-worker-1", src: "a.md", dst: "b.md" },
        makeTarget(),
        "merge",
      );
      await queue.handleDecision(
        { kind: "delete", worker: "org-worker-2", filePath: "a.md" },
        makeTarget("org-worker-2", "session-w2"),
        "delete",
      );

      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("DELETE a.md queued"))).toBe(true);

      queue.stop();
    });
  });

  // ── Constants ─────────────────────────────────────────────────────────

  describe("exported constants", () => {
    it("should have QUEUE_TIMEOUT_MS = 60000", () => {
      expect(QUEUE_TIMEOUT_MS).toBe(60_000);
    });
  });
});
