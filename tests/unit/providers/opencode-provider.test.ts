import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenCodeProvider, READ_ONLY_BASH, ORG_AGENT_BASH } from "../../../src/providers/index.js";
import type { ProviderConfig } from "../../../src/providers/types.js";
import type { CreateOpencodeFn } from "../../../src/providers/opencode.js";

vi.mock("../../../src/server-utils.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/server-utils.js")>();
  return {
    ...actual,
    trackServer: vi.fn(),
    untrackServer: vi.fn(),
    startWithRetry: actual.startWithRetry,
  };
});

function makeConfig(overrides?: Partial<ProviderConfig>): ProviderConfig {
  return {
    model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    destinationPath: "/project/docs",
    ...overrides,
  };
}

function makeMockFactory(overrides?: {
  client?: unknown;
  server?: { url: string; close: ReturnType<typeof vi.fn> };
  shouldThrow?: Error;
}): CreateOpencodeFn {
  if (overrides?.shouldThrow) {
    return vi.fn().mockRejectedValue(overrides.shouldThrow) as unknown as CreateOpencodeFn;
  }

  const mockClient = overrides?.client ?? {
    session: {
      create: vi.fn(),
      promptAsync: vi.fn(),
      status: vi.fn().mockResolvedValue({ data: {} }),
      messages: vi.fn(),
      abort: vi.fn(),
      delete: vi.fn(),
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({
        stream: (async function* () {
          /* empty */
        })(),
      }),
    },
  };

  const mockServer = overrides?.server ?? {
    url: "http://localhost:12345",
    close: vi.fn(),
  };

  return vi.fn().mockResolvedValue({
    client: mockClient,
    server: mockServer,
  }) as unknown as CreateOpencodeFn;
}

const mockFindPort = vi.fn().mockResolvedValue(54321);

