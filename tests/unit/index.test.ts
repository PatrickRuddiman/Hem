import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  buildProgram,
  handleGenerate,
  handleAuth,
  defaultDeps,
  getExitCode,
} from "../../src/index.js";
import type { Dependencies } from "../../src/index.js";
import type { Command } from "commander";
import type {
  AuthState,
  ModelSelection,
  UserPreferences,
  FileInfo,
  FileGroup,
  DocumentationPlan,
  DocumentationPage,
  ProgressState,
} from "../../src/types.js";
import type { DedupIndex, DuplicateCluster } from "../../src/dedup.js";
import { INVALID_MODEL_WARNING, INVALID_API_KEY_ERROR } from "../../src/auth.js";
import { AuthExpiredError, InvalidApiKeyError, ZenCatalogError } from "../../src/auth.js";

// ── Agent module mocks ──────────────────────────────────────────────────
// These agents are instantiated directly in the pipeline (not injected via deps),
// so we mock the modules to intercept their behavior in tests.
// Use vi.hoisted() so the mock fns are available when vi.mock factory runs
// (vi.mock calls are hoisted above imports by vitest).
const { mockDedupRun, mockArchRun } = vi.hoisted(() => ({
  mockDedupRun: vi.fn().mockImplementation(async (pages: any) => pages),
  mockArchRun: vi.fn().mockResolvedValue("# Architecture\n"),
}));

vi.mock("../../src/agents/deduplication-agent.js", () => ({
  DeduplicationAgent: vi.fn().mockImplementation(function () {
    return { run: mockDedupRun };
  }),
}));

vi.mock("../../src/agents/architecture-agent.js", () => ({
  ArchitectureAgent: vi.fn().mockImplementation(function () {
    return { run: mockArchRun };
  }),
}));

