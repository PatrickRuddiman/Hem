import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CopilotProvider } from "../../../src/providers/copilot.js";
import { CopilotSessionAdapter } from "../../../src/providers/copilot-adapter.js";
import type { CopilotSessionLike, CopilotClientLike } from "../../../src/providers/copilot-adapter.js";
import type { ProviderConfig } from "../../../src/providers/types.js";
import type { CreateCopilotClientFn } from "../../../src/providers/copilot.js";
import { createSessionTracker } from "../../../src/session.js";
import type { SessionTracker } from "../../../src/session.js";

vi.mock("@github/copilot-sdk", () => ({
  CopilotClient: vi.fn(),
  CopilotSession: vi.fn(),
  approveAll: vi.fn(),
}));

// ── Mock Types ──────────────────────────────────────────────────────────

interface MockCopilotSession extends CopilotSessionLike {
  _dispatchEvent: (event: { type: string; data?: Record<string, unknown>; [key: string]: unknown }) => void;
}

interface MockCopilotClient extends CopilotClientLike {
  _dispatchLifecycleEvent: (event: { type: string; sessionId: string }) => void;
}

// ── Helper Factories ────────────────────────────────────────────────────

function makeMockCopilotSession(overrides?: {
  sessionId?: string;
  sendResult?: string;
  messages?: Array<{ type: string; data?: { content?: string } }>;
}): MockCopilotSession {
  const eventHandlers = new Map<string, Array<(...args: unknown[]) => void>>();

  return {
    sessionId: overrides?.sessionId ?? "copilot-session-1",
    send: vi.fn().mockResolvedValue(overrides?.sendResult ?? "msg-1"),
    getMessages: vi.fn().mockResolvedValue(overrides?.messages ?? []),
    destroy: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn().mockResolvedValue(undefined),
    on: vi.fn().mockImplementation(
      (eventType: string, handler: (...args: unknown[]) => void) => {
        const handlers = eventHandlers.get(eventType) ?? [];
        handlers.push(handler);
        eventHandlers.set(eventType, handlers);
        return () => {
          /* unsubscribe */
        };
      },
    ),
    _dispatchEvent: (event: { type: string; data?: Record<string, unknown>; [key: string]: unknown }) => {
      const handlers = eventHandlers.get(event.type) ?? [];
      for (const h of handlers) h(event);
    },
  };
}

function makeMockCopilotClient(overrides?: {
  sessions?: MockCopilotSession[];
}): MockCopilotClient {
  const lifecycleHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
  let sessionIndex = 0;
  const sessions = overrides?.sessions ?? [makeMockCopilotSession()];

  return {
    createSession: vi.fn().mockImplementation(async () => {
      const session = sessions[sessionIndex] ?? sessions[sessions.length - 1]!;
      sessionIndex++;
      return session;
    }),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    on: vi.fn().mockImplementation(
      (eventType: string, handler: (...args: unknown[]) => void) => {
        const handlers = lifecycleHandlers.get(eventType) ?? [];
        handlers.push(handler);
        lifecycleHandlers.set(eventType, handlers);
        return () => {};
      },
    ),
    _dispatchLifecycleEvent: (event: { type: string; sessionId: string }) => {
      const handlers = lifecycleHandlers.get(event.type) ?? [];
      for (const h of handlers) h(event);
    },
  };
}

function makeConfig(overrides?: Partial<ProviderConfig>): ProviderConfig {
  return {
    model: { providerID: "github-copilot", modelID: "gpt-4o" },
    destinationPath: "/project/docs",
    ...overrides,
  };
}

// ── Tests ───────────────────────────────────────────────────────────────

