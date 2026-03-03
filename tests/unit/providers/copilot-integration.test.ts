import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CopilotProvider } from "../../../src/providers/copilot.js";
import type { CopilotSessionLike, CopilotClientLike, CreateCopilotClientFn } from "../../../src/providers/copilot.js";
import type { ProviderConfig } from "../../../src/providers/types.js";

vi.mock("@github/copilot-sdk", () => ({
  CopilotClient: vi.fn(),
  CopilotSession: vi.fn(),
  approveAll: vi.fn(),
}));

// ── Mock Types ──────────────────────────────────────────────────────────

interface MockCopilotSession extends CopilotSessionLike {
  _dispatchEvent: (event: { type: string; data?: Record<string, unknown>; [key: string]: unknown }) => void;
}

// ── Helper Factories ────────────────────────────────────────────────────

function makeMockCopilotSession(overrides?: {
  sessionId?: string;
  messages?: Array<{ type: string; data?: { content?: string } }>;
}): MockCopilotSession {
  const eventHandlers = new Map<string, Array<(...args: unknown[]) => void>>();

  return {
    sessionId: overrides?.sessionId ?? "copilot-session-1",
    send: vi.fn().mockResolvedValue("msg-1"),
    getMessages: vi.fn().mockResolvedValue(overrides?.messages ?? []),
    destroy: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn().mockResolvedValue(undefined),
    on: vi.fn().mockImplementation(
      (eventType: string, handler: (...args: unknown[]) => void) => {
        const handlers = eventHandlers.get(eventType) ?? [];
        handlers.push(handler);
        eventHandlers.set(eventType, handlers);
        return () => { /* unsubscribe */ };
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
}): CopilotClientLike {
  let sessionIndex = 0;
  const sessions = overrides?.sessions ?? [makeMockCopilotSession()];

  return {
    createSession: vi.fn().mockImplementation(async () => {
      const session = sessions[sessionIndex] ?? sessions[sessions.length - 1]!;
      sessionIndex++;
      return session;
    }),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    on: vi.fn().mockReturnValue(() => {}),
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
    process.env.COPILOT_GITHUB_TOKEN = "ghp_integration_test";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("full lifecycle", () => {
    it("initialize -> createSession -> prompt -> cleanup", async () => {
      const mockSession = makeMockCopilotSession({
        sessionId: "integ-session-1",
        messages: [
          { type: "assistant.message", data: { content: "Generated documentation content" } },
        ],
      });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const stopFn = vi.fn().mockResolvedValue(undefined);
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: stopFn,
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);

      // Step 1: Initialize
      await provider.initialize();
      expect(factory).toHaveBeenCalledOnce();

      // Step 2: Create session
      const sessionId = await provider.createSession();
      expect(sessionId).toBe("integ-session-1");

      // Step 3: Prompt — dispatch session.idle after send() has registered the handler
      const promptPromise = provider.prompt(sessionId, "Generate docs for auth module");
      // Allow prompt()'s await send() to complete so the on("session.idle") handler is registered
      await new Promise<void>((r) => setImmediate(r));
      mockSession._dispatchEvent({ type: "session.idle", data: {} });
      const result = await promptPromise;
      expect(result).toBe("Generated documentation content");

      // Step 4: Cleanup
      await provider.cleanup();
      expect(stopFn).toHaveBeenCalledOnce();
    });

    it("prompt returns null when no assistant message in session", async () => {
      const mockSession = makeMockCopilotSession({
        sessionId: "empty-session-1",
        messages: [], // no assistant message
      });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      const sessionId = await provider.createSession();

      const promptPromise = provider.prompt(sessionId, "Hello");
      await new Promise<void>((r) => setImmediate(r));
      mockSession._dispatchEvent({ type: "session.idle", data: {} });
      const result = await promptPromise;
      expect(result).toBeNull();

      await provider.cleanup();
    });

    it("prompt rejects on session.error event", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "error-session-1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      const sessionId = await provider.createSession();

      const promptPromise = provider.prompt(sessionId, "Hello");
      await new Promise<void>((r) => setImmediate(r));
      mockSession._dispatchEvent({ type: "session.error", data: { message: "API error" } });
      await expect(promptPromise).rejects.toThrow("Copilot session error: API error");

      await provider.cleanup();
    });

    it("createSession throws when not initialized", async () => {
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: makeMockCopilotClient(),
        stop: vi.fn(),
      }) as unknown as CreateCopilotClientFn;
      const provider = new CopilotProvider(makeConfig(), factory);
      await expect(provider.createSession()).rejects.toThrow("CopilotProvider not initialized");
    });
  });

  describe("shutdown and cleanup", () => {
    it("cleanup after initialize calls stop()", async () => {
      const stopFn = vi.fn().mockResolvedValue(undefined);
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: makeMockCopilotClient(),
        stop: stopFn,
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.cleanup();
      expect(stopFn).toHaveBeenCalledOnce();
    });

    it("createSession throws after cleanup", async () => {
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: makeMockCopilotClient(),
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.cleanup();
      await expect(provider.createSession()).rejects.toThrow("CopilotProvider not initialized");
    });
  });

  describe("idempotency", () => {
    it("double initialize is a no-op — factory called only once", async () => {
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: makeMockCopilotClient(),
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.initialize();
      expect(factory).toHaveBeenCalledOnce();
    });
  });
});
