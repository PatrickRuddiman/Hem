import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SessionClient, SessionStatus, MessagePart, SseEvent } from "../../../src/session.js";
import {
  CopilotSessionAdapter,
  type CopilotSessionLike,
  type CopilotClientLike,
} from "../../../src/providers/copilot-adapter.js";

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

// ── Tests ───────────────────────────────────────────────────────────────

describe("CopilotSessionAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("exposes session and event properties", () => {
    const mockClient = makeMockCopilotClient();
    const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");
    expect(adapter).toHaveProperty("session");
    expect(adapter).toHaveProperty("event");
  });

  it("satisfies the SessionClient interface shape", () => {
    const mockClient = makeMockCopilotClient();
    const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");
    const client: SessionClient = adapter;
    expect(client.session).toBeDefined();
    expect(client.event).toBeDefined();
  });

  describe("session.create", () => {
    it("calls copilotClient.createSession and returns session id", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      const result = await adapter.session.create();

      expect(mockClient.createSession).toHaveBeenCalledOnce();
      expect(result.data).toEqual({ id: "s1" });
      expect(result.error).toBeUndefined();
    });

    it("passes the model from constructor to createSession", async () => {
      const mockClient = makeMockCopilotClient();
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();

      expect(mockClient.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ model: "gpt-5" }),
      );
    });

    it("registers the session in the internal registry", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();

      // Verify by calling promptAsync — would fail if session not registered
      const promptResult = await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });
      expect(promptResult.error).toBeUndefined();
    });

    it("returns error if createSession throws", async () => {
      const mockClient = makeMockCopilotClient();
      (mockClient.createSession as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error("auth failed"),
      );
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      const result = await adapter.session.create();

      expect(result.error).toBeDefined();
      expect(result.data).toBeUndefined();
    });

    it("registers a session.idle listener on the created session", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();

      expect(mockSession.on).toHaveBeenCalledWith("session.idle", expect.any(Function));
    });
  });

  describe("session.promptAsync", () => {
    it("calls copilotSession.send with the prompt text", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "Generate docs" }] },
      });

      expect(mockSession.send).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: "Generate docs" }),
      );
    });

    it("sets the session status to busy after sending", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });

      const statusResult = await adapter.session.status();
      expect(statusResult.data?.["s1"]?.type).toBe("busy");
    });

    it("returns data undefined on success", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      const result = await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });

      expect(result.data).toBeUndefined();
      expect(result.error).toBeUndefined();
    });

    it("returns error when session id is not found", async () => {
      const mockClient = makeMockCopilotClient();
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      const result = await adapter.session.promptAsync({
        path: { id: "nonexistent" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });

      expect(result.error).toBeDefined();
    });

    it("concatenates multiple text parts into a single prompt", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      await adapter.session.promptAsync({
        path: { id: "s1" },
        body: {
          parts: [
            { type: "text", text: "Part one" },
            { type: "text", text: "Part two" },
          ],
        },
      });

      expect(mockSession.send).toHaveBeenCalledWith({ prompt: "Part one\nPart two" });
    });

    it("removes session from status map after session.idle event", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });

      // Verify busy
      const busyStatus = await adapter.session.status();
      expect(busyStatus.data?.["s1"]?.type).toBe("busy");

      // Simulate the Copilot session becoming idle
      mockSession._dispatchEvent({
        type: "session.idle",
        data: {},
      });

      // Status should no longer include the session
      const doneStatus = await adapter.session.status();
      expect(doneStatus.data?.["s1"]).toBeUndefined();
    });
  });

  describe("session.status", () => {
    it("returns empty map when no sessions are active", async () => {
      const mockClient = makeMockCopilotClient();
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      const result = await adapter.session.status();

      expect(result.data).toEqual({});
      expect(result.error).toBeUndefined();
    });

    it("returns busy for sessions that have been prompted", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });

      const result = await adapter.session.status();
      expect(result.data).toEqual({
        s1: expect.objectContaining({ type: "busy" }),
      });
    });

    it("includes idle sessions that have been created but not prompted", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();

      const result = await adapter.session.status();
      expect(result.data?.["s1"]?.type).toBe("idle");
    });

    it("returns a snapshot, not a live reference", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });

      const snapshot1 = await adapter.session.status();
      const snapshot2 = await adapter.session.status();

      // Should be equal but not the same reference
      expect(snapshot1.data).toEqual(snapshot2.data);
      expect(snapshot1.data).not.toBe(snapshot2.data);
    });
  });

  describe("session.messages", () => {
    it("returns empty array when no messages exist for the session", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();

      const result = await adapter.session.messages({ path: { id: "s1" } });
      expect(result.data).toEqual([]);
      expect(result.error).toBeUndefined();
    });

    it("returns converted messages after session.idle fetches messages", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      // Configure getMessages to return assistant.message events
      (mockSession.getMessages as ReturnType<typeof vi.fn>).mockResolvedValue([
        { type: "assistant.message", data: { content: "Here is the documentation." } },
      ]);
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });

      // Simulate session.idle — the handler fetches messages and stores them
      mockSession._dispatchEvent({ type: "session.idle", data: {} });

      // Wait for the async getMessages() promise to resolve
      await vi.waitFor(async () => {
        const result = await adapter.session.messages({ path: { id: "s1" } });
        expect(result.data).toEqual([
          {
            info: { role: "assistant" },
            parts: [{ type: "text", text: "Here is the documentation." }],
          },
        ]);
      });
    });

    it("returns empty array for unknown session ids", async () => {
      const mockClient = makeMockCopilotClient();
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      const result = await adapter.session.messages({ path: { id: "nonexistent" } });
      expect(result.data).toEqual([]);
    });
  });

  describe("session.abort", () => {
    it("calls copilotSession.abort on the underlying session", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      const result = await adapter.session.abort({ path: { id: "s1" } });

      expect(mockSession.abort).toHaveBeenCalledOnce();
      expect(result.data).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it("removes session from status map after abort", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });

      await adapter.session.abort({ path: { id: "s1" } });

      const status = await adapter.session.status();
      expect(status.data?.["s1"]).toBeUndefined();
    });

    it("returns data false when session id is not found", async () => {
      const mockClient = makeMockCopilotClient();
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      const result = await adapter.session.abort({ path: { id: "nonexistent" } });

      expect(result.data).toBe(false);
    });
  });

  describe("session.delete", () => {
    it("calls copilotSession.destroy on the underlying session", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      const result = await adapter.session.delete({ path: { id: "s1" } });

      expect(mockSession.destroy).toHaveBeenCalledOnce();
      expect(result.data).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it("calls copilotClient.deleteSession with the session id", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();
      await adapter.session.delete({ path: { id: "s1" } });

      expect(mockClient.deleteSession).toHaveBeenCalledWith("s1");
    });

    it("cleans up session from all internal maps", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "s1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.session.create();

      // Prompt to populate status map with busy
      await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });

      // Delete should clean up everything
      await adapter.session.delete({ path: { id: "s1" } });

      // Status map should no longer contain the session
      const statusResult = await adapter.session.status();
      expect(statusResult.data?.["s1"]).toBeUndefined();

      // Prompt should return error (session not found)
      const promptResult = await adapter.session.promptAsync({
        path: { id: "s1" },
        body: { parts: [{ type: "text", text: "hello" }] },
      });
      expect(promptResult.error).toBeDefined();
    });

    it("returns data false when session id is not found", async () => {
      const mockClient = makeMockCopilotClient();
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      const result = await adapter.session.delete({ path: { id: "nonexistent" } });

      expect(result.data).toBe(false);
    });
  });

  describe("event.subscribe", () => {
    it("returns an object with an async generator stream property", async () => {
      const mockClient = makeMockCopilotClient();
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      const result = await adapter.event.subscribe();

      expect(result).toHaveProperty("stream");
      expect(result.stream[Symbol.asyncIterator]).toBeDefined();
    });

    it("registers a session.created listener on the copilot client", async () => {
      const mockClient = makeMockCopilotClient();
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      await adapter.event.subscribe();

      expect(mockClient.on).toHaveBeenCalledWith("session.created", expect.any(Function));
    });

    it("yields SseEvent when session.created lifecycle event fires", async () => {
      const mockClient = makeMockCopilotClient();
      const adapter = new CopilotSessionAdapter(mockClient, "gpt-5");

      const { stream } = await adapter.event.subscribe();

      // Simulate the Copilot client emitting a session.created lifecycle event
      mockClient._dispatchLifecycleEvent({
        type: "session.created",
        sessionId: "s1",
      });

      // Read one event from the stream
      const first = await stream.next();
      expect(first.done).toBe(false);

      const event = first.value as SseEvent;
      expect(event.type).toBe("session.created");
      expect(event.properties).toHaveProperty("session");
      expect((event.properties.session as Record<string, unknown>).id).toBe("s1");
    });
  });
});