describe("CopilotProvider integration", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.useRealTimers();
  });

  describe("full lifecycle", () => {
    it("initialize -> getClient -> create session -> promptAsync -> poll status -> read messages -> shutdown", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_integration_test";

      const mockSession = makeMockCopilotSession({
        sessionId: "integ-session-1",
        messages: [
          { type: "assistant.message", data: { content: "Generated documentation content" } },
        ],
      });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-4o");

      const stopFn = vi.fn().mockResolvedValue(undefined);
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: adapter,
        stop: stopFn,
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);

      // Step 1: Initialize
      await provider.initialize();

      // Step 2: Get client
      const client = provider.getClient();
      expect(client).toBeDefined();
      expect(client).toHaveProperty("session");
      expect(client).toHaveProperty("event");

      // Step 3: Create session
      const createResult = await client.session.create();
      expect(createResult.data?.id).toBe("integ-session-1");

      // Step 4: Send prompt
      await client.session.promptAsync({
        path: { id: "integ-session-1" },
        body: { parts: [{ type: "text", text: "Generate docs for auth module" }] },
      });

      // Step 5: Verify status is busy
      const statusResult = await client.session.status();
      expect(statusResult.data?.["integ-session-1"]?.type).toBe("busy");

      // Step 6: Simulate session completion
      mockSession._dispatchEvent({ type: "session.idle", data: {} });

      // Step 7: Verify status no longer contains the session
      const doneStatus = await client.session.status();
      expect(doneStatus.data?.["integ-session-1"]).toBeUndefined();

      // Step 8: Wait for message store to populate (async getMessages() call)
      await vi.waitFor(async () => {
        const msgResult = await client.session.messages({ path: { id: "integ-session-1" } });
        expect(msgResult.data).toEqual([
          {
            info: { role: "assistant" },
            parts: [{ type: "text", text: "Generated documentation content" }],
          },
        ]);
      });

      // Step 9: Shutdown
      await provider.shutdown();
      expect(stopFn).toHaveBeenCalledOnce();

      // Step 10: Verify client throws after shutdown
      expect(() => provider.getClient()).toThrow("CopilotProvider has not been initialized");
    });
  });

  describe("SessionTracker resolution", () => {
    it("resolves sessions when adapter marks them complete via status map removal", async () => {
      vi.useFakeTimers();
      process.env.COPILOT_GITHUB_TOKEN = "ghp_tracker_test";

      const mockSession = makeMockCopilotSession({
        sessionId: "tracker-session-1",
        messages: [
          { type: "assistant.message", data: { content: "Tracker test content" } },
        ],
      });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-4o");

      const stopFn = vi.fn().mockResolvedValue(undefined);
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: adapter,
        stop: stopFn,
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();

      const client = provider.getClient();

      // Create tracker directly with short poll interval for testing
      const tracker = createSessionTracker(client, { pollIntervalMs: 10 });

      // Create session and prompt
      await client.session.create();
      await client.session.promptAsync({
        path: { id: "tracker-session-1" },
        body: { parts: [{ type: "text", text: "Generate docs" }] },
      });

      // Start tracking
      const trackPromise = tracker.track("tracker-session-1", "integration-test");

      // Advance timers to trigger a poll — session should be busy
      await vi.advanceTimersByTimeAsync(10);

      // Verify the track promise has NOT resolved yet
      let resolved = false;
      void trackPromise.then(() => { resolved = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(resolved).toBe(false);

      // Dispatch session.idle to trigger completion
      mockSession._dispatchEvent({ type: "session.idle", data: {} });

      // Advance timers to trigger another poll — session should now be gone from status map
      await vi.advanceTimersByTimeAsync(10);

      // Assert the track promise resolves to "done"
      const result = await trackPromise;
      expect(result).toBe("done");

      tracker.stop();
      await provider.shutdown();
    });

    it("tracks multiple sessions and resolves them independently", async () => {
      vi.useFakeTimers();
      process.env.COPILOT_GITHUB_TOKEN = "ghp_multi_test";

      const mockSession1 = makeMockCopilotSession({
        sessionId: "multi-session-1",
        messages: [
          { type: "assistant.message", data: { content: "Content from session 1" } },
        ],
      });
      const mockSession2 = makeMockCopilotSession({
        sessionId: "multi-session-2",
        messages: [
          { type: "assistant.message", data: { content: "Content from session 2" } },
        ],
      });
      const mockClient = makeMockCopilotClient({
        sessions: [mockSession1, mockSession2],
      });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-4o");

      const stopFn = vi.fn().mockResolvedValue(undefined);
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: adapter,
        stop: stopFn,
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();

      const client = provider.getClient();
      const tracker = createSessionTracker(client, { pollIntervalMs: 10 });

      // Create and prompt both sessions
      await client.session.create();
      await client.session.create();
      await client.session.promptAsync({
        path: { id: "multi-session-1" },
        body: { parts: [{ type: "text", text: "Docs for module A" }] },
      });
      await client.session.promptAsync({
        path: { id: "multi-session-2" },
        body: { parts: [{ type: "text", text: "Docs for module B" }] },
      });

      // Track both sessions
      const track1 = tracker.track("multi-session-1", "session-1");
      const track2 = tracker.track("multi-session-2", "session-2");

      // Advance timers — both should be busy
      await vi.advanceTimersByTimeAsync(10);

      let resolved1 = false;
      let resolved2 = false;
      void track1.then(() => { resolved1 = true; });
      void track2.then(() => { resolved2 = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(resolved1).toBe(false);
      expect(resolved2).toBe(false);

      // Dispatch session.idle on only the FIRST mock session
      mockSession1._dispatchEvent({ type: "session.idle", data: {} });

      // Advance timers — first should resolve, second should not
      await vi.advanceTimersByTimeAsync(10);
      const result1 = await track1;
      expect(result1).toBe("done");

      // Second should still be pending
      await vi.advanceTimersByTimeAsync(0);
      expect(resolved2).toBe(false);

      // Dispatch session.idle on the second mock session
      mockSession2._dispatchEvent({ type: "session.idle", data: {} });

      // Advance timers — second should resolve
      await vi.advanceTimersByTimeAsync(10);
      const result2 = await track2;
      expect(result2).toBe("done");

      tracker.stop();
      await provider.shutdown();
    });

    it("verifies the adapter-tracker contract: tracker resolves via status map removal", async () => {
      vi.useFakeTimers();
      process.env.COPILOT_GITHUB_TOKEN = "ghp_contract_test";

      const mockSession = makeMockCopilotSession({
        sessionId: "contract-session-1",
        messages: [
          { type: "assistant.message", data: { content: "Contract test content" } },
        ],
      });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-4o");

      // Create tracker directly on the adapter
      const tracker = createSessionTracker(adapter, { pollIntervalMs: 10 });

      // Create session, prompt it, track it
      await adapter.session.create();
      await adapter.session.promptAsync({
        path: { id: "contract-session-1" },
        body: { parts: [{ type: "text", text: "Contract test prompt" }] },
      });

      const trackPromise = tracker.track("contract-session-1", "contract-test");

      // Poll once — session is "busy" in status map, tracker should NOT resolve
      await vi.advanceTimersByTimeAsync(10);

      let resolved = false;
      void trackPromise.then(() => { resolved = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(resolved).toBe(false);

      // Dispatch session.idle event — adapter removes from status map
      mockSession._dispatchEvent({ type: "session.idle", data: {} });

      // Poll again — tracker should resolve "done"
      await vi.advanceTimersByTimeAsync(10);

      const result = await trackPromise;
      expect(result).toBe("done");

      tracker.stop();
    });
  });

  describe("shutdown and cleanup", () => {
    it("shutdown after initialize cleans up properly", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_shutdown_test";

      const mockSession = makeMockCopilotSession({ sessionId: "shutdown-session-1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-4o");

      const stopFn = vi.fn().mockResolvedValue(undefined);
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: adapter,
        stop: stopFn,
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();

      const client = provider.getClient();
      await client.session.create();
      await client.session.promptAsync({
        path: { id: "shutdown-session-1" },
        body: { parts: [{ type: "text", text: "Some prompt" }] },
      });

      // Shutdown
      await provider.shutdown();

      // Verify stop function was called
      expect(stopFn).toHaveBeenCalledOnce();

      // Verify getClient throws after shutdown
      expect(() => provider.getClient()).toThrow("CopilotProvider has not been initialized");

      // Verify createTracker throws after shutdown
      expect(() => provider.createTracker()).toThrow("CopilotProvider has not been initialized");
    });
  });

  describe("idempotency", () => {
    it("double initialize is a no-op — factory called only once", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_idempotent_test";

      const mockSession = makeMockCopilotSession({ sessionId: "idempotent-session-1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-4o");

      const stopFn = vi.fn().mockResolvedValue(undefined);
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: adapter,
        stop: stopFn,
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);

      // Initialize twice
      await provider.initialize();
      await provider.initialize();

      // Assert factory was called only once
      expect(factory).toHaveBeenCalledOnce();

      // Verify client is the same object on both getClient() calls
      const client1 = provider.getClient();
      const client2 = provider.getClient();
      expect(client1).toBe(client2);

      await provider.shutdown();
    });
  });
});
