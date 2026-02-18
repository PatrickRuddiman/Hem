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
  FileInfo,
  FileGroup,
  DocumentationPlan,
  DocumentationPage,
  ProgressState,
} from "../../../src/types.js";
import type { DedupIndex, DuplicateCluster } from "../../../src/dedup.js";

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

/** Create a mock DocumentationPlan for testing. */
export function createMockPlan(): DocumentationPlan {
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
export function createMockPages(): DocumentationPage[] {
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
export function createMockPagesWithFailure(): DocumentationPage[] {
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

/** Create a mock DedupIndex for testing. */
export function createMockDedupIndex(): DedupIndex {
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
export function createMockDeps(overrides?: Partial<Dependencies>): Dependencies {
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
    generateDocumentation: vi.fn().mockResolvedValue({ pages: createMockPages(), explorationFindings: [], existingDocs: [] }),
    runMergePhase: vi.fn().mockImplementation(async (_agent: any, pages: any) => pages),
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
  FileInfo,
  FileGroup,
  DocumentationPlan,
  DocumentationPage,
  ProgressState,
  DedupIndex,
  DuplicateCluster,
  Dependencies,
};