vi.mock("../../src/agents/documentation-agent.js", () => ({
  DocumentationAgent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

// Reset agent mocks between tests so call counts, args, and overridden
// implementations don't leak across tests.
beforeEach(() => {
  mockDedupRun.mockReset().mockImplementation(async (pages: any) => pages);
  mockArchRun.mockReset().mockResolvedValue("# Architecture\n");
});

/*
 * Tests for src/index.ts — CLI entry point (T010, T017)
 *
 * Verifies that:
 *   - buildProgram() returns a configured Commander program
 *   - Program has the correct name, description, and version
 *   - All CLI options are registered with correct defaults
 *   - Auth subcommand is registered
 *   - --api-key without --model exits with error code 2 and correct message
 *   - --api-key with --model does not error
 *   - Default options are correctly parsed
 *   - Custom options are correctly parsed
 *   - Auth subcommand parses actions and targets
 *   - Invalid auth actions are rejected
 *   - Concurrency must be a positive integer
 *
 * T017 additions:
 *   - handleGenerate wires the full startup sequence (preferences, createOpencode,
 *     injectApiKey, detectAuthState, handleFirstRun)
 *   - handleAuth dispatches to handleAuthLogin/handleAuthList/handleAuthLogout
 *   - Server is always closed (via finally block)
 *   - Model resolution (--model flag overrides preferences)
 *   - First-run flow triggers when no credentials and no model override
 *   - First-run exit (null) sets process.exitCode = 0
 *   - parseAsync integration tests with mock deps
 */

// ── Mock helpers ────────────────────────────────────────────────────────

/** Create a mock OpenCode client with standard methods. */
function createMockClient() {
  return {
    config: {
      providers: vi.fn().mockResolvedValue({ providers: [] }),
    },
    auth: {
      set: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    provider: {
      auth: vi.fn().mockResolvedValue({}),
    },
  };
}

/** Create a mock server with a close() spy. */
function createMockServer() {
  return {
    url: "http://localhost:12345",
    close: vi.fn(),
  };
}

/** Create mock FileInfo entries for testing. */
function createMockFiles(): FileInfo[] {
  return [
    {
      path: "index.ts",
      absolutePath: "/project/src/index.ts",
      extension: ".ts",
      size: 100,
      isBinary: false,
    },
    {
      path: "utils.ts",
      absolutePath: "/project/src/utils.ts",
      extension: ".ts",
      size: 200,
      isBinary: false,
    },
    {
      path: "logo.png",
      absolutePath: "/project/src/logo.png",
      extension: ".png",
      size: 5000,
      isBinary: true,
    },
  ];
}

/** Create mock FileGroup entries for testing. */
function createMockGroups(): FileGroup[] {
  const files = createMockFiles().filter((f) => !f.isBinary);
  return [
    {
      id: "other",
      label: "Other",
      type: "vertical",
      files,
      directory: ".",
    },
  ];
}

/** Create a mock DocumentationPlan for testing. */
function createMockPlan(): DocumentationPlan {
  const groups = createMockGroups();
  return {
    title: "src Documentation",
    groups: groups.map((g) => ({
      id: g.id,
      title: g.label,
      group: g,
      outputPath: `features/${g.id}.md`,
      level: "module" as const,
      dependsOn: [],
    })),
    hierarchy: {
      id: "root",
      label: "src Documentation",
      children: [],
      outputPath: null,
    },
    totalFiles: 2,
  };
}

/** Create mock DocumentationPage results (all successful). */
function createMockPages(): DocumentationPage[] {
  return [
    {
      topicId: "other",
      title: "Other",
      content: "# Other\n\nDocumentation...",
      outputPath: "features/other.md",
      sections: [],
      relatedFiles: ["index.ts", "utils.ts"],
      crossReferences: [],
      status: "generated",
      error: undefined,
    },
  ];
}

/** Create mock DocumentationPage results with some failures. */
function createMockPagesWithFailure(): DocumentationPage[] {
  return [
    {
      topicId: "other",
      title: "Other",
      content: "",
      outputPath: "features/other.md",
      sections: [],
      relatedFiles: [],
      crossReferences: [],
      status: "failed",
      error: "Generation timed out",
    },
  ];
}

/** Create a mock orchestrator result. */
function createMockOrchestrator() {
  return {
    client: createMockClient(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
}

/** Create a mock renderDashboard return value. */
function createMockDashboard() {
  return {
    updateState: vi.fn(),
    waitUntilExit: vi.fn().mockResolvedValue(undefined),
  };
}

/** Create a mock DedupIndex for testing. */
function createMockDedupIndex(): DedupIndex {
  return {
    index: {} as any,
    tempDir: "/tmp/hemline-dedup-test",
    addItem: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockResolvedValue([]),
  };
}

/**
 * Create a complete mock `Dependencies` bag for testing.
 * All functions are vi.fn() stubs with reasonable defaults.
 */
function createMockDeps(overrides?: Partial<Dependencies>): Dependencies {
  const mockClient = createMockClient();
  const mockServer = createMockServer();

  const deps: Dependencies = {
    createOpencode: vi.fn().mockResolvedValue({
      client: mockClient,
      server: mockServer,
    }),
    findFreePort: vi.fn().mockResolvedValue(54321),
    loadPreferences: vi.fn().mockResolvedValue(null),
    detectAuthState: vi.fn().mockResolvedValue({
      hasCredentials: true,
      connectedProviders: [],
      activeModel: undefined,
      isFirstRun: false,
    } satisfies AuthState),
    injectApiKey: vi.fn().mockResolvedValue(undefined),
    handleFirstRun: vi.fn().mockResolvedValue({
      providerID: "opencode",
      modelID: "gpt-5-nano",
    } satisfies ModelSelection),
    handleAuthLogin: vi.fn().mockResolvedValue(undefined),
    handleAuthList: vi.fn().mockResolvedValue(undefined),
    handleAuthLogout: vi.fn().mockResolvedValue(undefined),
    validateStoredModel: vi.fn().mockResolvedValue(true),
    checkSourceExists: vi.fn().mockResolvedValue(undefined),
    discoverFiles: vi.fn().mockResolvedValue(createMockFiles()),
    groupFiles: vi.fn().mockReturnValue(createMockGroups()),
    createPlan: vi.fn().mockReturnValue(createMockPlan()),
    createOrchestrator: vi.fn().mockResolvedValue(createMockOrchestrator()),
    generateDocumentation: vi.fn().mockResolvedValue(createMockPages()),
    renderDashboard: vi.fn().mockReturnValue(createMockDashboard()),
    createDedupIndex: vi.fn().mockResolvedValue(createMockDedupIndex()),
    embedSections: vi.fn().mockResolvedValue(undefined),
    findDuplicates: vi.fn().mockResolvedValue([]),
    cleanupIndex: vi.fn().mockResolvedValue(undefined),
    generateTableOfContents: vi.fn().mockReturnValue("# TOC\n"),
    writeTableOfContents: vi.fn().mockResolvedValue(undefined),
    writeArchitectureOverview: vi.fn().mockResolvedValue(undefined),
    generateTopicIndex: vi.fn().mockReturnValue("# Topic Index\n"),
    writeTopicIndex: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };

  return deps;
}

/** Get the mock server from a mock deps object. */
function getMockServer(deps: Dependencies) {
  const createFn = deps.createOpencode as ReturnType<typeof vi.fn>;
  // Access the resolved value's server
  return createFn.mock.results[0]?.value?.then
    ? undefined // not yet called
    : undefined;
}

// ── buildProgram tests ─────────────────────────────────────────────────

describe("CLI entry point — buildProgram", () => {
  let prog: Command;

  beforeEach(() => {
    const deps = createMockDeps();
    prog = buildProgram(deps);
    // Prevent Commander from calling process.exit on errors
    prog.exitOverride();
  });

  // ── Program metadata ───────────────────────────────────────────────

  describe("program metadata", () => {
    it("should have the name 'hemline'", () => {
      expect(prog.name()).toBe("hemline");
    });

    it("should have a description", () => {
      const desc = prog.description();
      expect(desc).toBeTruthy();
      expect(desc).toContain("documentation");
    });

    it("should have a version from package.json", () => {
      expect(prog.version()).toBe("1.0.0");
    });
  });

  // ── Option registration ────────────────────────────────────────────

  describe("option registration", () => {
    it("should register --source with alias -s and default ./src", () => {
      const opt = prog.options.find((o) => o.long === "--source");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-s");
      expect(opt!.defaultValue).toBe("./src");
    });

    it("should register --destination with alias -d and default ./docs", () => {
      const opt = prog.options.find((o) => o.long === "--destination");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-d");
      expect(opt!.defaultValue).toBe("./docs");
    });

    it("should register --files with alias -f and default **/*", () => {
      const opt = prog.options.find((o) => o.long === "--files");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-f");
      expect(opt!.defaultValue).toBe("**/*");
    });

    it("should register --concurrency with alias -c and default 5", () => {
      const opt = prog.options.find((o) => o.long === "--concurrency");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-c");
      expect(opt!.defaultValue).toBe(5);
    });

    it("should register --model with alias -m and no default", () => {
      const opt = prog.options.find((o) => o.long === "--model");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-m");
      expect(opt!.defaultValue).toBeUndefined();
    });

    it("should register --api-key with alias -k and no default", () => {
      const opt = prog.options.find((o) => o.long === "--api-key");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-k");
      expect(opt!.defaultValue).toBeUndefined();
    });

    it("should register --version with alias -V", () => {
      const opt = prog.options.find((o) => o.long === "--version");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-V");
    });
  });

  // ── Auth subcommand registration ───────────────────────────────────

  describe("auth subcommand", () => {
    it("should register the auth subcommand", () => {
      const authCmd = prog.commands.find((c) => c.name() === "auth");
      expect(authCmd).toBeDefined();
    });

    it("should have a description for the auth subcommand", () => {
      const authCmd = prog.commands.find((c) => c.name() === "auth");
      expect(authCmd!.description()).toContain("authentication");
    });
  });
});

// ── handleGenerate tests ───────────────────────────────────────────────

describe("CLI entry point — handleGenerate", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  // ── --api-key validation ──────────────────────────────────────────

  describe("--api-key without --model validation", () => {
    it("should set exitCode to 2 when --api-key is provided without --model", async () => {
      const deps = createMockDeps();
      const result = await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          apiKey: "sk-test",
        },
        deps,
      );

      expect(result).toBeNull();
      expect(process.exitCode).toBe(2);
      // Should NOT call createOpencode (early exit)
      expect(deps.createOpencode).not.toHaveBeenCalled();
    });

    it("should write the correct error message to stderr", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          apiKey: "sk-test",
        },
        deps,
      );

      expect(stderrSpy).toHaveBeenCalledTimes(1);
      const msg = stderrSpy.mock.calls[0]![0] as string;
      expect(msg).toContain(
        "--api-key requires --model to specify which provider to use.",
      );
      expect(msg).toContain(
        "Example: npx hemline --model anthropic/claude-sonnet-4 --api-key sk-ant-xxx",
      );
    });

    it("should not error when --api-key is provided with --model", async () => {
      const deps = createMockDeps();
      const result = await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "anthropic/claude-sonnet-4",
          apiKey: "sk-ant-xxx",
        },
        deps,
      );

      expect(result).not.toBeNull();
      expect(process.exitCode).toBeUndefined();
    });
  });

  // ── CLIOptions construction ────────────────────────────────────────

  describe("CLIOptions construction", () => {
    it("should return CLIOptions with correct defaults", async () => {
      const deps = createMockDeps();
      const result = await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
        },
        deps,
      );

      expect(result).toEqual({
        source: "./src",
        destination: "./docs",
        files: "**/*",
        concurrency: 5,
        model: undefined,
        apiKey: undefined,
        verbose: false,
        command: "generate",
        authAction: undefined,
        authTarget: undefined,
      });
    });

    it("should pass through custom options", async () => {
      const deps = createMockDeps();
      const result = await handleGenerate(
        {
          source: "./lib",
          destination: "./output",
          files: "**/*.ts",
          concurrency: 10,
          model: "opencode/gpt-5-nano",
        },
        deps,
      );

      expect(result).not.toBeNull();
      expect(result!.source).toBe("./lib");
      expect(result!.destination).toBe("./output");
      expect(result!.files).toBe("**/*.ts");
      expect(result!.concurrency).toBe(10);
      expect(result!.model).toBe("opencode/gpt-5-nano");
    });

    it("should set command to 'generate'", async () => {
      const deps = createMockDeps();
      const result = await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
        },
        deps,
      );

      expect(result!.command).toBe("generate");
    });
  });

  // ── T017: Startup sequence wiring ──────────────────────────────────

  describe("startup sequence", () => {
    it("should call loadPreferences()", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.loadPreferences).toHaveBeenCalledTimes(1);
    });

    it("should call createOpencode() to start the server", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.createOpencode).toHaveBeenCalledTimes(1);
    });

    it("should call detectAuthState() with the client", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.detectAuthState).toHaveBeenCalledTimes(1);
      // First arg should be the client from createOpencode()
      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.detectAuthState).toHaveBeenCalledWith(client);
    });

    it("should close the server after successful execution", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(server.close).toHaveBeenCalledTimes(1);
    });

    it("should close the server even when an error occurs", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockRejectedValue(new Error("boom")),
      });

      await expect(
        handleGenerate(
          { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
          deps,
        ),
      ).rejects.toThrow("boom");

      const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(server.close).toHaveBeenCalledTimes(1);
    });

    it("should start the pipeline when auth succeeds", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
      expect(deps.groupFiles).toHaveBeenCalledTimes(1);
      expect(deps.createPlan).toHaveBeenCalledTimes(1);
      expect(deps.generateDocumentation).toHaveBeenCalledTimes(1);
      expect(deps.renderDashboard).toHaveBeenCalledTimes(1);
    });
  });

  // ── T017: --api-key injection ──────────────────────────────────────

  describe("API key injection", () => {
    it("should call injectApiKey() when --api-key and --model are provided", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "anthropic/claude-sonnet-4",
          apiKey: "sk-ant-xxx",
        },
        deps,
      );

      expect(deps.injectApiKey).toHaveBeenCalledTimes(1);
      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.injectApiKey).toHaveBeenCalledWith(
        client,
        "anthropic/claude-sonnet-4",
        "sk-ant-xxx",
      );
    });

    it("should NOT call injectApiKey() when no --api-key", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "opencode/gpt-5-nano",
        },
        deps,
      );

      expect(deps.injectApiKey).not.toHaveBeenCalled();
    });
  });

  // ── T017: Model resolution ─────────────────────────────────────────

  describe("model resolution", () => {
    it("should use --model flag over preferences when both exist", async () => {
      const deps = createMockDeps({
        loadPreferences: vi.fn().mockResolvedValue({
          model: { providerID: "opencode", modelID: "gpt-5-nano" },
          agreedToFreeModelTerms: false,
          lastUsedAt: undefined,
        } satisfies UserPreferences),
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: false,
          connectedProviders: [],
          activeModel: undefined,
          isFirstRun: true,
        } satisfies AuthState),
      });

      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "anthropic/claude-sonnet-4",
        },
        deps,
      );

      // With --model provided, handleFirstRun should NOT be called
      // because resolvedModel is set.
      expect(deps.handleFirstRun).not.toHaveBeenCalled();
    });

    it("should use preferences model when no --model flag", async () => {
      const deps = createMockDeps({
        loadPreferences: vi.fn().mockResolvedValue({
          model: { providerID: "opencode", modelID: "gpt-5-nano" },
          agreedToFreeModelTerms: false,
          lastUsedAt: undefined,
        } satisfies UserPreferences),
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: false,
          connectedProviders: [],
          activeModel: undefined,
          isFirstRun: true,
        } satisfies AuthState),
      });

      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
        },
        deps,
      );

      // With preferences model set, handleFirstRun should NOT be called
      // because resolvedModel is set from preferences.
      expect(deps.handleFirstRun).not.toHaveBeenCalled();
    });

    it("should parse 'provider/model' format for --model flag", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: false,
          connectedProviders: [],
          activeModel: undefined,
          isFirstRun: true,
        } satisfies AuthState),
      });

      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "anthropic/claude-sonnet-4",
        },
        deps,
      );

      // Should NOT trigger first-run because --model resolves to a ModelSelection
      expect(deps.handleFirstRun).not.toHaveBeenCalled();
      expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
    });

    it("should handle model without slash as provider-only", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: false,
          connectedProviders: [],
          activeModel: undefined,
          isFirstRun: true,
        } satisfies AuthState),
      });

      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "anthropic",
        },
        deps,
      );

      // Should NOT trigger first-run because model is set
      expect(deps.handleFirstRun).not.toHaveBeenCalled();
    });
  });

  // ── T017: First-run flow ───────────────────────────────────────────

  describe("first-run flow", () => {
    it("should call handleFirstRun when no credentials and no model override", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: false,
          connectedProviders: [],
          activeModel: undefined,
          isFirstRun: true,
        } satisfies AuthState),
      });

      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
        },
        deps,
      );

      expect(deps.handleFirstRun).toHaveBeenCalledTimes(1);
      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.handleFirstRun).toHaveBeenCalledWith(client);
    });

    it("should NOT call handleFirstRun when credentials exist", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: true,
          connectedProviders: [{ id: "anthropic", name: "Anthropic", authMethod: "api-key" }],
          activeModel: undefined,
          isFirstRun: false,
        } satisfies AuthState),
      });

      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
        },
        deps,
      );

      expect(deps.handleFirstRun).not.toHaveBeenCalled();
    });

    it("should NOT call handleFirstRun when --model flag is provided", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: false,
          connectedProviders: [],
          activeModel: undefined,
          isFirstRun: true,
        } satisfies AuthState),
      });

      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "opencode/gpt-5-nano",
        },
        deps,
      );

      expect(deps.handleFirstRun).not.toHaveBeenCalled();
    });

    it("should return null and set exitCode 0 when handleFirstRun returns null (user exits)", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: false,
          connectedProviders: [],
          activeModel: undefined,
          isFirstRun: true,
        } satisfies AuthState),
        handleFirstRun: vi.fn().mockResolvedValue(null),
      });

      const result = await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
        },
        deps,
      );

      expect(result).toBeNull();
      expect(process.exitCode).toBe(0);
    });

    it("should close the server when handleFirstRun returns null", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: false,
          connectedProviders: [],
          activeModel: undefined,
          isFirstRun: true,
        } satisfies AuthState),
        handleFirstRun: vi.fn().mockResolvedValue(null),
      });

      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
        },
        deps,
      );

      const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(server.close).toHaveBeenCalledTimes(1);
    });

    it("should proceed to pipeline when handleFirstRun returns a model", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: false,
          connectedProviders: [],
          activeModel: undefined,
          isFirstRun: true,
        } satisfies AuthState),
        handleFirstRun: vi.fn().mockResolvedValue({
          providerID: "opencode",
          modelID: "gpt-5-nano",
        }),
      });

      const result = await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
        },
        deps,
      );

      expect(result).not.toBeNull();
      expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
    });
  });

  // ── T017: Execution order ──────────────────────────────────────────

  describe("execution order", () => {
    it("should call loadPreferences before createOpencode", async () => {
      const callOrder: string[] = [];
      const deps = createMockDeps({
        loadPreferences: vi.fn().mockImplementation(async () => {
          callOrder.push("loadPreferences");
          return null;
        }),
        createOpencode: vi.fn().mockImplementation(async () => {
          callOrder.push("createOpencode");
          return { client: createMockClient(), server: createMockServer() };
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(callOrder.indexOf("loadPreferences")).toBeLessThan(
        callOrder.indexOf("createOpencode"),
      );
    });

    it("should call injectApiKey before detectAuthState", async () => {
      const callOrder: string[] = [];
      const deps = createMockDeps({
        injectApiKey: vi.fn().mockImplementation(async () => {
          callOrder.push("injectApiKey");
        }),
        detectAuthState: vi.fn().mockImplementation(async () => {
          callOrder.push("detectAuthState");
          return {
            hasCredentials: true,
            connectedProviders: [],
            activeModel: undefined,
            isFirstRun: false,
          };
        }),
      });

      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "anthropic/claude-sonnet-4",
          apiKey: "sk-ant-xxx",
        },
        deps,
      );

      expect(callOrder.indexOf("injectApiKey")).toBeLessThan(
        callOrder.indexOf("detectAuthState"),
      );
    });

    it("should call detectAuthState before handleFirstRun", async () => {
      const callOrder: string[] = [];
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockImplementation(async () => {
          callOrder.push("detectAuthState");
          return {
            hasCredentials: false,
            connectedProviders: [],
            activeModel: undefined,
            isFirstRun: true,
          };
        }),
        handleFirstRun: vi.fn().mockImplementation(async () => {
          callOrder.push("handleFirstRun");
          return { providerID: "opencode", modelID: "gpt-5-nano" };
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(callOrder.indexOf("detectAuthState")).toBeLessThan(
        callOrder.indexOf("handleFirstRun"),
      );
    });
  });
});

// ── handleAuth tests ───────────────────────────────────────────────────

describe("CLI entry point — handleAuth", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  // ── Invalid auth actions (no deps needed — exits before createOpencode) ─

  describe("invalid auth actions", () => {
    it("should reject unknown auth action with exitCode 2", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("foobar", undefined, deps);
      expect(result).toBeNull();
      expect(process.exitCode).toBe(2);
      // Should NOT call createOpencode (early exit)
      expect(deps.createOpencode).not.toHaveBeenCalled();
    });

    it("should write an error message for unknown auth action", async () => {
      const deps = createMockDeps();
      await handleAuth("invalid", undefined, deps);
      expect(stderrSpy).toHaveBeenCalledTimes(1);
      const msg = stderrSpy.mock.calls[0]![0] as string;
      expect(msg).toContain('Unknown auth action: "invalid"');
      expect(msg).toContain("login, list, logout");
    });
  });

  // ── Valid auth actions ─────────────────────────────────────────────

  describe("valid auth actions", () => {
    it("should accept 'login' and call handleAuthLogin", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("login", undefined, deps);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBe("login");
      expect(result!.command).toBe("auth");
      expect(deps.handleAuthLogin).toHaveBeenCalledTimes(1);
    });

    it("should accept 'list' and call handleAuthList", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("list", undefined, deps);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBe("list");
      expect(deps.handleAuthList).toHaveBeenCalledTimes(1);
    });

    it("should accept 'logout' and call handleAuthLogout", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("logout", undefined, deps);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBe("logout");
      expect(deps.handleAuthLogout).toHaveBeenCalledTimes(1);
    });

    it("should pass target to handleAuthLogout", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("logout", "anthropic", deps);
      expect(result).not.toBeNull();
      expect(result!.authTarget).toBe("anthropic");
      expect(deps.handleAuthLogout).toHaveBeenCalledWith(
        expect.anything(),
        "anthropic",
      );
    });

    it("should default to 'login' when no action is provided", async () => {
      const deps = createMockDeps();
      const result = await handleAuth(undefined, undefined, deps);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBeUndefined();
      // Should call handleAuthLogin as default
      expect(deps.handleAuthLogin).toHaveBeenCalledTimes(1);
    });
  });

  // ── T017: Server lifecycle ─────────────────────────────────────────

  describe("server lifecycle", () => {
    it("should start OpenCode server for auth operations", async () => {
      const deps = createMockDeps();
      await handleAuth("login", undefined, deps);
      expect(deps.createOpencode).toHaveBeenCalledTimes(1);
    });

    it("should close the server after successful auth operation", async () => {
      const deps = createMockDeps();
      await handleAuth("list", undefined, deps);

      const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(server.close).toHaveBeenCalledTimes(1);
    });

    it("should close the server even when auth handler throws", async () => {
      const deps = createMockDeps({
        handleAuthLogin: vi.fn().mockRejectedValue(new Error("auth error")),
      });

      await expect(handleAuth("login", undefined, deps)).rejects.toThrow("auth error");

      const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(server.close).toHaveBeenCalledTimes(1);
    });
  });

  // ── T017: Auth handler dispatch ────────────────────────────────────

  describe("auth handler dispatch", () => {
    it("should pass the SDK client to handleAuthLogin", async () => {
      const deps = createMockDeps();
      await handleAuth("login", undefined, deps);

      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.handleAuthLogin).toHaveBeenCalledWith(client);
    });

    it("should pass the SDK client to handleAuthList", async () => {
      const deps = createMockDeps();
      await handleAuth("list", undefined, deps);

      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.handleAuthList).toHaveBeenCalledWith(client);
    });

    it("should pass the SDK client and target to handleAuthLogout", async () => {
      const deps = createMockDeps();
      await handleAuth("logout", "openai", deps);

      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.handleAuthLogout).toHaveBeenCalledWith(client, "openai");
    });

    it("should pass undefined target to handleAuthLogout when not specified", async () => {
      const deps = createMockDeps();
      await handleAuth("logout", undefined, deps);

      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.handleAuthLogout).toHaveBeenCalledWith(client, undefined);
    });

    it("should NOT call login/list when action is 'logout'", async () => {
      const deps = createMockDeps();
      await handleAuth("logout", undefined, deps);

      expect(deps.handleAuthLogin).not.toHaveBeenCalled();
      expect(deps.handleAuthList).not.toHaveBeenCalled();
    });

    it("should NOT call login/logout when action is 'list'", async () => {
      const deps = createMockDeps();
      await handleAuth("list", undefined, deps);

      expect(deps.handleAuthLogin).not.toHaveBeenCalled();
      expect(deps.handleAuthLogout).not.toHaveBeenCalled();
    });
  });

  // ── CLIOptions construction ────────────────────────────────────────

  describe("CLIOptions construction", () => {
    it("should set command to 'auth'", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("login", undefined, deps);
      expect(result!.command).toBe("auth");
    });

    it("should use default values for non-auth options", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("list", undefined, deps);
      expect(result!.source).toBe("./src");
      expect(result!.destination).toBe("./docs");
      expect(result!.files).toBe("**/*");
      expect(result!.concurrency).toBe(5);
      expect(result!.model).toBeUndefined();
      expect(result!.apiKey).toBeUndefined();
    });
  });
});

