import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CopilotProvider } from "../../../src/providers/index.js";
import type { ProviderConfig } from "../../../src/providers/types.js";
import type { CreateCopilotClientFn } from "../../../src/providers/copilot.js";

function makeConfig(overrides?: Partial<ProviderConfig>): ProviderConfig {
  return {
    model: { providerID: "github-copilot", modelID: "gpt-4o" },
    destinationPath: "/project/docs",
    ...overrides,
  };
}

function makeMockCopilotClientForUnit() {
  const mockSession = {
    sessionId: "unit-session-1",
    send: vi.fn().mockResolvedValue(""),
    abort: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    getMessages: vi.fn().mockResolvedValue([]),
    on: vi.fn().mockReturnValue(() => {}),
  };
  return {
    createSession: vi.fn().mockResolvedValue(mockSession),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    on: vi.fn().mockReturnValue(() => {}),
  };
}

function makeMockFactory(overrides?: {
  client?: unknown;
  stop?: ReturnType<typeof vi.fn>;
  shouldThrow?: Error;
}): CreateCopilotClientFn {
  if (overrides?.shouldThrow) {
    return vi.fn().mockRejectedValue(overrides.shouldThrow) as unknown as CreateCopilotClientFn;
  }

  const mockClient = overrides?.client ?? makeMockCopilotClientForUnit();

  const stopFn = overrides?.stop ?? vi.fn().mockResolvedValue(undefined);

  return vi.fn().mockResolvedValue({
    client: mockClient,
    stop: stopFn,
  }) as unknown as CreateCopilotClientFn;
}

