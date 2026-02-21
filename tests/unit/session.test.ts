import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createSessionTracker,
  promptAndWait,
  POLL_INTERVAL_MS,
  MAX_PROMPT_TIMEOUT_MS,
} from "../../src/session.js";
import type { SessionClient, MessagePart, SessionStatus, SessionTracker } from "../../src/session.js";
import { AuthExpiredError } from "../../src/auth.js";

/*
 * Tests for src/session.ts — centralized session tracker, prompt flow,
 * and timeout recovery.
 *
 * Covers:
 *   - createSessionTracker: single/multiple session tracking, pop on
 *     completion, timeout, auth error propagation, lazy start/pause,
 *     verbose logging
 *   - promptAndWait: full async flow (promptAsync → tracker → messages)
 *   - Timeout recovery: when tracker returns "timeout", response parts
 *     returned as-is
 *   - Constants: exported values
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeClient(overrides?: {
  promptAsyncResult?: { data?: void; error?: unknown };
  promptAsyncError?: unknown;
  statusResults?: Array<{ data?: Record<string, SessionStatus>; error?: unknown }>;
  statusError?: unknown;
  messagesResult?: {
    data?: Array<{ info: { role: string }; parts: Array<MessagePart> }>;
    error?: unknown;
  };
  messagesError?: unknown;
}): SessionClient {
  const statusResults = overrides?.statusResults ?? [
    { data: {} }, // empty map = session already done
  ];
  let statusCallIndex = 0;

  return {
    session: {
      create: vi.fn().mockResolvedValue({ data: { id: "session-1" } }),
      promptAsync: overrides?.promptAsyncError
        ? vi.fn().mockRejectedValue(overrides.promptAsyncError)
        : vi.fn().mockResolvedValue(overrides?.promptAsyncResult ?? { data: undefined }),
      status: overrides?.statusError
        ? vi.fn().mockRejectedValue(overrides.statusError)
        : vi.fn().mockImplementation(async () => {
            const result = statusResults[statusCallIndex] ?? statusResults[statusResults.length - 1]!;
            statusCallIndex++;
            return result;
          }),
      messages: overrides?.messagesError
        ? vi.fn().mockRejectedValue(overrides.messagesError)
        : vi.fn().mockResolvedValue(
            overrides?.messagesResult ?? {
              data: [
                {
                  info: { role: "assistant" },
                  parts: [{ type: "text", text: '{ "filesWritten": ["doc.md"] }' }],
                },
              ],
              error: undefined,
            },
          ),
      abort: vi.fn().mockResolvedValue({ data: true }),
      delete: vi.fn().mockResolvedValue({ data: true }),
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({
        stream: (async function* () { /* empty */ })(),
      }),
    },
  };
}

function makeTracker(overrides?: {
  trackResult?: "done" | "timeout";
}): SessionTracker {
  return {
    track: vi.fn().mockResolvedValue(overrides?.trackResult ?? "done"),
    stop: vi.fn(),
  };
}

// ── Constants ────────────────────────────────────────────────────────────

describe("session constants", () => {
  it("should export POLL_INTERVAL_MS as 1 second", () => {
    expect(POLL_INTERVAL_MS).toBe(1_000);
  });

  it("should export MAX_PROMPT_TIMEOUT_MS as 30 minutes", () => {
    expect(MAX_PROMPT_TIMEOUT_MS).toBe(30 * 60 * 1000);
  });
});

// ── createSessionTracker ────────────────────────────────────────────────