// ── parseAsync integration tests ───────────────────────────────────────

describe("CLI entry point — parseAsync integration", () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    consoleSpy.mockRestore();
    stderrSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  it("should parse default generate command with no options", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync(["node", "hemline"]);

    // Should run the pipeline
    expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
    expect(deps.renderDashboard).toHaveBeenCalledTimes(1);
  });

  it("should parse generate command with custom options and start server", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync([
      "node",
      "hemline",
      "-s",
      "./lib",
      "-d",
      "./output",
      "-f",
      "**/*.ts",
      "-c",
      "3",
      "-m",
      "opencode/gpt-5-nano",
    ]);

    expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
    expect(deps.createOpencode).toHaveBeenCalledTimes(1);
  });

  it("should parse auth login command and call handleAuthLogin", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync(["node", "hemline", "auth", "login"]);

    expect(deps.handleAuthLogin).toHaveBeenCalledTimes(1);
  });

  it("should parse auth list command and call handleAuthList", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync(["node", "hemline", "auth", "list"]);

    expect(deps.handleAuthList).toHaveBeenCalledTimes(1);
  });

  it("should parse auth logout with target and call handleAuthLogout", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync([
      "node",
      "hemline",
      "auth",
      "logout",
      "anthropic",
    ]);

    expect(deps.handleAuthLogout).toHaveBeenCalledWith(
      expect.anything(),
      "anthropic",
    );
  });

  it("should set exitCode 2 when --api-key without --model via parseAsync", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync(["node", "hemline", "--api-key", "sk-test"]);

    expect(process.exitCode).toBe(2);
    expect(stderrSpy).toHaveBeenCalled();
    const msg = stderrSpy.mock.calls[0]![0] as string;
    expect(msg).toContain("--api-key requires --model");
    // Should NOT start the server
    expect(deps.createOpencode).not.toHaveBeenCalled();
  });

  it("should handle --api-key with --model without error via parseAsync", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync([
      "node",
      "hemline",
      "--model",
      "anthropic/claude-sonnet-4",
      "--api-key",
      "sk-ant-xxx",
    ]);

    expect(process.exitCode).toBeUndefined();
    expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
    expect(deps.injectApiKey).toHaveBeenCalledTimes(1);
  });

  it("should reject invalid concurrency value", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();

    await expect(
      prog.parseAsync(["node", "hemline", "-c", "abc"]),
    ).rejects.toThrow();
  });

  it("should reject zero concurrency value", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();

    await expect(
      prog.parseAsync(["node", "hemline", "-c", "0"]),
    ).rejects.toThrow();
  });

  it("should reject negative concurrency value", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();

    await expect(
      prog.parseAsync(["node", "hemline", "-c", "-1"]),
    ).rejects.toThrow();
  });
});

// ── getExitCode tests ──────────────────────────────────────────────────

describe("CLI entry point — getExitCode", () => {
  it("should return 0 when all pages succeeded", () => {
    const pages = createMockPages();
    expect(getExitCode(pages)).toBe(0);
  });

  it("should return 2 when no pages exist", () => {
    expect(getExitCode([])).toBe(2);
  });

  it("should return 2 when all pages failed", () => {
    const pages = createMockPagesWithFailure();
    expect(getExitCode(pages)).toBe(2);
  });

  it("should return 1 when some pages failed and some succeeded", () => {
    const pages: DocumentationPage[] = [
      ...createMockPages(),
      {
        topicId: "extra",
        title: "Extra",
        content: "",
        outputPath: "features/extra.md",
        sections: [],
        relatedFiles: [],
        crossReferences: [],
        status: "failed",
        error: "something broke",
      },
    ];
    expect(getExitCode(pages)).toBe(1);
  });
});

// ── Pipeline wiring tests (T025) ──────────────────────────────────────