describe("OpenCodeProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("constructor and config", () => {
    it("exposes the config via the config property", () => {
      const cfg = makeConfig();
      const provider = new OpenCodeProvider(cfg, makeMockFactory(), mockFindPort);
      expect(provider.config).toEqual(cfg);
    });

    it("model getter returns pre-prefixed modelID as-is", () => {
      const provider = new OpenCodeProvider(
        makeConfig({ model: { providerID: "opencode", modelID: "github-copilot/opus-4.6" } }),
        makeMockFactory(),
        mockFindPort,
      );
      // Should be "github-copilot/opus-4.6", NOT "opencode/github-copilot/opus-4.6"
      expect(provider.model).toBe("github-copilot/opus-4.6");
    });

    it("model getter prefixes providerID/modelID for non-prefixed models", () => {
      const provider = new OpenCodeProvider(
        makeConfig({ model: { providerID: "anthropic", modelID: "claude-sonnet-4" } }),
        makeMockFactory(),
        mockFindPort,
      );
      expect(provider.model).toBe("anthropic/claude-sonnet-4");
    });

    it("model getter returns undefined when modelID is 'default'", () => {
      const provider = new OpenCodeProvider(
        makeConfig({ model: { providerID: "opencode", modelID: "default" } }),
        makeMockFactory(),
        mockFindPort,
      );
      expect(provider.model).toBeUndefined();
    });

    it("prompt() sends decoded providerID and modelID for pre-encoded model", async () => {
      const promptAsyncFn = vi.fn().mockResolvedValue({ data: undefined });
      const mockClient = {
        session: {
          create: vi.fn().mockResolvedValue({ data: { id: "session-1" } }),
          promptAsync: promptAsyncFn,
          messages: vi.fn().mockResolvedValue({ data: [] }),
          abort: vi.fn().mockResolvedValue({ data: true }),
          delete: vi.fn().mockResolvedValue({ data: true }),
        },
        event: {
          subscribe: vi.fn().mockResolvedValue({ stream: (async function* () {})() }),
        },
      };
      const factory = makeMockFactory({ client: mockClient });
      const provider = new OpenCodeProvider(
        makeConfig({ model: { providerID: "opencode", modelID: "github-copilot/claude-opus-4.6" } }),
        factory,
        mockFindPort,
      );
      await provider.initialize();
      await provider.prompt("session-1", "hello");

      expect(promptAsyncFn).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            model: { providerID: "github-copilot", modelID: "claude-opus-4.6" },
          }),
        }),
      );
    });

    it("prompt() sends providerID and modelID as-is for regular model", async () => {
      const promptAsyncFn = vi.fn().mockResolvedValue({ data: undefined });
      const mockClient = {
        session: {
          create: vi.fn().mockResolvedValue({ data: { id: "session-1" } }),
          promptAsync: promptAsyncFn,
          messages: vi.fn().mockResolvedValue({ data: [] }),
          abort: vi.fn().mockResolvedValue({ data: true }),
          delete: vi.fn().mockResolvedValue({ data: true }),
        },
        event: {
          subscribe: vi.fn().mockResolvedValue({ stream: (async function* () {})() }),
        },
      };
      const factory = makeMockFactory({ client: mockClient });
      const provider = new OpenCodeProvider(
        makeConfig({ model: { providerID: "anthropic", modelID: "claude-sonnet-4" } }),
        factory,
        mockFindPort,
      );
      await provider.initialize();
      await provider.prompt("session-1", "hello");

      expect(promptAsyncFn).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
          }),
        }),
      );
    });
  });

  describe("initialize", () => {
    it("calls the factory to start the OpenCode server", async () => {
      const factory = makeMockFactory();
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await provider.initialize();
      expect(factory).toHaveBeenCalledOnce();
    });

    it("is a no-op when called a second time", async () => {
      const factory = makeMockFactory();
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await provider.initialize();
      await provider.initialize();
      expect(factory).toHaveBeenCalledOnce();
    });

    it("constructs model string from providerID/modelID", async () => {
      const factory = makeMockFactory();
      const provider = new OpenCodeProvider(
        makeConfig({ model: { providerID: "anthropic", modelID: "claude-sonnet-4" } }),
        factory,
        mockFindPort,
      );
      await provider.initialize();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
      expect((callArgs.config as Record<string, unknown>).model).toBe("anthropic/claude-sonnet-4");
    });

    it("passes pre-prefixed modelID as-is (does not double-prefix)", async () => {
      const factory = makeMockFactory();
      const provider = new OpenCodeProvider(
        makeConfig({ model: { providerID: "opencode", modelID: "github-copilot/opus-4.6" } }),
        factory,
        mockFindPort,
      );
      await provider.initialize();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
      // Should be "github-copilot/opus-4.6", NOT "opencode/github-copilot/opus-4.6"
      expect((callArgs.config as Record<string, unknown>).model).toBe("github-copilot/opus-4.6");
    });

    it("omits config.model when modelID is 'default'", async () => {
      const factory = makeMockFactory();
      const provider = new OpenCodeProvider(
        makeConfig({ model: { providerID: "opencode", modelID: "default" } }),
        factory,
        mockFindPort,
      );
      await provider.initialize();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
      expect((callArgs.config as Record<string, unknown>).model).toBeUndefined();
    });

    it("passes the discovered port to the factory", async () => {
      const factory = makeMockFactory();
      mockFindPort.mockResolvedValue(9999);
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await provider.initialize();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
      expect(callArgs.port).toBe(9999);
    });

    it("throws with descriptive error when server fails to start", async () => {
      const factory = makeMockFactory({ shouldThrow: new Error("EADDRINUSE") });
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await expect(provider.initialize()).rejects.toThrow("Failed to start OpenCode server");
    });

    it("includes port-conflict hint for EADDRINUSE errors", async () => {
      const factory = makeMockFactory({ shouldThrow: new Error("EADDRINUSE") });
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await expect(provider.initialize()).rejects.toThrow("A process is already using this port");
    });

    it("includes Node.js/network hint for non-port errors", async () => {
      const factory = makeMockFactory({ shouldThrow: new Error("something went wrong") });
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await expect(provider.initialize()).rejects.toThrow("Node.js version issue (requires 20+)");
    });

    it("includes --verbose hint in error message", async () => {
      const factory = makeMockFactory({ shouldThrow: new Error("something went wrong") });
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await expect(provider.initialize()).rejects.toThrow("Run with --verbose for detailed logs.");
    });
  });

  describe("session and event properties", () => {
    it("session.promptAsync throws if called before initialize", async () => {
      const provider = new OpenCodeProvider(makeConfig(), makeMockFactory(), mockFindPort);
      await expect(provider.session.promptAsync({
        path: { id: "s" },
        body: { parts: [{ type: "text", text: "hi" }] },
      })).rejects.toThrow("OpenCodeProvider not initialized");
    });

    it("session property is accessible after initialization", async () => {
      const factory = makeMockFactory();
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await provider.initialize();
      expect(provider.session).toHaveProperty("promptAsync");
      expect(provider.event).toHaveProperty("subscribe");
    });
  });

  describe("createSession", () => {
    it("throws if called before initialize", async () => {
      const mockClient = {
        session: { create: vi.fn().mockResolvedValue({ data: { id: "s1" } }), promptAsync: vi.fn(), status: vi.fn().mockResolvedValue({ data: {} }), messages: vi.fn(), abort: vi.fn(), delete: vi.fn() },
        event: { subscribe: vi.fn().mockResolvedValue({ stream: (async function* () {})() }) },
      };
      const factory = makeMockFactory({ client: mockClient });
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await expect(provider.createSession()).rejects.toThrow("OpenCodeProvider not initialized");
    });

    it("returns a session ID after initialization", async () => {
      const mockClient = {
        session: { create: vi.fn().mockResolvedValue({ data: { id: "session-abc" } }), promptAsync: vi.fn(), status: vi.fn().mockResolvedValue({ data: {} }), messages: vi.fn(), abort: vi.fn(), delete: vi.fn() },
        event: { subscribe: vi.fn().mockResolvedValue({ stream: (async function* () {})() }) },
      };
      const factory = makeMockFactory({ client: mockClient });
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await provider.initialize();
      const sessionId = await provider.createSession();
      expect(sessionId).toBe("session-abc");
    });
  });

  describe("shutdown", () => {
    it("calls server.close() on shutdown", async () => {
      const closeFn = vi.fn();
      const factory = makeMockFactory({ server: { url: "http://localhost:12345", close: closeFn } });
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await provider.initialize();
      await provider.shutdown();
      expect(closeFn).toHaveBeenCalled();
    });

    it("is a no-op if never initialized", async () => {
      const provider = new OpenCodeProvider(makeConfig(), makeMockFactory(), mockFindPort);
      await expect(provider.shutdown()).resolves.toBeUndefined();
    });

    it("prevents createSession after cleanup", async () => {
      const mockClient = {
        session: { create: vi.fn().mockResolvedValue({ data: { id: "s" } }), promptAsync: vi.fn(), status: vi.fn().mockResolvedValue({ data: {} }), messages: vi.fn(), abort: vi.fn(), delete: vi.fn() },
        event: { subscribe: vi.fn().mockResolvedValue({ stream: (async function* () {})() }) },
      };
      const factory = makeMockFactory({ client: mockClient });
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await provider.initialize();
      await provider.shutdown();
      await expect(provider.createSession()).rejects.toThrow("OpenCodeProvider not initialized");
    });
  });

  describe("permission configuration", () => {
    it("configures per-agent permissions", async () => {
      const factory = makeMockFactory();
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await provider.initialize();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
      const agent = (callArgs.config as Record<string, unknown>).agent as Record<string, unknown>;
      expect(agent).toHaveProperty("hem-explore");
      expect(agent).toHaveProperty("hem-doc");
      expect(agent).toHaveProperty("hem-arch");
      expect(agent).toHaveProperty("hem-org");
      expect(agent).toHaveProperty("hem-xref");
      expect(agent).toHaveProperty("hem-group");
    });

    it("sets global baseline permissions to deny", async () => {
      const factory = makeMockFactory();
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await provider.initialize();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
      const permission = (callArgs.config as Record<string, unknown>).permission as Record<string, string>;
      expect(permission.edit).toBe("deny");
      expect(permission.bash).toBe("deny");
      expect(permission.webfetch).toBe("deny");
    });

    it("configures the broadcast MCP server", async () => {
      const factory = makeMockFactory();
      const provider = new OpenCodeProvider(makeConfig(), factory, mockFindPort);
      await provider.initialize();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
      const mcp = (callArgs.config as Record<string, unknown>).mcp as Record<string, unknown>;
      const broadcast = mcp["hem-broadcast"] as Record<string, unknown>;
      expect(broadcast.type).toBe("local");
      expect(broadcast.enabled).toBe(true);
    });
  });
});