describe("createSessionTracker", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("should resolve 'done' when session disappears from status map", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusResults: [
        { data: { "ses-1": { type: "busy" } } }, // first poll: busy
        { data: {} },                              // second poll: gone → done
      ],
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("ses-1", "test-session");

    // Advance through two poll intervals
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(10);

    const result = await promise;
    expect(result).toBe("done");
    tracker.stop();
  });

  it("should resolve 'done' immediately if session is not in first poll", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusResults: [{ data: {} }], // empty map from the start
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("ses-1");

    await vi.advanceTimersByTimeAsync(10);

    const result = await promise;
    expect(result).toBe("done");
    tracker.stop();
  });

  it("should track multiple sessions and pop them individually", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusResults: [
        { data: { "ses-1": { type: "busy" }, "ses-2": { type: "busy" } } },
        { data: { "ses-2": { type: "busy" } } },  // ses-1 gone
        { data: {} },                                // ses-2 gone
      ],
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const p1 = tracker.track("ses-1", "first");
    const p2 = tracker.track("ses-2", "second");

    // First poll: both busy
    await vi.advanceTimersByTimeAsync(10);

    // Second poll: ses-1 gone
    await vi.advanceTimersByTimeAsync(10);
    const r1 = await p1;
    expect(r1).toBe("done");

    // Third poll: ses-2 gone
    await vi.advanceTimersByTimeAsync(10);
    const r2 = await p2;
    expect(r2).toBe("done");

    tracker.stop();
  });

  it("should resolve 'timeout' when per-session deadline is exceeded", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusResults: [
        { data: { "ses-1": { type: "busy" } } }, // always busy
      ],
    });

    const tracker = createSessionTracker(client, {
      pollIntervalMs: 10,
      maxTimeoutMs: 25, // very short timeout
    });
    const promise = tracker.track("ses-1", "slow-session");

    // Advance past the deadline
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(10);

    const result = await promise;
    expect(result).toBe("timeout");
    tracker.stop();
  });

  it("should reject all tracked sessions on auth error from status()", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusResults: [
        { data: undefined, error: { status: 401, message: "Unauthorized" } },
      ],
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const p1 = tracker.track("ses-1", "first");
    const p2 = tracker.track("ses-2", "second");

    // Attach catch handlers immediately to prevent unhandled rejection warnings
    // (both promises reject concurrently when the auth error fires)
    const r1 = p1.catch((e) => e);
    const r2 = p2.catch((e) => e);

    await vi.advanceTimersByTimeAsync(10);

    expect(await r1).toBeInstanceOf(AuthExpiredError);
    expect(await r2).toBeInstanceOf(AuthExpiredError);
    tracker.stop();
  });

  it("should reject all tracked sessions on auth error thrown by status()", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusError: { status: 403, message: "Forbidden" },
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("ses-1");

    // Attach catch handler immediately to prevent unhandled rejection warning
    const result = promise.catch((e) => e);

    await vi.advanceTimersByTimeAsync(10);

    expect(await result).toBeInstanceOf(AuthExpiredError);
    tracker.stop();
  });

  it("should continue polling on transient status errors", async () => {
    vi.useFakeTimers();
    let callCount = 0;
    const client = makeClient();
    (client.session.status as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return { error: "transient network error" };
      return { data: {} }; // session gone
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("ses-1");

    // First poll: transient error
    await vi.advanceTimersByTimeAsync(10);
    // Second poll: empty map → done
    await vi.advanceTimersByTimeAsync(10);

    const result = await promise;
    expect(result).toBe("done");
    tracker.stop();
  });

  it("should pause poll loop when tracked set becomes empty", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusResults: [{ data: {} }],
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("ses-1");

    await vi.advanceTimersByTimeAsync(10);
    await promise;

    // Clear call count
    (client.session.status as ReturnType<typeof vi.fn>).mockClear();

    // Advance more — should NOT poll since no sessions tracked
    await vi.advanceTimersByTimeAsync(100);
    expect(client.session.status).not.toHaveBeenCalled();

    tracker.stop();
  });

  it("should resume poll loop when new session is tracked after pause", async () => {
    vi.useFakeTimers();
    let callCount = 0;
    const client = makeClient();
    (client.session.status as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      callCount++;
      return { data: {} };
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });

    // First session
    const p1 = tracker.track("ses-1");
    await vi.advanceTimersByTimeAsync(10);
    await p1;
    const countAfterFirst = callCount;

    // Advance without tracking — no new polls
    await vi.advanceTimersByTimeAsync(50);
    expect(callCount).toBe(countAfterFirst);

    // Track new session — should resume
    const p2 = tracker.track("ses-2");
    await vi.advanceTimersByTimeAsync(10);
    await p2;

    expect(callCount).toBeGreaterThan(countAfterFirst);
    tracker.stop();
  });

  it("should stop() resolve remaining sessions as timeout", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusResults: [
        { data: { "ses-1": { type: "busy" } } },
      ],
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("ses-1");

    // Don't advance — just stop immediately
    tracker.stop();

    const result = await promise;
    expect(result).toBe("timeout");
  });

  it("should call verbose with label on track and completion", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusResults: [{ data: {} }],
    });
    const verbose = vi.fn();

    const tracker = createSessionTracker(client, { pollIntervalMs: 10, verbose });
    const promise = tracker.track("ses-1", "my-label");

    // Should log tracking message immediately
    const trackCalls = verbose.mock.calls.map((c) => c[0] as string);
    expect(trackCalls.some((c) => c.includes("my-label") && c.includes("Tracking"))).toBe(true);

    await vi.advanceTimersByTimeAsync(10);
    await promise;

    // Should log completion message
    const allCalls = verbose.mock.calls.map((c) => c[0] as string);
    expect(allCalls.some((c) => c.includes("my-label") && c.includes("done"))).toBe(true);

    tracker.stop();
  });

  it("should use truncated session ID as label when none provided", async () => {
    vi.useFakeTimers();
    const client = makeClient({ statusResults: [{ data: {} }] });
    const verbose = vi.fn();

    const tracker = createSessionTracker(client, { pollIntervalMs: 10, verbose });
    const promise = tracker.track("ses_38c1181d7ffeU8D2ANIuEd01pc");

    await vi.advanceTimersByTimeAsync(10);
    await promise;

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("ses_38c1181d7ffeU8D2"))).toBe(true);

    tracker.stop();
  });

  it("should make only one status() call per poll regardless of tracked count", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusResults: [
        { data: { "ses-1": { type: "busy" }, "ses-2": { type: "busy" }, "ses-3": { type: "busy" } } },
        { data: {} }, // all gone
      ],
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    tracker.track("ses-1");
    tracker.track("ses-2");
    tracker.track("ses-3");

    await vi.advanceTimersByTimeAsync(10);

    // Only 1 call to status(), not 3
    expect(client.session.status).toHaveBeenCalledTimes(1);

    tracker.stop();
  });

  it("should keep session busy while it appears as retry in status map", async () => {
    vi.useFakeTimers();
    const client = makeClient({
      statusResults: [
        { data: { "ses-1": { type: "retry", attempt: 1, message: "Rate limited" } } },
        { data: { "ses-1": { type: "busy" } } },
        { data: {} }, // gone → done
      ],
    });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("ses-1");

    await vi.advanceTimersByTimeAsync(10); // retry
    await vi.advanceTimersByTimeAsync(10); // busy
    await vi.advanceTimersByTimeAsync(10); // gone

    const result = await promise;
    expect(result).toBe("done");
    expect(client.session.status).toHaveBeenCalledTimes(3);

    tracker.stop();
  });

  // ── Subagent awareness (SSE session.created tracking) ──────────────

  it("should wait for child session to complete before resolving parent", async () => {
    vi.useFakeTimers();

    // SSE stream that emits a session.created event linking child to parent
    let emitSseEvent: ((event: { type: string; properties: Record<string, unknown> }) => void) | null = null;
    const sseStream = (async function* () {
      // Yield a session.created event when triggered
      const event = await new Promise<{ type: string; properties: Record<string, unknown> }>((resolve) => {
        emitSseEvent = resolve;
      });
      yield event;
      // Keep stream alive
      await new Promise(() => {}); // never resolves
    })();

    const client = makeClient({
      statusResults: [
        { data: { "parent-1": { type: "busy" } } },        // poll 1: parent busy
        { data: { "child-1": { type: "busy" } } },          // poll 2: parent gone, child busy
        { data: { "child-1": { type: "busy" } } },          // poll 3: still waiting for child
        { data: {} },                                         // poll 4: child gone → parent done
      ],
    });
    (client.event.subscribe as ReturnType<typeof vi.fn>).mockResolvedValue({ stream: sseStream });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("parent-1", "parent-session");

    // Poll 1: parent is busy
    await vi.advanceTimersByTimeAsync(10);

    // Emit SSE: child-1 spawned by parent-1
    emitSseEvent!({
      type: "session.created",
      properties: { session: { id: "child-1", parentID: "parent-1" } },
    });
    // Allow microtask to process SSE event
    await vi.advanceTimersByTimeAsync(0);

    // Poll 2: parent gone but child still busy → parent should NOT resolve
    await vi.advanceTimersByTimeAsync(10);

    // Verify promise has not resolved yet
    let resolved = false;
    void promise.then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(false);

    // Poll 3: child still busy
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(false);

    // Poll 4: child gone → parent resolves
    await vi.advanceTimersByTimeAsync(10);
    const result = await promise;
    expect(result).toBe("done");

    tracker.stop();
  });

  it("should track nested subagents (child of child) back to root parent", async () => {
    vi.useFakeTimers();

    // SSE stream that emits two events: child of parent, then grandchild of child
    const events: Array<{ type: string; properties: Record<string, unknown> }> = [];
    const gate: { resolveNext: (() => void) | null } = { resolveNext: null };
    const sseStream = (async function* () {
      // Emit events as they are pushed
      while (true) {
        if (events.length === 0) {
          await new Promise<void>((r) => { gate.resolveNext = r; });
        }
        while (events.length > 0) {
          yield events.shift()!;
        }
      }
    })();

    const client = makeClient({
      statusResults: [
        { data: { "root-1": { type: "busy" } } },
        { data: { "child-1": { type: "busy" } } },                    // root gone, child busy
        { data: { "grandchild-1": { type: "busy" } } },               // child gone, grandchild busy
        { data: {} },                                                    // all gone
      ],
    });
    (client.event.subscribe as ReturnType<typeof vi.fn>).mockResolvedValue({ stream: sseStream });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("root-1", "root-session");

    // Poll 1: root busy
    await vi.advanceTimersByTimeAsync(10);

    // Emit SSE: child-1 spawned by root-1
    events.push({
      type: "session.created",
      properties: { session: { id: "child-1", parentID: "root-1" } },
    });
    gate.resolveNext?.();
    await vi.advanceTimersByTimeAsync(0);

    // Emit SSE: grandchild-1 spawned by child-1 (nested)
    events.push({
      type: "session.created",
      properties: { session: { id: "grandchild-1", parentID: "child-1" } },
    });
    gate.resolveNext?.();
    await vi.advanceTimersByTimeAsync(0);

    // Poll 2: root gone, child busy → not resolved
    await vi.advanceTimersByTimeAsync(10);
    let resolved = false;
    void promise.then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(false);

    // Poll 3: child gone, grandchild busy → still not resolved
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(false);

    // Poll 4: all gone → resolved
    await vi.advanceTimersByTimeAsync(10);
    const result = await promise;
    expect(result).toBe("done");

    tracker.stop();
  });

  it("should timeout parent even if children are still running", async () => {
    vi.useFakeTimers();

    let emitSseEvent: ((event: { type: string; properties: Record<string, unknown> }) => void) | null = null;
    const sseStream = (async function* () {
      const event = await new Promise<{ type: string; properties: Record<string, unknown> }>((resolve) => {
        emitSseEvent = resolve;
      });
      yield event;
      await new Promise(() => {});
    })();

    const client = makeClient({
      statusResults: [
        { data: { "parent-1": { type: "busy" } } },
        { data: { "child-1": { type: "busy" } } },       // parent gone, child busy
        { data: { "child-1": { type: "busy" } } },       // child still busy
        { data: { "child-1": { type: "busy" } } },       // child still busy — timeout
      ],
    });
    (client.event.subscribe as ReturnType<typeof vi.fn>).mockResolvedValue({ stream: sseStream });

    const tracker = createSessionTracker(client, {
      pollIntervalMs: 10,
      maxTimeoutMs: 35, // timeout after ~3 polls
    });
    const promise = tracker.track("parent-1", "slow-parent");

    // Poll 1: parent busy
    await vi.advanceTimersByTimeAsync(10);

    // Emit SSE: child spawned
    emitSseEvent!({
      type: "session.created",
      properties: { session: { id: "child-1", parentID: "parent-1" } },
    });
    await vi.advanceTimersByTimeAsync(0);

    // Polls 2-4: child still busy but deadline exceeded
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(10);

    const result = await promise;
    expect(result).toBe("timeout");

    tracker.stop();
  });

  it("should degrade gracefully when SSE subscription fails", async () => {
    vi.useFakeTimers();

    const client = makeClient({
      statusResults: [
        { data: { "ses-1": { type: "busy" } } },
        { data: {} },
      ],
    });
    // Make SSE subscription reject
    (client.event.subscribe as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("SSE not available"),
    );

    const verbose = vi.fn();
    const tracker = createSessionTracker(client, { pollIntervalMs: 10, verbose });
    const promise = tracker.track("ses-1", "graceful-session");

    // Allow SSE rejection to propagate
    await vi.advanceTimersByTimeAsync(0);

    // Should log warning about SSE failure
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("SSE subscription error"))).toBe(true);

    // Should still work via poll-only (degraded mode)
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(10);

    const result = await promise;
    expect(result).toBe("done");

    tracker.stop();
  });

  it("should ignore session.created events for unrelated parents", async () => {
    vi.useFakeTimers();

    const events: Array<{ type: string; properties: Record<string, unknown> }> = [];
    const gate2: { resolveNext: (() => void) | null } = { resolveNext: null };
    const sseStream = (async function* () {
      while (true) {
        if (events.length === 0) {
          await new Promise<void>((r) => { gate2.resolveNext = r; });
        }
        while (events.length > 0) {
          yield events.shift()!;
        }
      }
    })();

    const client = makeClient({
      statusResults: [
        { data: { "ses-1": { type: "busy" } } },
        { data: {} }, // ses-1 gone → done (unrelated-child should NOT block)
      ],
    });
    (client.event.subscribe as ReturnType<typeof vi.fn>).mockResolvedValue({ stream: sseStream });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("ses-1", "my-session");

    // Poll 1: busy
    await vi.advanceTimersByTimeAsync(10);

    // Emit SSE: child spawned by unrelated parent
    events.push({
      type: "session.created",
      properties: { session: { id: "unrelated-child", parentID: "unrelated-parent" } },
    });
    gate2.resolveNext?.();
    await vi.advanceTimersByTimeAsync(0);

    // Poll 2: ses-1 gone → should resolve even though unrelated-child exists
    await vi.advanceTimersByTimeAsync(10);

    const result = await promise;
    expect(result).toBe("done");

    tracker.stop();
  });

  it("should stop SSE subscription on stop()", async () => {
    vi.useFakeTimers();

    let streamIterations = 0;
    const sseStream = (async function* () {
      while (true) {
        streamIterations++;
        await new Promise<void>((r) => setTimeout(r, 100));
        yield { type: "ping", properties: {} };
      }
    })();

    const client = makeClient({ statusResults: [{ data: {} }] });
    (client.event.subscribe as ReturnType<typeof vi.fn>).mockResolvedValue({ stream: sseStream });

    const tracker = createSessionTracker(client, { pollIntervalMs: 10 });
    const promise = tracker.track("ses-1");

    await vi.advanceTimersByTimeAsync(10);
    await promise;

    // Stop should set sseStopped flag
    tracker.stop();

    // The stream should stop iterating after sseStopped is set
    // (next iteration checks the flag and breaks)
    const itersBefore = streamIterations;
    await vi.advanceTimersByTimeAsync(200);
    // Stream might do one more iteration before noticing the flag
    expect(streamIterations).toBeLessThanOrEqual(itersBefore + 1);
  });
});