describe("CLI entry point — pipeline wiring (T025)", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  // ── Pipeline call order ───────────────────────────────────────────

  describe("pipeline call order", () => {
    it("should call pipeline stages in order: discover → group → plan → generate → dedup → indexing", async () => {
      const callOrder: string[] = [];
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
        discoverFiles: vi.fn().mockImplementation(async () => {
          callOrder.push("discoverFiles");
          return createMockFiles();
        }),
        groupFiles: vi.fn().mockImplementation((files: FileInfo[]) => {
          callOrder.push("groupFiles");
          return createMockGroups();
        }),
        createPlan: vi.fn().mockImplementation((groups: FileGroup[], name: string) => {
          callOrder.push("createPlan");
          return createMockPlan();
        }),
        createOrchestrator: vi.fn().mockImplementation(async () => {
          callOrder.push("createOrchestrator");
          return createMockOrchestrator();
        }),
        generateDocumentation: vi.fn().mockImplementation(async () => {
          callOrder.push("generateDocumentation");
          return createMockPages();
        }),
        createDedupIndex: vi.fn().mockImplementation(async () => {
          callOrder.push("createDedupIndex");
          return createMockDedupIndex();
        }),
        embedSections: vi.fn().mockImplementation(async () => {
          callOrder.push("embedSections");
        }),
        findDuplicates: vi.fn().mockImplementation(async () => {
          callOrder.push("findDuplicates");
          return [];
        }),
        cleanupIndex: vi.fn().mockImplementation(async () => {
          callOrder.push("cleanupIndex");
        }),
        generateTableOfContents: vi.fn().mockImplementation(() => {
          callOrder.push("generateTableOfContents");
          return "# TOC\n";
        }),
        writeTableOfContents: vi.fn().mockImplementation(async () => {
          callOrder.push("writeTableOfContents");
        }),
        writeArchitectureOverview: vi.fn().mockImplementation(async () => {
          callOrder.push("writeArchitectureOverview");
        }),
        generateTopicIndex: vi.fn().mockImplementation(() => {
          callOrder.push("generateTopicIndex");
          return "# Topic Index\n";
        }),
        writeTopicIndex: vi.fn().mockImplementation(async () => {
          callOrder.push("writeTopicIndex");
        }),
      });

      // Track ArchitectureAgent.run via the module-level mock
      mockArchRun.mockImplementation(async () => {
        callOrder.push("architectureAgent.run");
        return "# Architecture\n";
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(callOrder).toEqual([
        "discoverFiles",
        "createOrchestrator",
        "groupFiles",
        "createPlan",
        "generateDocumentation",
        "createDedupIndex",
        "embedSections",
        "findDuplicates",
        "cleanupIndex",
        "generateTableOfContents",
        "writeTableOfContents",
        "architectureAgent.run",
        "writeArchitectureOverview",
        "generateTopicIndex",
        "writeTopicIndex",
      ]);
    });

    it("should call renderDashboard before discoverFiles", async () => {
      const callOrder: string[] = [];
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockImplementation(() => {
          callOrder.push("renderDashboard");
          return mockDashboard;
        }),
        discoverFiles: vi.fn().mockImplementation(async () => {
          callOrder.push("discoverFiles");
          return createMockFiles();
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(callOrder.indexOf("renderDashboard")).toBeLessThan(
        callOrder.indexOf("discoverFiles"),
      );
    });
  });

  // ── Dashboard state updates ───────────────────────────────────────

  describe("dashboard state updates", () => {
    it("should start dashboard with discovery phase and model label", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const renderFn = deps.renderDashboard as ReturnType<typeof vi.fn>;
      expect(renderFn).toHaveBeenCalledTimes(1);
      const initialState = renderFn.mock.calls[0]![0] as ProgressState;
      expect(initialState.phase).toBe("discovery");
      expect(initialState.totalFiles).toBe(0);
    });

    it("should call updateState with 'complete' phase after successful generation", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const lastCall = updateCalls[updateCalls.length - 1]![0] as Partial<ProgressState>;
      expect(lastCall.phase).toBe("complete");
      expect(lastCall.completedAt).toBeDefined();
    });

    it("should call waitUntilExit after pipeline completes", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockDashboard.waitUntilExit).toHaveBeenCalledTimes(1);
    });
  });

  // ── Exit codes ────────────────────────────────────────────────────

  describe("exit codes", () => {
    it("should not set exitCode when all pages succeed (exit code 0)", async () => {
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue(createMockPages()),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // exitCode should remain undefined (equivalent to 0)
      expect(process.exitCode).toBeUndefined();
    });

    it("should set exitCode to 2 when all pages fail", async () => {
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue(createMockPagesWithFailure()),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(process.exitCode).toBe(2);
    });

    it("should set exitCode to 1 when some pages fail", async () => {
      const mixedPages: DocumentationPage[] = [
        ...createMockPages(),
        {
          topicId: "extra",
          title: "Extra",
          content: "",
          outputPath: "features/extra.md",
          sections: [],
          relatedFiles: [],
          crossReferences: [],
          status: "failed",
          error: "oops",
        },
      ];
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue(mixedPages),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(process.exitCode).toBe(1);
    });
  });

  // ── Pipeline error handling ───────────────────────────────────────

  describe("pipeline error handling", () => {
    it("should set exitCode to 2 when discoverFiles throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        discoverFiles: vi.fn().mockRejectedValue(new Error("discovery failed")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(process.exitCode).toBe(2);
      // Dashboard should show error phase
      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const errorCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "error",
      );
      expect(errorCall).toBeDefined();
      expect(errorCall![0].warnings).toContain("discovery failed");
    });

    it("should set exitCode to 2 when generateDocumentation throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockRejectedValue(new Error("gen boom")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(process.exitCode).toBe(2);
    });

    it("should return null when pipeline throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        discoverFiles: vi.fn().mockRejectedValue(new Error("fail")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      const result = await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(result).toBeNull();
    });
  });

  // ── Orchestrator lifecycle ────────────────────────────────────────

  describe("orchestrator lifecycle", () => {
    it("should call createOrchestrator with resolved model", async () => {
      const deps = createMockDeps();
      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "anthropic/claude-sonnet-4",
        },
        deps,
      );

      expect(deps.createOrchestrator).toHaveBeenCalledTimes(1);
      const args = (deps.createOrchestrator as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toEqual({
        providerID: "anthropic",
        modelID: "claude-sonnet-4",
      });
    });

    it("should always call orchestrator.shutdown even when generation throws", async () => {
      const mockOrchestrator = createMockOrchestrator();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        generateDocumentation: vi.fn().mockRejectedValue(new Error("gen error")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockOrchestrator.shutdown).toHaveBeenCalledTimes(1);
    });

    it("should pass a DocumentationAgent instance to generateDocumentation", async () => {
      const { DocumentationAgent } = await import("../../src/agents/documentation-agent.js");
      const MockedAgent = DocumentationAgent as unknown as ReturnType<typeof vi.fn>;
      const callCountBefore = MockedAgent.mock.calls.length;
      const deps = createMockDeps();

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const genArgs = (deps.generateDocumentation as ReturnType<typeof vi.fn>).mock.calls[0]!;
      // DocumentationAgent should have been called once during this test
      expect(MockedAgent.mock.calls.length).toBe(callCountBefore + 1);
      // First arg to generateDocumentation should be the mocked DocumentationAgent instance
      expect(genArgs[0]).toEqual({});
    });
  });

  // ── Discovery arguments ───────────────────────────────────────────

  describe("discovery arguments", () => {
    it("should pass absolute source and destination paths to discoverFiles", async () => {
      const deps = createMockDeps();
      const { resolve } = await import("node:path");

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "*.ts", concurrency: 5 },
        deps,
      );

      const discoverArgs = (deps.discoverFiles as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(discoverArgs[0]).toBe(resolve("./src"));
      expect(discoverArgs[1]).toBe("*.ts");
      expect(discoverArgs[2]).toBe(resolve("./docs"));
    });
  });

  // ── Warnings ──────────────────────────────────────────────────────

  describe("failure warnings", () => {
    it("should include failure warnings in the complete state update", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue(createMockPagesWithFailure()),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(completeCall![0].warnings).toHaveLength(1);
      expect(completeCall![0].warnings[0]).toContain("Failed to generate");
      expect(completeCall![0].warnings[0]).toContain("Generation timed out");
    });
  });
});

// ── No files match edge case tests (T042) ──────────────────────────────

describe("CLI entry point — no files match edge case (T042)", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  it("should set exitCode to 2 when discoverFiles returns zero non-binary files (empty array)", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue([]),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*.xyz", concurrency: 5 },
      deps,
    );

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should set exitCode to 2 when all discovered files are binary", async () => {
    const mockDashboard = createMockDashboard();
    const binaryOnlyFiles: FileInfo[] = [
      {
        path: "logo.png",
        absolutePath: "/project/src/logo.png",
        extension: ".png",
        size: 5000,
        isBinary: true,
      },
      {
        path: "icon.ico",
        absolutePath: "/project/src/icon.ico",
        extension: ".ico",
        size: 1000,
        isBinary: true,
      },
    ];
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue(binaryOnlyFiles),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should write the correct error message to stderr including glob pattern and source path", async () => {
    const { resolve } = await import("node:path");
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue([]),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*.xyz", concurrency: 5 },
      deps,
    );

    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const msg = stderrSpy.mock.calls[0]![0] as string;
    expect(msg).toContain('No files found matching pattern "**/*.xyz"');
    expect(msg).toContain(resolve("./src"));
    expect(msg).toContain("Check your --source and --files options.");
  });

  it("should not proceed to grouping phase when no files match", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue([]),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*.xyz", concurrency: 5 },
      deps,
    );

    expect(deps.groupFiles).not.toHaveBeenCalled();
    expect(deps.createPlan).not.toHaveBeenCalled();
    expect(deps.createOrchestrator).not.toHaveBeenCalled();
    expect(deps.generateDocumentation).not.toHaveBeenCalled();
  });

  it("should call waitUntilExit before returning when no files match", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue([]),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(mockDashboard.waitUntilExit).toHaveBeenCalledTimes(1);
  });

  it("should still close the server when no files match", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue([]),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(server.close).toHaveBeenCalledTimes(1);
  });

  it("should proceed normally when text files exist among binary files", async () => {
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue(createMockFiles()), // includes text + binary
    });

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).not.toBeNull();
    expect(deps.groupFiles).toHaveBeenCalledTimes(1);
  });
});

// ── Source directory doesn't exist edge case tests (T043) ──────────────

describe("CLI entry point — source directory doesn't exist edge case (T043)", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  it("should set exitCode to 2 when source directory does not exist", async () => {
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
      ),
    });

    const result = await handleGenerate(
      { source: "/nonexistent/path", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should write the correct error message to stderr including resolved source path", async () => {
    const { resolve } = await import("node:path");
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
      ),
    });

    await handleGenerate(
      { source: "/nonexistent/project/src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const msg = stderrSpy.mock.calls[0]![0] as string;
    expect(msg).toContain("Source directory");
    expect(msg).toContain(resolve("/nonexistent/project/src"));
    expect(msg).toContain("does not exist.");
  });

  it("should not call discoverFiles when source directory does not exist", async () => {
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
      ),
    });

    await handleGenerate(
      { source: "/nonexistent/path", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(deps.discoverFiles).not.toHaveBeenCalled();
    expect(deps.groupFiles).not.toHaveBeenCalled();
    expect(deps.createPlan).not.toHaveBeenCalled();
    expect(deps.createOrchestrator).not.toHaveBeenCalled();
    expect(deps.generateDocumentation).not.toHaveBeenCalled();
  });

  it("should not start the Ink dashboard when source directory does not exist", async () => {
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
      ),
    });

    await handleGenerate(
      { source: "/nonexistent/path", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(deps.renderDashboard).not.toHaveBeenCalled();
  });

  it("should still close the server when source directory does not exist", async () => {
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
      ),
    });

    await handleGenerate(
      { source: "/nonexistent/path", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(server.close).toHaveBeenCalledTimes(1);
  });

  it("should proceed normally when source directory exists", async () => {
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockResolvedValue(undefined),
    });

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).not.toBeNull();
    expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
  });

  it("should check source directory existence with the resolved absolute path", async () => {
    const { resolve } = await import("node:path");
    const mockCheckSource = vi.fn().mockResolvedValue(undefined);
    const deps = createMockDeps({
      checkSourceExists: mockCheckSource,
    });

    await handleGenerate(
      { source: "./my-source", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(mockCheckSource).toHaveBeenCalledTimes(1);
    expect(mockCheckSource).toHaveBeenCalledWith(resolve("./my-source"));
  });
});

// ── OpenCode server startup failure edge case tests (T044) ──────────────

