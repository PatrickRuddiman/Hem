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
  _capturedConfig?: Parameters<CopilotClientLike["createSession"]>[0];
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
  captureConfig?: (config: Parameters<CopilotClientLike["createSession"]>[0]) => void;
}): CopilotClientLike {
  let sessionIndex = 0;
  const sessions = overrides?.sessions ?? [makeMockCopilotSession()];

  return {
    createSession: vi.fn().mockImplementation(async (config?: Parameters<CopilotClientLike["createSession"]>[0]) => {
      overrides?.captureConfig?.(config);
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

  describe("MCP server configuration", () => {
    it("passes mcpServers config with hem-broadcast to createSession", async () => {
      let capturedConfig: Parameters<CopilotClientLike["createSession"]>[0];
      const mockClient = makeMockCopilotClient({
        captureConfig: (cfg) => { capturedConfig = cfg; },
      });
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.createSession();

      expect(capturedConfig!.mcpServers).toHaveProperty("hem-broadcast");
      expect(capturedConfig!.mcpServers!["hem-broadcast"]).toMatchObject({
        type: "local",
        command: "node",
        tools: ["*"],
      });
      expect(capturedConfig!.mcpServers!["hem-broadcast"]!.args).toHaveLength(1);
      expect(capturedConfig!.mcpServers!["hem-broadcast"]!.args![0]).toContain("broadcast-mcp.js");
    });

    it("passes workingDirectory matching destinationPath", async () => {
      let capturedConfig: Parameters<CopilotClientLike["createSession"]>[0];
      const mockClient = makeMockCopilotClient({
        captureConfig: (cfg) => { capturedConfig = cfg; },
      });
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig({ destinationPath: "/my/docs" }), factory);
      await provider.initialize();
      await provider.createSession();

      expect(capturedConfig!.workingDirectory).toBe("/my/docs");
    });
  });

  describe("permission enforcement", () => {
    async function makeProviderWithPermissionCapture() {
      let capturedPermHandler: ((req: { kind: string; command?: string }, ctx: { sessionId: string }) => { kind: string }) | undefined;
      const mockClient = makeMockCopilotClient({
        captureConfig: (cfg) => {
          capturedPermHandler = cfg?.onPermissionRequest as typeof capturedPermHandler;
        },
      });
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      const sessionId = await provider.createSession();

      return { provider, sessionId, getPermHandler: () => capturedPermHandler! };
    }

    it("allows write for hem-doc agent", async () => {
      const { provider, sessionId, getPermHandler } = await makeProviderWithPermissionCapture();
      const mockSession = (provider as any)._sessions.get(sessionId) as MockCopilotSession;

      // Trigger agent context by prompting with agent name
      const promptPromise = provider.prompt(sessionId, "write docs", { agent: "hem-doc" });
      await new Promise<void>((r) => setImmediate(r));
      mockSession._dispatchEvent({ type: "session.idle" });
      await promptPromise;

      const result = getPermHandler()({ kind: "write" }, { sessionId });
      expect(result.kind).toBe("approved");
    });

    it("denies write for hem-explore agent", async () => {
      const { provider, sessionId, getPermHandler } = await makeProviderWithPermissionCapture();
      const mockSession = (provider as any)._sessions.get(sessionId) as MockCopilotSession;

      const promptPromise = provider.prompt(sessionId, "explore", { agent: "hem-explore" });
      await new Promise<void>((r) => setImmediate(r));
      mockSession._dispatchEvent({ type: "session.idle" });
      await promptPromise;

      const result = getPermHandler()({ kind: "write" }, { sessionId });
      expect(result.kind).toBe("denied-by-rules");
    });

    it("allows read-only shell commands for hem-explore", async () => {
      const { provider, sessionId, getPermHandler } = await makeProviderWithPermissionCapture();
      const mockSession = (provider as any)._sessions.get(sessionId) as MockCopilotSession;

      const promptPromise = provider.prompt(sessionId, "explore", { agent: "hem-explore" });
      await new Promise<void>((r) => setImmediate(r));
      mockSession._dispatchEvent({ type: "session.idle" });
      await promptPromise;

      expect(getPermHandler()({ kind: "shell", command: "cat src/index.ts" }, { sessionId }).kind).toBe("approved");
      expect(getPermHandler()({ kind: "shell", command: "grep pattern src/" }, { sessionId }).kind).toBe("approved");
      expect(getPermHandler()({ kind: "shell", command: "rm -rf /tmp" }, { sessionId }).kind).toBe("denied-by-rules");
    });

    it("allows rm for hem-org agent (ORG_AGENT_BASH)", async () => {
      const { provider, sessionId, getPermHandler } = await makeProviderWithPermissionCapture();
      const mockSession = (provider as any)._sessions.get(sessionId) as MockCopilotSession;

      const promptPromise = provider.prompt(sessionId, "organize", { agent: "hem-org" });
      await new Promise<void>((r) => setImmediate(r));
      mockSession._dispatchEvent({ type: "session.idle" });
      await promptPromise;

      expect(getPermHandler()({ kind: "shell", command: "rm old-file.md" }, { sessionId }).kind).toBe("approved");
      expect(getPermHandler()({ kind: "shell", command: "cat file.ts" }, { sessionId }).kind).toBe("approved");
    });

    it("denies url (webfetch) for hem-group agent", async () => {
      const { provider, sessionId, getPermHandler } = await makeProviderWithPermissionCapture();
      const mockSession = (provider as any)._sessions.get(sessionId) as MockCopilotSession;

      const promptPromise = provider.prompt(sessionId, "group", { agent: "hem-group" });
      await new Promise<void>((r) => setImmediate(r));
      mockSession._dispatchEvent({ type: "session.idle" });
      await promptPromise;

      expect(getPermHandler()({ kind: "url" }, { sessionId }).kind).toBe("denied-by-rules");
    });

    it("always allows mcp requests regardless of agent", async () => {
      const { provider, sessionId, getPermHandler } = await makeProviderWithPermissionCapture();
      const mockSession = (provider as any)._sessions.get(sessionId) as MockCopilotSession;

      const promptPromise = provider.prompt(sessionId, "explore", { agent: "hem-explore" });
      await new Promise<void>((r) => setImmediate(r));
      mockSession._dispatchEvent({ type: "session.idle" });
      await promptPromise;

      expect(getPermHandler()({ kind: "mcp" }, { sessionId }).kind).toBe("approved");
    });

    it("defaults to approve-all before agent name is set", async () => {
      const { getPermHandler } = await makeProviderWithPermissionCapture();
      // No prompt called yet, so agentContext.name is undefined
      expect(getPermHandler()({ kind: "write" }, { sessionId: "any" }).kind).toBe("approved");
    });
  });

  describe("broadcast interception (onPreToolUse)", () => {
    it("emits message.part.updated when broadcast tool is invoked (Copilot CLI plain name)", async () => {
      let capturedHooks: Parameters<CopilotClientLike["createSession"]>[0];
      const mockSession = makeMockCopilotSession({ sessionId: "broadcast-session-1" });
      const mockClient = makeMockCopilotClient({
        sessions: [mockSession],
        captureConfig: (cfg) => { capturedHooks = cfg; },
      });
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      const sessionId = await provider.createSession();

      // Subscribe to SSE events
      const { stream } = await provider.event.subscribe();
      const receivedEvents: { type: string; properties: Record<string, unknown> }[] = [];
      const streamDone = (async () => {
        for await (const event of stream) {
          receivedEvents.push(event as { type: string; properties: Record<string, unknown> });
          if (receivedEvents.length >= 1) break;
        }
      })();

      // Simulate the onPreToolUse hook being called with the broadcast tool.
      // The Copilot CLI passes plain MCP tool names (e.g. "broadcast"), not
      // the "{server}_{tool}" format (e.g. "hem-broadcast_broadcast") used by OpenCode.
      const hook = capturedHooks!.hooks!.onPreToolUse!;
      await hook(
        { toolName: "broadcast", toolArgs: { message: "Hello workers!" } },
        { sessionId },
      );

      await streamDone;

      expect(receivedEvents).toHaveLength(1);
      expect(receivedEvents[0]!.type).toBe("message.part.updated");
      const part = (receivedEvents[0]!.properties.part as Record<string, unknown>);
      expect(part.type).toBe("tool");
      expect(part.sessionID).toBe("broadcast-session-1");
      expect(part.tool).toBe("hem-broadcast_broadcast");
      expect((part.state as Record<string, unknown>).status).toBe("running");
      expect(((part.state as Record<string, unknown>).input as Record<string, unknown>).message).toBe("Hello workers!");

      await provider.cleanup();
    });

    it("does not emit for non-broadcast tools", async () => {
      let capturedHooks: Parameters<CopilotClientLike["createSession"]>[0];
      const mockClient = makeMockCopilotClient({
        captureConfig: (cfg) => { capturedHooks = cfg; },
      });
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      const sessionId = await provider.createSession();

      const { stream } = await provider.event.subscribe();
      const receivedEvents: unknown[] = [];
      const collectPromise = (async () => {
        for await (const event of stream) {
          receivedEvents.push(event);
        }
      })();

      // Invoke a non-broadcast tool
      const hook = capturedHooks!.hooks!.onPreToolUse!;
      await hook(
        { toolName: "bash", toolArgs: { command: "ls" } },
        { sessionId },
      );

      await provider.cleanup();
      await collectPromise;

      expect(receivedEvents).toHaveLength(0);
    });
  });

  describe("SSE event stream", () => {
    it("emits session.idle event when session fires idle", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "idle-session-1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.createSession();

      const { stream } = await provider.event.subscribe();
      const receivedEvents: { type: string; properties: Record<string, unknown> }[] = [];
      const streamDone = (async () => {
        for await (const event of stream) {
          receivedEvents.push(event as { type: string; properties: Record<string, unknown> });
          if (receivedEvents.length >= 1) break;
        }
      })();

      // Fire session.idle on the Copilot session
      mockSession._dispatchEvent({ type: "session.idle" });

      await streamDone;

      expect(receivedEvents[0]!.type).toBe("session.idle");
      expect(receivedEvents[0]!.properties.sessionID).toBe("idle-session-1");

      await provider.cleanup();
    });

    it("emits session.error event when session fires error", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "err-session-1" });
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.createSession();

      const { stream } = await provider.event.subscribe();
      const receivedEvents: { type: string; properties: Record<string, unknown> }[] = [];
      const streamDone = (async () => {
        for await (const event of stream) {
          receivedEvents.push(event as { type: string; properties: Record<string, unknown> });
          if (receivedEvents.length >= 1) break;
        }
      })();

      mockSession._dispatchEvent({ type: "session.error", data: { message: "provider error" } });

      await streamDone;

      expect(receivedEvents[0]!.type).toBe("session.error");
      expect(receivedEvents[0]!.properties.sessionID).toBe("err-session-1");

      await provider.cleanup();
    });

    it("SSE generator terminates cleanly after cleanup()", async () => {
      const mockClient = makeMockCopilotClient();
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();

      const { stream } = await provider.event.subscribe();
      let generatorDone = false;

      const consumePromise = (async () => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        for await (const _ of stream) { /* drain */ }
        generatorDone = true;
      })();

      // Generator should be blocked waiting — not done yet
      await new Promise<void>((r) => setImmediate(r));
      expect(generatorDone).toBe(false);

      // cleanup() should terminate the generator
      await provider.cleanup();
      await consumePromise;
      expect(generatorDone).toBe(true);
    });
  });

  describe("model format", () => {
    it("returns github-copilot/{modelId} format after model is detected", async () => {
      const mockSession = makeMockCopilotSession({ sessionId: "model-session-1" });
      // Simulate rpc.model.getCurrent() returning a modelId
      (mockSession as any).rpc = {
        model: {
          getCurrent: vi.fn().mockResolvedValue({ modelId: "gpt-4o-detected" }),
        },
      };
      const mockClient = makeMockCopilotClient({ sessions: [mockSession] });
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.createSession();

      // Allow model detection microtask to complete
      await new Promise<void>((r) => setImmediate(r));

      expect(provider.model).toBe("github-copilot/gpt-4o-detected");

      await provider.cleanup();
    });

    it("returns undefined model when rpc is not available", async () => {
      const mockClient = makeMockCopilotClient();
      const factory: CreateCopilotClientFn = vi.fn().mockResolvedValue({
        client: mockClient,
        stop: vi.fn().mockResolvedValue(undefined),
      }) as unknown as CreateCopilotClientFn;

      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.createSession();

      await new Promise<void>((r) => setImmediate(r));

      expect(provider.model).toBeUndefined();

      await provider.cleanup();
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
