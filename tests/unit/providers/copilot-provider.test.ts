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

function makeMockFactory(overrides?: {
  client?: unknown;
  stop?: ReturnType<typeof vi.fn>;
  shouldThrow?: Error;
}): CreateCopilotClientFn {
  if (overrides?.shouldThrow) {
    return vi.fn().mockRejectedValue(overrides.shouldThrow) as unknown as CreateCopilotClientFn;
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

  describe("getClient", () => {
    it("throws if called before initialize", () => {
      const provider = new CopilotProvider(makeConfig(), makeMockFactory());
      expect(() => provider.getClient()).toThrow("CopilotProvider has not been initialized");
    });

    it("returns the SessionClient after initialization", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      const client = provider.getClient();
      expect(client).toHaveProperty("session");
      expect(client).toHaveProperty("event");
    });

    it("returns the same client on repeated calls", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      const a = provider.getClient();
      const b = provider.getClient();
      expect(a).toBe(b);
    });
  });

  describe("createTracker", () => {
    it("throws if called before initialize", () => {
      const provider = new CopilotProvider(makeConfig(), makeMockFactory());
      expect(() => provider.createTracker()).toThrow("CopilotProvider has not been initialized");
    });

    it("returns a SessionTracker with track and stop methods", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      const tracker = provider.createTracker();
      expect(typeof tracker.track).toBe("function");
      expect(typeof tracker.stop).toBe("function");
    });

    it("returns a new tracker on each call", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      const a = provider.createTracker();
      const b = provider.createTracker();
      expect(a).not.toBe(b);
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

    it("nulls the client after shutdown", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_token";
      const factory = makeMockFactory();
      const provider = new CopilotProvider(makeConfig(), factory);
      await provider.initialize();
      await provider.shutdown();
      expect(() => provider.getClient()).toThrow("CopilotProvider has not been initialized");
    });
  });
});