describe("CLI entry point — OpenCode server startup failure edge case (T044)", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  it("should set exitCode to 2 when OpenCode server fails to start", async () => {
    const deps = createMockDeps({
      createOrchestrator: vi.fn().mockRejectedValue(
        new Error(
          "Failed to start OpenCode server: EADDRINUSE\n" +
          "  This may be a Node.js version issue (requires 20+) or a network problem.\n" +
          "  Run with DEBUG=1 for detailed logs.",
        ),
      ),
    });

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should write the error message to stderr including 'Failed to start OpenCode server'", async () => {
    const deps = createMockDeps({
      createOrchestrator: vi.fn().mockRejectedValue(
        new Error(
          "Failed to start OpenCode server: spawn ENOENT\n" +
          "  This may be a Node.js version issue (requires 20+) or a network problem.\n" +
          "  Run with DEBUG=1 for detailed logs.",
        ),
      ),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const msg = stderrSpy.mock.calls[0]![0] as string;
    expect(msg).toContain("Failed to start OpenCode server: spawn ENOENT");
    expect(msg).toContain("This may be a Node.js version issue (requires 20+) or a network problem.");
    expect(msg).toContain("Run with DEBUG=1 for detailed logs.");
  });

  it("should not call generateDocumentation when server fails to start", async () => {
    const deps = createMockDeps({
      createOrchestrator: vi.fn().mockRejectedValue(
        new Error("Failed to start OpenCode server: timeout"),
      ),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(deps.generateDocumentation).not.toHaveBeenCalled();
  });

  it("should call waitUntilExit to clean up the Ink dashboard", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      createOrchestrator: vi.fn().mockRejectedValue(
        new Error("Failed to start OpenCode server: connection refused"),
      ),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(mockDashboard.waitUntilExit).toHaveBeenCalledTimes(1);
  });

  it("should still close the auth server when orchestrator fails to start", async () => {
    const deps = createMockDeps({
      createOrchestrator: vi.fn().mockRejectedValue(
        new Error("Failed to start OpenCode server: ECONNREFUSED"),
      ),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(server.close).toHaveBeenCalledTimes(1);
  });

  it("should not call dedup or indexing when server fails to start", async () => {
    const deps = createMockDeps({
      createOrchestrator: vi.fn().mockRejectedValue(
        new Error("Failed to start OpenCode server: error"),
      ),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(deps.createDedupIndex).not.toHaveBeenCalled();
    expect(deps.generateTableOfContents).not.toHaveBeenCalled();
    expect(mockArchRun).not.toHaveBeenCalled();
    expect(deps.generateTopicIndex).not.toHaveBeenCalled();
  });

  it("should proceed normally when server starts successfully", async () => {
    const deps = createMockDeps();

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).not.toBeNull();
    expect(deps.createOrchestrator).toHaveBeenCalledTimes(1);
    expect(deps.generateDocumentation).toHaveBeenCalledTimes(1);
  });
});

// ── Dedup pipeline wiring tests (T037) ─────────────────────────────────

describe("CLI entry point — dedup pipeline wiring (T037)", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  // ── Phase update ──────────────────────────────────────────────────

  describe("dedup phase update", () => {
    it("should update progress to dedup phase after generation", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const dedupCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "dedup",
      );
      expect(dedupCall).toBeDefined();
    });

    it("should call dedup phase before complete phase", async () => {
      const phaseOrder: string[] = [];
      const mockDashboard = {
        updateState: vi.fn().mockImplementation((partial: Partial<ProgressState>) => {
          if (partial.phase) {
            phaseOrder.push(partial.phase);
          }
        }),
        waitUntilExit: vi.fn().mockResolvedValue(undefined),
      };
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const dedupIdx = phaseOrder.indexOf("dedup");
      const completeIdx = phaseOrder.indexOf("complete");
      expect(dedupIdx).toBeGreaterThanOrEqual(0);
      expect(completeIdx).toBeGreaterThan(dedupIdx);
    });
  });

  // ── Vectra index lifecycle ────────────────────────────────────────

  describe("Vectra index lifecycle", () => {
    it("should create a dedup index after generation", async () => {
      const deps = createMockDeps();

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.createDedupIndex).toHaveBeenCalledTimes(1);
    });

    it("should call embedSections with the dedup index and generated pages", async () => {
      const mockIndex = createMockDedupIndex();
      const mockPages = createMockPages();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockResolvedValue(mockIndex),
        generateDocumentation: vi.fn().mockResolvedValue(mockPages),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.embedSections).toHaveBeenCalledTimes(1);
      const embedArgs = (deps.embedSections as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(embedArgs[0]).toBe(mockIndex);
      expect(embedArgs[1]).toBe(mockPages);
    });

    it("should call findDuplicates with the dedup index and pages", async () => {
      const mockIndex = createMockDedupIndex();
      const mockPages = createMockPages();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockResolvedValue(mockIndex),
        generateDocumentation: vi.fn().mockResolvedValue(mockPages),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.findDuplicates).toHaveBeenCalledTimes(1);
      const findArgs = (deps.findDuplicates as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(findArgs[0]).toBe(mockIndex);
      expect(findArgs[1]).toBe(mockPages);
    });

    it("should always call cleanupIndex with the temp directory", async () => {
      const mockIndex = createMockDedupIndex();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockResolvedValue(mockIndex),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.cleanupIndex).toHaveBeenCalledTimes(1);
      expect(deps.cleanupIndex).toHaveBeenCalledWith(mockIndex.tempDir);
    });

    it("should call cleanupIndex even when embedSections fails", async () => {
      const mockIndex = createMockDedupIndex();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockResolvedValue(mockIndex),
        embedSections: vi.fn().mockRejectedValue(new Error("embed fail")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.cleanupIndex).toHaveBeenCalledTimes(1);
      expect(deps.cleanupIndex).toHaveBeenCalledWith(mockIndex.tempDir);
    });

    it("should call cleanupIndex even when findDuplicates fails", async () => {
      const mockIndex = createMockDedupIndex();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockResolvedValue(mockIndex),
        findDuplicates: vi.fn().mockRejectedValue(new Error("find fail")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.cleanupIndex).toHaveBeenCalledTimes(1);
      expect(deps.cleanupIndex).toHaveBeenCalledWith(mockIndex.tempDir);
    });
  });

  // ── Consolidation ─────────────────────────────────────────────────

  describe("consolidation", () => {
    it("should call DeduplicationAgent.run when duplicates are found", async () => {
      const mockOrchestrator = createMockOrchestrator();
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "UserService",
          sections: [
            { pageId: "page-a", sectionId: "user-service", content: "User service..." },
            { pageId: "page-b", sectionId: "user-service", content: "User service..." },
          ],
        },
      ];
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockDedupRun).toHaveBeenCalledTimes(1);
      const dedupArgs = mockDedupRun.mock.calls[0]!;
      expect(dedupArgs[1]).toBe(mockDuplicates);
    });

    it("should not call DeduplicationAgent.run when no duplicates found", async () => {
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue([]),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockDedupRun).not.toHaveBeenCalled();
    });

    it("should pass the absolute destination path to DeduplicationAgent.run", async () => {
      const { resolve } = await import("node:path");
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "AuthState",
          sections: [
            { pageId: "page-a", sectionId: "auth-state", content: "Auth state..." },
            { pageId: "page-b", sectionId: "auth-state", content: "Auth state..." },
          ],
        },
      ];
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const dedupArgs = mockDedupRun.mock.calls[0]!;
      expect(dedupArgs[2]).toBe(resolve("./docs"));
    });

    it("should use updated pages from DeduplicationAgent.run for exit code calculation", async () => {
      const updatedPages: DocumentationPage[] = [
        {
          topicId: "other",
          title: "Other",
          content: "# Other\n\nDeduped...",
          outputPath: "features/other.md",
          sections: [],
          relatedFiles: ["index.ts"],
          crossReferences: [],
          status: "deduped",
          error: undefined,
        },
      ];
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "TestConcept",
          sections: [
            { pageId: "page-a", sectionId: "test", content: "test..." },
            { pageId: "page-b", sectionId: "test", content: "test..." },
          ],
        },
      ];
      mockDedupRun.mockResolvedValueOnce(updatedPages);
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // Deduped pages should not be counted as failures
      expect(process.exitCode).toBeUndefined();
    });
  });

  // ── Dedup result in progress state ────────────────────────────────

  describe("dedup result in progress state", () => {
    it("should update progress with dedupResult when no duplicates found", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue([]),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const dedupResultCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].dedupResult !== undefined,
      );
      expect(dedupResultCall).toBeDefined();
      expect(dedupResultCall![0].dedupResult).toEqual({ duplicatesFound: 0 });
    });

    it("should update progress with dedupResult when duplicates found", async () => {
      const mockDashboard = createMockDashboard();
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "ConceptA",
          sections: [
            { pageId: "p-a", sectionId: "concept-a", content: "A..." },
            { pageId: "p-b", sectionId: "concept-a", content: "A..." },
          ],
        },
        {
          concept: "ConceptB",
          sections: [
            { pageId: "p-a", sectionId: "concept-b", content: "B..." },
            { pageId: "p-c", sectionId: "concept-b", content: "B..." },
          ],
        },
      ];
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const dedupResultCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].dedupResult !== undefined,
      );
      expect(dedupResultCall).toBeDefined();
      expect(dedupResultCall![0].dedupResult).toEqual({ duplicatesFound: 2 });
    });
  });

  // ── Error handling ────────────────────────────────────────────────

  describe("dedup error handling", () => {
    it("should not fail the pipeline when createDedupIndex throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createDedupIndex: vi.fn().mockRejectedValue(new Error("index creation failed")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // Pipeline should still complete successfully
      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      // Exit code should not be 2 (pipeline error)
      expect(process.exitCode).toBeUndefined();
    });

    it("should include dedup failure warning in progress state", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        embedSections: vi.fn().mockRejectedValue(new Error("embed broke")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const warningCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].warnings &&
          call[0].warnings.some((w: string) => w.includes("Dedup phase failed")),
      );
      expect(warningCall).toBeDefined();
      expect(warningCall![0].warnings[0]).toContain("embed broke");
    });

    it("should set dedupResult to 0 when dedup fails", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockRejectedValue(new Error("find broke")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const dedupResultCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].dedupResult !== undefined,
      );
      expect(dedupResultCall).toBeDefined();
      expect(dedupResultCall![0].dedupResult).toEqual({ duplicatesFound: 0 });
    });

    it("should not fail the pipeline when DeduplicationAgent.run throws", async () => {
      const mockDashboard = createMockDashboard();
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "BrokenConcept",
          sections: [
            { pageId: "p-a", sectionId: "broken", content: "broken..." },
            { pageId: "p-b", sectionId: "broken", content: "broken..." },
          ],
        },
      ];
      mockDedupRun.mockRejectedValueOnce(new Error("consolidation failed"));
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // Pipeline should still complete
      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });

    it("should still complete the pipeline when dedup throws, preserving original pages", async () => {
      const mockDashboard = createMockDashboard();
      const originalPages = createMockPages();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue(originalPages),
        createDedupIndex: vi.fn().mockRejectedValue(new Error("dedup boom")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      const result = await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // Should return CLIOptions (not null), indicating successful pipeline completion
      expect(result).not.toBeNull();
    });
  });

  // ── Dedup call order relative to orchestrator ─────────────────────

  describe("dedup and orchestrator lifecycle", () => {
    it("should call dedup before orchestrator shutdown", async () => {
      const callOrder: string[] = [];
      const mockOrchestrator = {
        client: createMockClient(),
        shutdown: vi.fn().mockImplementation(async () => {
          callOrder.push("shutdown");
        }),
      };
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        createDedupIndex: vi.fn().mockImplementation(async () => {
          callOrder.push("createDedupIndex");
          return createMockDedupIndex();
        }),
        embedSections: vi.fn().mockImplementation(async () => {
          callOrder.push("embedSections");
        }),
        findDuplicates: vi.fn().mockImplementation(async () => {
          callOrder.push("findDuplicates");
          return [];
        }),
        cleanupIndex: vi.fn().mockImplementation(async () => {
          callOrder.push("cleanupIndex");
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // All dedup operations should happen before orchestrator shutdown
      const shutdownIdx = callOrder.indexOf("shutdown");
      const dedupIdx = callOrder.indexOf("createDedupIndex");
      expect(dedupIdx).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("embedSections")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("findDuplicates")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("cleanupIndex")).toBeLessThan(shutdownIdx);
    });

    it("should still shutdown orchestrator when dedup fails", async () => {
      const mockOrchestrator = createMockOrchestrator();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        createDedupIndex: vi.fn().mockRejectedValue(new Error("dedup fail")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockOrchestrator.shutdown).toHaveBeenCalledTimes(1);
    });
  });
});

