/**
 * Shared helpers, mocks, and fixtures for CLI (index.ts) tests.
 *
 * This file is prefixed with _ so Vitest won't pick it up as a test file.
 */
import { vi } from "vitest";
import type { Dependencies } from "../../../src/index.js";
import type {
  AuthState,
  ModelSelection,
  UserPreferences,
  ProjectConfig,
  FileInfo,
  FileGroup,
  GenerationResult,
  ProgressState,
} from "../../../src/types.js";

// ── Mock helpers ────────────────────────────────────────────────────────

/** Create a mock OpenCode client with standard methods. */
export function createMockClient() {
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
      list: vi.fn().mockResolvedValue({ data: { all: [], default: {}, connected: [] } }),
    },
  };
}

/** Create a mock server with a close() spy. */
export function createMockServer() {
  return {
    url: "http://localhost:12345",
    close: vi.fn(),
  };
}

/** Create mock FileInfo entries for testing. */
export function createMockFiles(): FileInfo[] {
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
export function createMockGroups(): FileGroup[] {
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

/** Create mock GenerationResult results (all successful). */
export function createMockResults(): GenerationResult[] {
  return [
    {
      groupId: "other",
      status: "generated",
      error: undefined,
    },
  ];
}

/** Create mock GenerationResult results with some failures. */
export function createMockResultsWithFailure(): GenerationResult[] {
  return [
    {
      groupId: "other",
      status: "failed",
      error: "Generation timed out",
    },
  ];
}

/** Create a mock Provider for testing. */
export function createMockProvider() {
  return {
    createSession: vi.fn().mockResolvedValue("mock-session-id"),
    prompt: vi.fn().mockResolvedValue(null),
    cleanup: vi.fn().mockResolvedValue(undefined),
    session: {
      promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
      abort: vi.fn().mockResolvedValue({ data: true }),
      delete: vi.fn().mockResolvedValue({ data: true }),
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({
        stream: (async function* () {})(),
      }),
    },
    config: {
      model: { providerID: "opencode", modelID: "gpt-5-nano" },
      destinationPath: "/tmp/docs",
    },
    name: "opencode",
    model: "opencode/gpt-5-nano",
  };
}

/** Create a mock orchestrator result. */
export function createMockOrchestrator() {
  return {
    client: createMockClient(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
}

/** Create a mock renderDashboard return value. */
export function createMockDashboard() {
  return {
    updateState: vi.fn(),
    waitUntilExit: vi.fn().mockResolvedValue(undefined),
  };
}

/**
 * Create a complete mock `Dependencies` bag for testing.
 * All functions are vi.fn() stubs with reasonable defaults.
 */
export function createMockDeps(overrides?: Partial<Dependencies>): Dependencies {
  const mockClient = createMockClient();
  const mockServer = createMockServer();

  const deps: Dependencies = {
    createOpencode: vi.fn().mockResolvedValue({
      client: mockClient,
      server: mockServer,
    }),
    findFreePort: vi.fn().mockResolvedValue(54321),
    startWithRetry: vi.fn().mockImplementation(async (factory: () => Promise<any>) => factory()),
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
    loadProjectConfig: vi.fn().mockResolvedValue({
      model: { providerID: "opencode", modelID: "default" },
    }),
    saveProjectConfig: vi.fn().mockResolvedValue(undefined),
    renderAndWait: vi.fn().mockResolvedValue({
      providerID: "opencode",
      modelID: "default",
    }),
    validateStoredModel: vi.fn().mockResolvedValue(true),
    listProviderModels: vi.fn().mockResolvedValue([]),
    resolveActualModel: vi.fn().mockResolvedValue({
      modelLabel: "opencode/default",
      providerLabel: "Opencode",
    }),
    checkSourceExists: vi.fn().mockResolvedValue(undefined),
    discoverFiles: vi.fn().mockResolvedValue(createMockFiles()),
    detectProjectName: vi.fn().mockResolvedValue("mock-project"),
    groupFiles: vi.fn().mockReturnValue(createMockGroups()),
    createProvider: vi.fn().mockResolvedValue(createMockProvider()),
    generateDocumentation: vi.fn().mockResolvedValue({
      results: createMockResults(),
      explorationFindings: [],
      existingDocs: [],
    }),
    renderDashboard: vi.fn().mockReturnValue(createMockDashboard()),
    generateTableOfContents: vi.fn().mockReturnValue("# TOC\n"),
    writeTableOfContents: vi.fn().mockResolvedValue(undefined),
    writeArchitectureOverview: vi.fn().mockResolvedValue(undefined),
    scanDocFiles: vi.fn().mockResolvedValue(["features/other.md"]),
    ensureDestinationDir: vi.fn().mockResolvedValue(undefined),
    removeEmptyDirs: vi.fn().mockResolvedValue(undefined),
    readLastSHA: vi.fn().mockResolvedValue(null),
    computeChangedFiles: vi.fn().mockReturnValue(["index.ts"]),
    getCurrentSHA: vi.fn().mockReturnValue("abc1234def5678"),
    detectChangedDocs: vi.fn().mockReturnValue(["features/other.md"]),
    writeChangelogEntry: vi.fn().mockResolvedValue(undefined),
    scopeToChangedFiles: vi.fn().mockImplementation(
      (allFiles: any[]) => allFiles,
    ),
    getBackboneAvailability: vi.fn().mockReturnValue({
      opencode: true,
      copilot: true,
    }),
    ...overrides,
  };

  return deps;
}

/** Get the mock server from a mock deps object. */
export function getMockServer(deps: Dependencies) {
  const createFn = deps.createOpencode as ReturnType<typeof vi.fn>;
  // Access the resolved value's server
  return createFn.mock.results[0]?.value?.then
    ? undefined // not yet called
    : undefined;
}

// Re-export types used in tests
export type {
  AuthState,
  ModelSelection,
  UserPreferences,
  ProjectConfig,
  FileInfo,
  FileGroup,
  GenerationResult,
  ProgressState,
  Dependencies,
};