describe("CopilotProvider", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    // Restore environment variables after each test
    process.env = { ...originalEnv };
  });

  describe("constructor and config", () => {
    it("exposes the config via the config property", () => {
      const cfg = makeConfig();
      const provider = new CopilotProvider(cfg, makeMockFactory());
      expect(provider.config).toEqual(cfg);
    });
  });

  describe("initialize", () => {
    it("initializes successfully when COPILOT_GITHUB_TOKEN is set", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      expect(factory).toHaveBeenCalledOnce();
      expect(factory).toHaveBeenCalledWith("ghp_test_token");
    });

    it("initializes successfully when GH_TOKEN is set", async () => {
      delete process.env.COPILOT_GITHUB_TOKEN;
      process.env.GH_TOKEN = "ghp_gh_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      expect(factory).toHaveBeenCalledWith("ghp_gh_token");
    });

    it("initializes successfully when GITHUB_TOKEN is set", async () => {
      delete process.env.COPILOT_GITHUB_TOKEN;
      delete process.env.GH_TOKEN;
      process.env.GITHUB_TOKEN = "ghp_github_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      expect(factory).toHaveBeenCalledWith("ghp_github_token");
    });

    it("prefers COPILOT_GITHUB_TOKEN over GH_TOKEN and GITHUB_TOKEN", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "copilot_token";
      process.env.GH_TOKEN = "gh_token";
      process.env.GITHUB_TOKEN = "github_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      expect(factory).toHaveBeenCalledWith("copilot_token");
    });

    it("calls factory with undefined when no GitHub token env var is set", async () => {
      delete process.env.COPILOT_GITHUB_TOKEN;
      delete process.env.GH_TOKEN;
      delete process.env.GITHUB_TOKEN;
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      expect(factory).toHaveBeenCalledWith(undefined);
    });

    it("throws descriptive error when client fails to start", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory({ shouldThrow: new Error("connection refused") });
      const provider = new CopilotProvider(makeConfig(), factory);
      await expect(provider.initialize()).rejects.toThrow("Failed to start Copilot client");
    });

    it("includes copilot CLI hint in error message on failure", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory({ shouldThrow: new Error("spawn copilot ENOENT") });
      const provider = new CopilotProvider(makeConfig(), factory);
      await expect(provider.initialize()).rejects.toThrow("Copilot CLI is installed");
    });

    it("is a no-op when called a second time (idempotent)", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.initialize();
      expect(factory).toHaveBeenCalledOnce();
    });
  });

  describe("session and event properties", () => {
    it("session.promptAsync does not throw before initialize (returns error)", async () => {
      const provider = new CopilotProvider(makeConfig(), makeMockFactory());
      const result = await provider.session.promptAsync({
        path: { id: "no-session" },
        body: { parts: [{ type: "text", text: "hi" }] },
      });
      expect(result).toHaveProperty("error");
    });

    it("session property is accessible after initialization", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      expect(provider.session).toHaveProperty("promptAsync");
      expect(provider.event).toHaveProperty("subscribe");
    });
  });

  describe("createSession", () => {
    it("throws if called before initialize", async () => {
      const provider = new CopilotProvider(makeConfig(), makeMockFactory());
      await expect(provider.createSession()).rejects.toThrow("CopilotProvider not initialized");
    });

    it("returns a session ID after initialization", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const mockSession = {
        sessionId: "copilot-session-1",
        send: vi.fn().mockResolvedValue(""),
        abort: vi.fn().mockResolvedValue(undefined),
        destroy: vi.fn().mockResolvedValue(undefined),
        getMessages: vi.fn().mockResolvedValue([]),
        on: vi.fn().mockReturnValue(() => {}),
      };
      const mockCopilotClient = {
        createSession: vi.fn().mockResolvedValue(mockSession),
        deleteSession: vi.fn().mockResolvedValue(undefined),
        on: vi.fn().mockReturnValue(() => {}),
      };
      const factory = vi.fn().mockResolvedValue({
        client: mockCopilotClient,
        stop: vi.fn().mockResolvedValue(undefined),
      });
      const provider = new CopilotProvider(makeConfig(), factory as unknown as CreateCopilotClientFn);
      await provider.initialize();
      const sessionId = await provider.createSession();
      expect(sessionId).toBe("copilot-session-1");
    });
  });

  describe("verbose logging", () => {
    it("calls verbose with client start message during initialize", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const verboseFn = vi.fn();
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig({ verbose: verboseFn }), factory);
      await provider.initialize();
      expect(verboseFn).toHaveBeenCalledWith(expect.stringContaining("[copilot] Starting client"));
      expect(verboseFn).toHaveBeenCalledWith(expect.stringContaining("[copilot] Client started"));
    });

    it("calls verbose with session created message during createSession", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const verboseFn = vi.fn();
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig({ verbose: verboseFn }), factory);
      await provider.initialize();
      await provider.createSession();
      expect(verboseFn).toHaveBeenCalledWith(expect.stringContaining("[copilot] Session created"));
    });

    it("calls verbose with client stopped message during cleanup", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const verboseFn = vi.fn();
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig({ verbose: verboseFn }), factory);
      await provider.initialize();
      await provider.cleanup();
      expect(verboseFn).toHaveBeenCalledWith(expect.stringContaining("[copilot] Client stopped"));
    });

    it("does not call verbose when no verbose function is provided", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      // Should not throw even without verbose configured
      await expect(provider.initialize()).resolves.toBeUndefined();
    });
  });

  describe("model format", () => {
    it("returns github-copilot/{modelID} derived from config (no probing)", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      expect(provider.model).toBe("github-copilot/gpt-4o");
    });
  });

  describe("shutdown", () => {
    it("calls stop() on shutdown", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const stopFn = vi.fn().mockResolvedValue(undefined);
      const factory = makeMockFactory({ stop: stopFn });
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.shutdown();
      expect(stopFn).toHaveBeenCalled();
    });

    it("is a no-op if never initialized", async () => {
      const provider = new CopilotProvider(makeConfig(), makeMockFactory());
      await expect(provider.shutdown()).resolves.toBeUndefined();
    });

    it("prevents createSession after shutdown", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.shutdown();
      await expect(provider.createSession()).rejects.toThrow("CopilotProvider not initialized");
    });
  });
});