// ── Indexing pipeline wiring tests (T041) ──────────────────────────────

describe("CLI entry point — indexing pipeline wiring (T041)", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  // ── Phase update ──────────────────────────────────────────────────

  describe("indexing phase update", () => {
    it("should update progress to indexing phase after dedup", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const indexingCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "indexing",
      );
      expect(indexingCall).toBeDefined();
    });

    it("should call indexing phase after dedup and before complete", async () => {
      const phaseOrder: string[] = [];
      const mockDashboard = {
        updateState: vi.fn().mockImplementation((partial: Partial<ProgressState>) => {
          if (partial.phase) {
            phaseOrder.push(partial.phase);
          }
        }),
        waitUntilExit: vi.fn().mockResolvedValue(undefined),
      };
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const dedupIdx = phaseOrder.indexOf("dedup");
      const indexingIdx = phaseOrder.indexOf("indexing");
      const completeIdx = phaseOrder.indexOf("complete");
      expect(indexingIdx).toBeGreaterThan(dedupIdx);
      expect(completeIdx).toBeGreaterThan(indexingIdx);
    });
  });

  // ── Table of contents ─────────────────────────────────────────────

  describe("table of contents generation", () => {
    it("should call generateTableOfContents with plan and pages", async () => {
      const mockPages = createMockPages();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue(mockPages),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.generateTableOfContents).toHaveBeenCalledTimes(1);
      const args = (deps.generateTableOfContents as ReturnType<typeof vi.fn>).mock.calls[0]!;
      // First arg should be the plan
      expect(args[0]).toHaveProperty("title");
      expect(args[0]).toHaveProperty("hierarchy");
      // Second arg should be the pages
      expect(args[1]).toBe(mockPages);
    });

    it("should call writeTableOfContents with the absolute destination and generated content", async () => {
      const { resolve } = await import("node:path");
      const deps = createMockDeps({
        generateTableOfContents: vi.fn().mockReturnValue("# My TOC Content\n"),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.writeTableOfContents).toHaveBeenCalledTimes(1);
      const args = (deps.writeTableOfContents as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toBe(resolve("./docs"));
      expect(args[1]).toBe("# My TOC Content\n");
    });
  });

  // ── Architecture overview ─────────────────────────────────────────

  describe("architecture overview generation", () => {
    it("should call ArchitectureAgent.run with plan and pages", async () => {
      const mockOrchestrator = createMockOrchestrator();
      const mockPages = createMockPages();
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        generateDocumentation: vi.fn().mockResolvedValue(mockPages),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockArchRun).toHaveBeenCalledTimes(1);
      const args = mockArchRun.mock.calls[0]!;
      // First arg should be the plan
      expect(args[0]).toHaveProperty("title");
      // Second arg should be the pages
      expect(args[1]).toBe(mockPages);
    });

    it("should call writeArchitectureOverview with the absolute destination and generated content", async () => {
      const { resolve } = await import("node:path");
      mockArchRun.mockResolvedValueOnce("# Arch Content\n");
      const deps = createMockDeps();

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.writeArchitectureOverview).toHaveBeenCalledTimes(1);
      const args = (deps.writeArchitectureOverview as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toBe(resolve("./docs"));
      expect(args[1]).toBe("# Arch Content\n");
    });
  });

  // ── Topic index ───────────────────────────────────────────────────

  describe("topic index generation", () => {
    it("should call generateTopicIndex with pages", async () => {
      const mockPages = createMockPages();
      const deps = createMockDeps({
        generateDocumentation: vi.fn().mockResolvedValue(mockPages),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.generateTopicIndex).toHaveBeenCalledTimes(1);
      const args = (deps.generateTopicIndex as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toBe(mockPages);
    });

    it("should call writeTopicIndex with the absolute destination and generated content", async () => {
      const { resolve } = await import("node:path");
      const deps = createMockDeps({
        generateTopicIndex: vi.fn().mockReturnValue("# Topic Index Content\n"),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.writeTopicIndex).toHaveBeenCalledTimes(1);
      const args = (deps.writeTopicIndex as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(args[0]).toBe(resolve("./docs"));
      expect(args[1]).toBe("# Topic Index Content\n");
    });
  });

  // ── Index files in progress state ─────────────────────────────────

  describe("indexFiles in progress state", () => {
    it("should update progress with indexFiles after successful indexing", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const indexFilesCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].indexFiles !== undefined && call[0].indexFiles.length > 0,
      );
      expect(indexFilesCall).toBeDefined();
      expect(indexFilesCall![0].indexFiles).toEqual([
        "index.md",
        "architecture.md",
        "topic-index.md",
      ]);
    });
  });

  // ── Error handling ────────────────────────────────────────────────

  describe("indexing error handling", () => {
    it("should not fail the pipeline when generateTableOfContents throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        generateTableOfContents: vi.fn().mockImplementation(() => {
          throw new Error("TOC generation failed");
        }),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // Pipeline should still complete successfully
      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });

    it("should not fail the pipeline when ArchitectureAgent.run throws", async () => {
      const mockDashboard = createMockDashboard();
      mockArchRun.mockRejectedValueOnce(new Error("Architecture generation failed"));
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });

    it("should not fail the pipeline when generateTopicIndex throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        generateTopicIndex: vi.fn().mockImplementation(() => {
          throw new Error("Topic index failed");
        }),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });

    it("should not fail the pipeline when writeTableOfContents throws", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        writeTableOfContents: vi.fn().mockRejectedValue(new Error("write failed")),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const completeCall = updateCalls.find(
        (call: Partial<ProgressState>[]) => call[0].phase === "complete",
      );
      expect(completeCall).toBeDefined();
      expect(process.exitCode).toBeUndefined();
    });

    it("should include indexing failure warning in progress state", async () => {
      const mockDashboard = createMockDashboard();
      mockArchRun.mockRejectedValueOnce(new Error("LLM session crashed"));
      const deps = createMockDeps({
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const updateCalls = (mockDashboard.updateState as ReturnType<typeof vi.fn>).mock.calls;
      const warningCall = updateCalls.find(
        (call: Partial<ProgressState>[]) =>
          call[0].warnings &&
          call[0].warnings.some((w: string) => w.includes("Indexing phase failed")),
      );
      expect(warningCall).toBeDefined();
      expect(warningCall![0].warnings[0]).toContain("LLM session crashed");
    });

    it("should still return CLIOptions when indexing fails", async () => {
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        generateTableOfContents: vi.fn().mockImplementation(() => {
          throw new Error("TOC boom");
        }),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      const result = await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(result).not.toBeNull();
    });
  });

  // ── Indexing and orchestrator lifecycle ────────────────────────────

  describe("indexing and orchestrator lifecycle", () => {
    it("should call indexing before orchestrator shutdown", async () => {
      const callOrder: string[] = [];
      const mockOrchestrator = {
        client: createMockClient(),
        shutdown: vi.fn().mockImplementation(async () => {
          callOrder.push("shutdown");
        }),
      };
      // Track ArchitectureAgent.run via the module-level mock
      mockArchRun.mockImplementation(async () => {
        callOrder.push("architectureAgent.run");
        return "# Architecture\n";
      });

      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        generateTableOfContents: vi.fn().mockImplementation(() => {
          callOrder.push("generateTableOfContents");
          return "# TOC\n";
        }),
        writeTableOfContents: vi.fn().mockImplementation(async () => {
          callOrder.push("writeTableOfContents");
        }),
        writeArchitectureOverview: vi.fn().mockImplementation(async () => {
          callOrder.push("writeArchitectureOverview");
        }),
        generateTopicIndex: vi.fn().mockImplementation(() => {
          callOrder.push("generateTopicIndex");
          return "# Topic Index\n";
        }),
        writeTopicIndex: vi.fn().mockImplementation(async () => {
          callOrder.push("writeTopicIndex");
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      const shutdownIdx = callOrder.indexOf("shutdown");
      expect(callOrder.indexOf("generateTableOfContents")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("writeTableOfContents")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("architectureAgent.run")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("writeArchitectureOverview")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("generateTopicIndex")).toBeLessThan(shutdownIdx);
      expect(callOrder.indexOf("writeTopicIndex")).toBeLessThan(shutdownIdx);
    });

    it("should still shutdown orchestrator when indexing fails", async () => {
      const mockOrchestrator = createMockOrchestrator();
      const mockDashboard = createMockDashboard();
      const deps = createMockDeps({
        createOrchestrator: vi.fn().mockResolvedValue(mockOrchestrator),
        generateTableOfContents: vi.fn().mockImplementation(() => {
          throw new Error("indexing fail");
        }),
        renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(mockOrchestrator.shutdown).toHaveBeenCalledTimes(1);
    });
  });

  // ── Dedup pages used for indexing ─────────────────────────────────

  describe("uses deduped pages for indexing", () => {
    it("should pass deduped pages (not original) to indexing functions", async () => {
      const dedupedPages: DocumentationPage[] = [
        {
          topicId: "other",
          title: "Other (deduped)",
          content: "# Other\n\nDeduped content...",
          outputPath: "features/other.md",
          sections: [],
          relatedFiles: ["index.ts"],
          crossReferences: [],
          status: "deduped",
          error: undefined,
        },
      ];
      const mockDuplicates: DuplicateCluster[] = [
        {
          concept: "TestConcept",
          sections: [
            { pageId: "p-a", sectionId: "test", content: "test..." },
            { pageId: "p-b", sectionId: "test", content: "test..." },
          ],
        },
      ];
      mockDedupRun.mockResolvedValueOnce(dedupedPages);
      const deps = createMockDeps({
        findDuplicates: vi.fn().mockResolvedValue(mockDuplicates),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      // generateTableOfContents should receive deduped pages, not original
      const tocArgs = (deps.generateTableOfContents as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(tocArgs[1]).toBe(dedupedPages);

      // generateTopicIndex should receive deduped pages
      const topicArgs = (deps.generateTopicIndex as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(topicArgs[0]).toBe(dedupedPages);

      // ArchitectureAgent.run should receive deduped pages
      const archArgs = mockArchRun.mock.calls[0]!;
      expect(archArgs[1]).toBe(dedupedPages);
    });
  });
});

// ── T045: stored model no longer available ─────────────────────────────

describe("CLI entry point — handleGenerate — T045 invalid stored model", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  /** Standard CLI options without --model flag. */
  const baseOpts = {
    source: "./src",
    destination: "./docs",
    files: "**/*",
    concurrency: 5,
  };

  /** Preferences with a stored model. */
  const prefsWithModel: UserPreferences = {
    model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    agreedToFreeModelTerms: false,
    lastUsedAt: undefined,
  };

  it("should warn and trigger first-run prompt when stored model is invalid", async () => {
    const deps = createMockDeps({
      loadPreferences: vi.fn().mockResolvedValue(prefsWithModel),
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: true,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: false,
      } satisfies AuthState),
      validateStoredModel: vi.fn().mockResolvedValue(false),
      handleFirstRun: vi.fn().mockResolvedValue({
        providerID: "opencode",
        modelID: "gpt-5-nano",
      } satisfies ModelSelection),
    });

    await handleGenerate(baseOpts, deps);

    // Should print the warning to stderr
    expect(stderrSpy).toHaveBeenCalled();
    const warningMsg = stderrSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && (call[0] as string).includes("no longer available"),
    );
    expect(warningMsg).toBeDefined();
    expect(warningMsg![0]).toContain("anthropic/claude-sonnet-4");

    // Should trigger first-run prompt to re-select
    expect(deps.handleFirstRun).toHaveBeenCalledTimes(1);
  });

  it("should proceed with pipeline after user re-selects model", async () => {
    const deps = createMockDeps({
      loadPreferences: vi.fn().mockResolvedValue(prefsWithModel),
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: true,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: false,
      } satisfies AuthState),
      validateStoredModel: vi.fn().mockResolvedValue(false),
      handleFirstRun: vi.fn().mockResolvedValue({
        providerID: "opencode",
        modelID: "gpt-5-nano",
      } satisfies ModelSelection),
    });

    const result = await handleGenerate(baseOpts, deps);

    // Pipeline should complete (not return null)
    expect(result).not.toBeNull();
    // Discovery should have been called (pipeline continued)
    expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
  });

  it("should return null when user exits first-run prompt after invalidation", async () => {
    const deps = createMockDeps({
      loadPreferences: vi.fn().mockResolvedValue(prefsWithModel),
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: true,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: false,
      } satisfies AuthState),
      validateStoredModel: vi.fn().mockResolvedValue(false),
      handleFirstRun: vi.fn().mockResolvedValue(null),
    });

    const result = await handleGenerate(baseOpts, deps);

    // User chose "exit" — clean shutdown
    expect(result).toBeNull();
    expect(process.exitCode).toBe(0);
    // Pipeline should NOT continue
    expect(deps.discoverFiles).not.toHaveBeenCalled();
  });

  it("should not validate and not warn when model comes from --model flag", async () => {
    const deps = createMockDeps({
      loadPreferences: vi.fn().mockResolvedValue(prefsWithModel),
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: true,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: false,
      } satisfies AuthState),
      validateStoredModel: vi.fn().mockResolvedValue(false),
    });

    await handleGenerate(
      { ...baseOpts, model: "openai/gpt-5" },
      deps,
    );

    // validateStoredModel should NOT be called for --model flag
    expect(deps.validateStoredModel).not.toHaveBeenCalled();
    // No warning should be printed about model availability
    const warningMsg = stderrSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && (call[0] as string).includes("no longer available"),
    );
    expect(warningMsg).toBeUndefined();
    // handleFirstRun should not be called (--model provides the model)
    expect(deps.handleFirstRun).not.toHaveBeenCalled();
  });

  it("should skip validation when preferences have no stored model", async () => {
    const prefsNoModel: UserPreferences = {
      model: undefined,
      agreedToFreeModelTerms: false,
      lastUsedAt: undefined,
    };

    const deps = createMockDeps({
      loadPreferences: vi.fn().mockResolvedValue(prefsNoModel),
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: false,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: true,
      } satisfies AuthState),
    });

    await handleGenerate(baseOpts, deps);

    // validateStoredModel should NOT be called when there's no stored model
    // (modelFromPreferences is false when prefs.model is undefined)
    expect(deps.validateStoredModel).not.toHaveBeenCalled();
  });

  it("should not warn when stored model is still valid", async () => {
    const deps = createMockDeps({
      loadPreferences: vi.fn().mockResolvedValue(prefsWithModel),
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: true,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: false,
      } satisfies AuthState),
      validateStoredModel: vi.fn().mockResolvedValue(true),
    });

    await handleGenerate(baseOpts, deps);

    // validateStoredModel should be called
    expect(deps.validateStoredModel).toHaveBeenCalledTimes(1);
    // No warning should be printed
    const warningMsg = stderrSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && (call[0] as string).includes("no longer available"),
    );
    expect(warningMsg).toBeUndefined();
    // handleFirstRun should NOT be called (model is valid)
    expect(deps.handleFirstRun).not.toHaveBeenCalled();
  });

  it("should call validateStoredModel with the SDK client and preferences", async () => {
    const deps = createMockDeps({
      loadPreferences: vi.fn().mockResolvedValue(prefsWithModel),
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: true,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: false,
      } satisfies AuthState),
      validateStoredModel: vi.fn().mockResolvedValue(true),
    });

    await handleGenerate(baseOpts, deps);

    expect(deps.validateStoredModel).toHaveBeenCalledTimes(1);
    // First argument should be the SDK client
    const callArgs = (deps.validateStoredModel as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(callArgs[0]).toBeDefined(); // client object
    // Second argument should be the preferences
    expect(callArgs[1]).toEqual(prefsWithModel);
  });

  it("should format the warning message with provider and model IDs", async () => {
    const customPrefs: UserPreferences = {
      model: { providerID: "old-provider", modelID: "removed-model" },
      agreedToFreeModelTerms: true,
      lastUsedAt: undefined,
    };

    const deps = createMockDeps({
      loadPreferences: vi.fn().mockResolvedValue(customPrefs),
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: true,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: false,
      } satisfies AuthState),
      validateStoredModel: vi.fn().mockResolvedValue(false),
      handleFirstRun: vi.fn().mockResolvedValue({
        providerID: "opencode",
        modelID: "gpt-5-nano",
      } satisfies ModelSelection),
    });

    await handleGenerate(baseOpts, deps);

    const warningMsg = stderrSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && (call[0] as string).includes("no longer available"),
    );
    expect(warningMsg).toBeDefined();
    expect(warningMsg![0]).toContain("old-provider/removed-model");
    expect(warningMsg![0]).toContain("npx hemline");
  });

  it("should trigger first-run even when user has credentials", async () => {
    // T045 key scenario: user HAS credentials (hasCredentials=true) but
    // stored model is invalid. The updated Step 7 condition should still
    // trigger handleFirstRun because modelFromPreferences && !resolvedModel.
    const deps = createMockDeps({
      loadPreferences: vi.fn().mockResolvedValue(prefsWithModel),
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: true,
        connectedProviders: [
          { id: "anthropic", name: "Anthropic", authMethod: "api-key" as const },
        ],
        activeModel: undefined,
        isFirstRun: false,
      } satisfies AuthState),
      validateStoredModel: vi.fn().mockResolvedValue(false),
      handleFirstRun: vi.fn().mockResolvedValue({
        providerID: "anthropic",
        modelID: "claude-haiku-4",
      } satisfies ModelSelection),
    });

    await handleGenerate(baseOpts, deps);

    // Even though hasCredentials is true, first-run should be called
    // because the stored model was invalidated
    expect(deps.handleFirstRun).toHaveBeenCalledTimes(1);
    // Pipeline should still complete
    expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
  });

  it("should clean up server on exit after invalidated model user-exit", async () => {
    const deps = createMockDeps({
      loadPreferences: vi.fn().mockResolvedValue(prefsWithModel),
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: true,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: false,
      } satisfies AuthState),
      validateStoredModel: vi.fn().mockResolvedValue(false),
      handleFirstRun: vi.fn().mockResolvedValue(null),
    });

    await handleGenerate(baseOpts, deps);

    // Server should be shut down even when user exits
    const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(server.close).toHaveBeenCalled();
  });
});