// ── promptAndWait ────────────────────────────────────────────────────────

describe("promptAndWait", () => {
  it("should call promptAsync, tracker.track, then read messages", async () => {
    const client = makeClient();
    const tracker = makeTracker();

    const result = await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "Generate docs" }],
      { tracker, label: "test-label" },
    );

    // promptAsync was called
    expect(client.session.promptAsync).toHaveBeenCalledTimes(1);
    const promptCall = (client.session.promptAsync as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(promptCall.path.id).toBe("session-1");
    expect(promptCall.body.parts[0].text).toBe("Generate docs");

    // tracker.track was called with session ID and label
    expect(tracker.track).toHaveBeenCalledWith("session-1", "test-label");

    // messages were read
    expect(client.session.messages).toHaveBeenCalledWith({ path: { id: "session-1" } });

    // Result contains the text parts
    expect(result).toEqual([
      { type: "text", text: '{ "filesWritten": ["doc.md"] }' },
    ]);
  });

  it("should pass agent option to promptAsync", async () => {
    const client = makeClient();
    const tracker = makeTracker();

    await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { agent: "hem-doc", tracker },
    );

    const promptCall = (client.session.promptAsync as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(promptCall.body.agent).toBe("hem-doc");
  });

  it("should throw when promptAsync returns an error", async () => {
    const client = makeClient({
      promptAsyncResult: { data: undefined, error: "Bad request" },
    });
    const tracker = makeTracker();

    await expect(
      promptAndWait(client, "session-1", [{ type: "text", text: "test" }], { tracker }),
    ).rejects.toThrow("Prompt rejected");
  });

  it("should throw when promptAsync throws", async () => {
    const client = makeClient({
      promptAsyncError: new Error("Network failure"),
    });
    const tracker = makeTracker();

    await expect(
      promptAndWait(client, "session-1", [{ type: "text", text: "test" }], { tracker }),
    ).rejects.toThrow("Network failure");
  });

  it("should throw AuthExpiredError when promptAsync returns auth error", async () => {
    const client = makeClient({
      promptAsyncResult: { data: undefined, error: { status: 401, message: "Unauthorized" } },
    });
    const tracker = makeTracker();

    await expect(
      promptAndWait(client, "session-1", [{ type: "text", text: "test" }], { tracker }),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw AuthExpiredError when promptAsync throws auth error", async () => {
    const client = makeClient({
      promptAsyncError: { status: 403, message: "Forbidden" },
    });
    const tracker = makeTracker();

    await expect(
      promptAndWait(client, "session-1", [{ type: "text", text: "test" }], { tracker }),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should return empty array when no assistant message found", async () => {
    const client = makeClient({
      messagesResult: {
        data: [
          { info: { role: "user" }, parts: [{ type: "text", text: "hello" }] },
        ],
        error: undefined,
      },
    });
    const tracker = makeTracker();

    const result = await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { tracker },
    );

    expect(result).toEqual([]);
  });

  it("should throw AuthExpiredError when messages throws auth error", async () => {
    const client = makeClient({
      messagesError: { status: 401, message: "Unauthorized" },
    });
    const tracker = makeTracker();

    await expect(
      promptAndWait(client, "session-1", [{ type: "text", text: "test" }], { tracker }),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should call verbose callback during the flow", async () => {
    const client = makeClient();
    const tracker = makeTracker();
    const verbose = vi.fn();

    await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { verbose, tracker },
    );

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Sending prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Response received"))).toBe(true);
  });

  // ── Timeout recovery ──────────────────────────────────────────────────

  it("should return response parts as-is on timeout", async () => {
    const client = makeClient({
      messagesResult: {
        data: [
          {
            info: { role: "assistant" },
            parts: [
              { type: "patch", files: ["auth/overview.md", "auth/api.md"] },
              { type: "text", text: "I wrote some files" },
            ],
          },
        ],
        error: undefined,
      },
    });
    const tracker = makeTracker({ trackResult: "timeout" });
    const verbose = vi.fn();

    const result = await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { verbose, tracker },
    );

    // Should return the accumulated response parts as-is (no synthesized manifest)
    expect(result).toEqual([
      { type: "patch", files: ["auth/overview.md", "auth/api.md"] },
      { type: "text", text: "I wrote some files" },
    ]);

    // Verbose should mention timeout
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("timed out"))).toBe(true);
  });

  it("should return response parts on timeout even with only text parts", async () => {
    const client = makeClient({
      messagesResult: {
        data: [
          {
            info: { role: "assistant" },
            parts: [
              { type: "text", text: "I was working on it..." },
            ],
          },
        ],
        error: undefined,
      },
    });
    const tracker = makeTracker({ trackResult: "timeout" });
    const verbose = vi.fn();

    const result = await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { verbose, tracker },
    );

    // Should return the existing response parts as-is (even though timed out)
    expect(result).toEqual([
      { type: "text", text: "I was working on it..." },
    ]);

    // Verbose should mention timeout
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("timed out"))).toBe(true);
  });

  it("should find the last assistant message (not first)", async () => {
    const client = makeClient({
      messagesResult: {
        data: [
          {
            info: { role: "assistant" },
            parts: [{ type: "text", text: "old response" }],
          },
          {
            info: { role: "user" },
            parts: [{ type: "text", text: "user message" }],
          },
          {
            info: { role: "assistant" },
            parts: [{ type: "text", text: '{ "filesWritten": ["latest.md"] }' }],
          },
        ],
        error: undefined,
      },
    });
    const tracker = makeTracker();

    const result = await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { tracker },
    );

    expect(result).toEqual([
      { type: "text", text: '{ "filesWritten": ["latest.md"] }' },
    ]);
  });
});