// ── T046: Auth expired pipeline handling ───────────────────────────────

describe("CLI entry point — T046: auth expired during generation", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.exitCode = undefined;
    stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    process.exitCode = undefined;
  });

  const baseOpts = {
    source: "./src",
    destination: "./docs",
    files: "**/*",
    concurrency: 5,
  };

  it("should set exitCode=2 when AuthExpiredError is thrown during generation", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("anthropic"),
      ),
    });

    const result = await handleGenerate(baseOpts, deps);

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should write the auth expired error message to stderr", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("anthropic"),
      ),
    });

    await handleGenerate(baseOpts, deps);

    // Check that stderr contains the auth expired message
    const stderrCall = stderrSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && (call[0] as string).includes("Authentication expired"),
    );
    expect(stderrCall).toBeDefined();
    expect(stderrCall![0]).toContain("Authentication expired for anthropic");
    expect(stderrCall![0]).toContain("npx hemline auth login");
  });

  it("should not continue the pipeline after AuthExpiredError", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("openai"),
      ),
    });

    const result = await handleGenerate(baseOpts, deps);

    expect(result).toBeNull();
    // Dedup should NOT be called (pipeline stopped)
    expect(deps.createDedupIndex).not.toHaveBeenCalled();
    // Indexing should NOT be called
    expect(deps.generateTableOfContents).not.toHaveBeenCalled();
  });

  it("should clean up Ink dashboard after AuthExpiredError", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("anthropic"),
      ),
    });

    await handleGenerate(baseOpts, deps);

    // waitUntilExit should be called for Ink cleanup
    expect(mockDashboard.waitUntilExit).toHaveBeenCalled();
  });

  it("should clean up the orchestrator server after AuthExpiredError", async () => {
    const mockOrch = createMockOrchestrator();
    const deps = createMockDeps({
      createOrchestrator: vi.fn().mockResolvedValue(mockOrch),
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("anthropic"),
      ),
    });

    await handleGenerate(baseOpts, deps);

    // Orchestrator shutdown should be called
    expect(mockOrch.shutdown).toHaveBeenCalled();
  });

  it("should clean up the auth server after AuthExpiredError", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("anthropic"),
      ),
    });

    await handleGenerate(baseOpts, deps);

    // Auth server.close should be called (via finally block)
    const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(server.close).toHaveBeenCalled();
  });

  it("should include provider name in the error message", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("google"),
      ),
    });

    await handleGenerate(baseOpts, deps);

    const stderrCall = stderrSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && (call[0] as string).includes("Authentication expired"),
    );
    expect(stderrCall).toBeDefined();
    expect(stderrCall![0]).toContain("google");
  });

  it("should handle non-AuthExpiredError pipeline errors normally", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new Error("Network connection lost"),
      ),
    });

    const result = await handleGenerate(baseOpts, deps);

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
    // Should NOT contain auth expired message
    const authExpiredCall = stderrSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && (call[0] as string).includes("Authentication expired"),
    );
    expect(authExpiredCall).toBeUndefined();
  });
});

// ── T048: Invalid API key pipeline handling ────────────────────────────

/*
 * Tests for src/index.ts — T048 InvalidApiKeyError handling
 *
 * Verifies that:
 *   - When --api-key is provided and AuthExpiredError occurs during generation,
 *     the output uses the INVALID_API_KEY_ERROR format instead of AUTH_EXPIRED_ERROR
 *   - exitCode=2 is set
 *   - Provider ID is extracted from --model flag
 *   - Pipeline does not continue after the error
 *   - Dashboard and servers are properly cleaned up
 *   - When AuthExpiredError occurs WITHOUT --api-key, the generic auth expired message is used
 *   - Non-AuthExpiredError pipeline errors are handled normally even with --api-key
 */

describe("CLI entry point — T048: invalid --api-key during generation", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.exitCode = undefined;
    stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    process.exitCode = undefined;
  });

  const baseOpts = {
    source: "./src",
    destination: "./docs",
    files: "**/*",
    concurrency: 5,
  };

  it("should set exitCode=2 when AuthExpiredError occurs with --api-key", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("the configured provider"),
      ),
    });

    const result = await handleGenerate(
      { ...baseOpts, model: "anthropic/claude-sonnet-4", apiKey: "sk-invalid" },
      deps,
    );

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should write the invalid API key error message to stderr", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("the configured provider"),
      ),
    });

    await handleGenerate(
      { ...baseOpts, model: "anthropic/claude-sonnet-4", apiKey: "sk-invalid" },
      deps,
    );

    const stderrCall = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === "string" &&
        (call[0] as string).includes("Authentication failed for provider"),
    );
    expect(stderrCall).toBeDefined();
    expect(stderrCall![0]).toContain('Authentication failed for provider "anthropic"');
    expect(stderrCall![0]).toContain("Please verify your API key is correct and has not expired.");
  });

  it("should extract provider ID from --model flag for the error message", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("the configured provider"),
      ),
    });

    await handleGenerate(
      { ...baseOpts, model: "openai/gpt-5", apiKey: "sk-bad-key" },
      deps,
    );

    const stderrCall = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === "string" &&
        (call[0] as string).includes("Authentication failed for provider"),
    );
    expect(stderrCall).toBeDefined();
    expect(stderrCall![0]).toContain('"openai"');
  });

  it("should NOT use generic auth expired message when --api-key is provided", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("the configured provider"),
      ),
    });

    await handleGenerate(
      { ...baseOpts, model: "anthropic/claude-sonnet-4", apiKey: "sk-invalid" },
      deps,
    );

    // Should NOT contain the generic auth expired message
    const authExpiredCall = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === "string" &&
        (call[0] as string).includes("Authentication expired"),
    );
    expect(authExpiredCall).toBeUndefined();
  });

  it("should still use generic auth expired message when --api-key is NOT provided", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("anthropic"),
      ),
    });

    await handleGenerate(baseOpts, deps);

    // Should use the generic auth expired message
    const stderrCall = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === "string" &&
        (call[0] as string).includes("Authentication expired"),
    );
    expect(stderrCall).toBeDefined();
    expect(stderrCall![0]).toContain("Authentication expired for anthropic");
  });

  it("should not continue the pipeline after invalid API key error", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("the configured provider"),
      ),
    });

    await handleGenerate(
      { ...baseOpts, model: "anthropic/claude-sonnet-4", apiKey: "sk-bad" },
      deps,
    );

    // Dedup should NOT be called
    expect(deps.createDedupIndex).not.toHaveBeenCalled();
    // Indexing should NOT be called
    expect(deps.generateTableOfContents).not.toHaveBeenCalled();
  });

  it("should clean up Ink dashboard after invalid API key error", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("the configured provider"),
      ),
    });

    await handleGenerate(
      { ...baseOpts, model: "anthropic/claude-sonnet-4", apiKey: "sk-bad" },
      deps,
    );

    expect(mockDashboard.waitUntilExit).toHaveBeenCalled();
  });

  it("should clean up the orchestrator server after invalid API key error", async () => {
    const mockOrch = createMockOrchestrator();
    const deps = createMockDeps({
      createOrchestrator: vi.fn().mockResolvedValue(mockOrch),
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("the configured provider"),
      ),
    });

    await handleGenerate(
      { ...baseOpts, model: "anthropic/claude-sonnet-4", apiKey: "sk-bad" },
      deps,
    );

    expect(mockOrch.shutdown).toHaveBeenCalled();
  });

  it("should clean up the auth server after invalid API key error", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("the configured provider"),
      ),
    });

    await handleGenerate(
      { ...baseOpts, model: "anthropic/claude-sonnet-4", apiKey: "sk-bad" },
      deps,
    );

    const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(server.close).toHaveBeenCalled();
  });

  it("should handle non-AuthExpiredError pipeline errors normally even with --api-key", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new Error("Model overloaded"),
      ),
    });

    const result = await handleGenerate(
      { ...baseOpts, model: "anthropic/claude-sonnet-4", apiKey: "sk-valid" },
      deps,
    );

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
    // Should NOT contain the invalid API key message
    const invalidKeyCall = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === "string" &&
        (call[0] as string).includes("Authentication failed for provider"),
    );
    expect(invalidKeyCall).toBeUndefined();
  });
});

// ── defaultDeps export tests ───────────────────────────────────────────

describe("CLI entry point — defaultDeps", () => {
  it("should export a defaultDeps object with all required functions", () => {
    expect(defaultDeps).toBeDefined();
    expect(typeof defaultDeps.createOpencode).toBe("function");
    expect(typeof defaultDeps.findFreePort).toBe("function");
    expect(typeof defaultDeps.loadPreferences).toBe("function");
    expect(typeof defaultDeps.detectAuthState).toBe("function");
    expect(typeof defaultDeps.injectApiKey).toBe("function");
    expect(typeof defaultDeps.handleFirstRun).toBe("function");
    expect(typeof defaultDeps.handleAuthLogin).toBe("function");
    expect(typeof defaultDeps.handleAuthList).toBe("function");
    expect(typeof defaultDeps.handleAuthLogout).toBe("function");
    expect(typeof defaultDeps.validateStoredModel).toBe("function");
    expect(typeof defaultDeps.checkSourceExists).toBe("function");
    expect(typeof defaultDeps.discoverFiles).toBe("function");
    expect(typeof defaultDeps.groupFiles).toBe("function");
    expect(typeof defaultDeps.createPlan).toBe("function");
    expect(typeof defaultDeps.createOrchestrator).toBe("function");
    expect(typeof defaultDeps.generateDocumentation).toBe("function");
    expect(typeof defaultDeps.renderDashboard).toBe("function");
    expect(typeof defaultDeps.createDedupIndex).toBe("function");
    expect(typeof defaultDeps.embedSections).toBe("function");
    expect(typeof defaultDeps.findDuplicates).toBe("function");
    expect(typeof defaultDeps.cleanupIndex).toBe("function");
    expect(typeof defaultDeps.generateTableOfContents).toBe("function");
    expect(typeof defaultDeps.writeTableOfContents).toBe("function");
    expect(typeof defaultDeps.writeArchitectureOverview).toBe("function");
    expect(typeof defaultDeps.generateTopicIndex).toBe("function");
    expect(typeof defaultDeps.writeTopicIndex).toBe("function");
  });
});

// ── T047: Zen catalog unreachable ─────────────────────────────────────

/*
 * Tests for src/index.ts — T047 ZenCatalogError handling
 *
 * Verifies that:
 *   - exitCode=2 when ZenCatalogError is thrown during first-run flow
 *   - Correct error message is written to stderr
 *   - Pipeline does not continue (no discovery, grouping, planning, etc.)
 *   - No dashboard is rendered (error occurs before dashboard start)
 *   - Auth server is cleaned up
 *   - Normal flow works when handleFirstRun succeeds
 *   - Non-ZenCatalogError errors propagate normally
 */

describe("CLI entry point — T047 Zen catalog unreachable", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.exitCode = undefined;
    stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    process.exitCode = undefined;
  });

  const baseOpts = {
    source: "./src",
    destination: "./docs",
    files: "**/*",
    concurrency: 5,
  };

  it("should set exitCode=2 when ZenCatalogError is thrown during first-run", async () => {
    const deps = createMockDeps({
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: false,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: true,
      } satisfies AuthState),
      handleFirstRun: vi.fn().mockRejectedValue(new ZenCatalogError()),
    });

    const result = await handleGenerate(baseOpts, deps);

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should write the Zen catalog error message to stderr", async () => {
    const deps = createMockDeps({
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: false,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: true,
      } satisfies AuthState),
      handleFirstRun: vi.fn().mockRejectedValue(new ZenCatalogError()),
    });

    await handleGenerate(baseOpts, deps);

    const stderrCall = stderrSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && (call[0] as string).includes("Could not reach OpenCode Zen model catalog"),
    );
    expect(stderrCall).toBeDefined();
    expect(stderrCall![0]).toContain("Check your internet connection");
    expect(stderrCall![0]).toContain("npx hemline auth login");
  });

  it("should not proceed to discovery phase after ZenCatalogError", async () => {
    const deps = createMockDeps({
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: false,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: true,
      } satisfies AuthState),
      handleFirstRun: vi.fn().mockRejectedValue(new ZenCatalogError()),
    });

    await handleGenerate(baseOpts, deps);

    expect(deps.discoverFiles).not.toHaveBeenCalled();
    expect(deps.groupFiles).not.toHaveBeenCalled();
    expect(deps.createPlan).not.toHaveBeenCalled();
    expect(deps.createOrchestrator).not.toHaveBeenCalled();
    expect(deps.generateDocumentation).not.toHaveBeenCalled();
  });

  it("should not render dashboard after ZenCatalogError", async () => {
    const deps = createMockDeps({
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: false,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: true,
      } satisfies AuthState),
      handleFirstRun: vi.fn().mockRejectedValue(new ZenCatalogError()),
    });

    await handleGenerate(baseOpts, deps);

    // Dashboard should not be rendered since error occurs before step 9
    expect(deps.renderDashboard).not.toHaveBeenCalled();
  });

  it("should clean up auth server after ZenCatalogError", async () => {
    const deps = createMockDeps({
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: false,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: true,
      } satisfies AuthState),
      handleFirstRun: vi.fn().mockRejectedValue(new ZenCatalogError()),
    });

    await handleGenerate(baseOpts, deps);

    // Auth server.close should be called (via finally block)
    const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(server.close).toHaveBeenCalled();
  });

  it("should not trigger for users with existing credentials", async () => {
    // When user has credentials, first-run is not triggered, so ZenCatalogError
    // cannot occur in that path
    const deps = createMockDeps({
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: true,
        connectedProviders: [{ id: "anthropic", name: "Anthropic", authMethod: "api-key" as const }],
        activeModel: undefined,
        isFirstRun: false,
      } satisfies AuthState),
      loadPreferences: vi.fn().mockResolvedValue({
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: new Date().toISOString(),
      } satisfies UserPreferences),
    });

    const result = await handleGenerate(baseOpts, deps);

    // Should complete normally (not null from ZenCatalogError)
    expect(result).not.toBeNull();
    expect(process.exitCode).not.toBe(2);
  });

  it("should handle non-ZenCatalogError from handleFirstRun with exitCode 2", async () => {
    const otherError = new Error("Something else went wrong");
    const deps = createMockDeps({
      detectAuthState: vi.fn().mockResolvedValue({
        hasCredentials: false,
        connectedProviders: [],
        activeModel: undefined,
        isFirstRun: true,
      } satisfies AuthState),
      handleFirstRun: vi.fn().mockRejectedValue(otherError),
    });

    // Non-ZenCatalogError should be caught and exit with code 2
    const result = await handleGenerate(baseOpts, deps);

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
    // Should NOT contain Zen catalog error message
    const zenCall = stderrSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && (call[0] as string).includes("Zen model catalog"),
    );
    expect(zenCall).toBeUndefined();
    // Should contain the actual error message
    const errorCall = stderrSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && (call[0] as string).includes("Something else went wrong"),
    );
    expect(errorCall).toBeDefined();
  });
});
