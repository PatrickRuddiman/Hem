import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// ── Agent module mocks (must be at module level) ────────────────────────
vi.mock("../../../src/agents/architecture-agent.js", () => ({
  ArchitectureAgent: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue({ filesWritten: ["architecture.md"] }) };
  }),
}));

vi.mock("../../../src/agents/documentation-agent.js", () => ({
  DocumentationAgent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock("../../../src/agents/organization-agent.js", () => ({
  OrganizationAgent: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue({ filesWritten: [] }) };
  }),
}));

vi.mock("../../../src/agents/crossref-agent.js", () => ({
  CrossRefAgent: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue({ filesWritten: [] }) };
  }),
}));

vi.mock("../../../src/agents/exploration-agent.js", () => ({
  ExplorationAgent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock("../../../src/agents/grouping-agent.js", () => ({
  GroupingAgent: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue(null) };
  }),
}));

import { handleGenerate, defaultDeps } from "../../../src/index.js";
import type { AuthState, ModelSelection, UserPreferences } from "../../../src/types.js";
import { AuthExpiredError, ZenCatalogError } from "../../../src/auth.js";
import {
  createMockDeps,
  createMockDashboard,
  createMockOrchestrator,
  createMockProvider,
} from "./_helpers.js";

/*
 * Tests for src/index.ts — auth error handling and defaultDeps
 *
 * Covers:
 *   - T045: Stored model no longer available
 *   - T046: Auth expired during generation
 *   - T048: Invalid --api-key during generation
 *   - T047: Zen catalog unreachable
 *   - defaultDeps export
 */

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
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
    expect(warningMsg![0]).toContain("npx @pruddiman/hem");
  });

  it("should trigger first-run even when user has credentials", async () => {
    // T045 key scenario: user HAS credentials (hasCredentials=true) but
    // stored model is invalid. The updated Step 7 condition should still
    // trigger handleFirstRun because modelFromPreferences && !resolvedModel.
    const deps = createMockDeps({
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
    expect(stderrCall![0]).toContain("npx @pruddiman/hem auth login");
  });

  it("should not continue the pipeline after AuthExpiredError", async () => {
    const deps = createMockDeps({
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("openai"),
      ),
    });

    const result = await handleGenerate(baseOpts, deps);

    expect(result).toBeNull();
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

  it("should clean up the provider after AuthExpiredError", async () => {
    const mockProv = createMockProvider();
    const deps = createMockDeps({
      createProvider: vi.fn().mockResolvedValue(mockProv),
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("anthropic"),
      ),
    });

    await handleGenerate(baseOpts, deps);

    // Provider cleanup should be called
    expect(mockProv.cleanup).toHaveBeenCalled();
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

  it("should clean up the provider after invalid API key error", async () => {
    const mockProv = createMockProvider();
    const deps = createMockDeps({
      createProvider: vi.fn().mockResolvedValue(mockProv),
      generateDocumentation: vi.fn().mockRejectedValue(
        new AuthExpiredError("the configured provider"),
      ),
    });

    await handleGenerate(
      { ...baseOpts, model: "anthropic/claude-sonnet-4", apiKey: "sk-bad" },
      deps,
    );

    expect(mockProv.cleanup).toHaveBeenCalled();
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
    expect(typeof defaultDeps.startWithRetry).toBe("function");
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
    expect(typeof defaultDeps.createProvider).toBe("function");
    expect(typeof defaultDeps.generateDocumentation).toBe("function");
    expect(typeof defaultDeps.renderDashboard).toBe("function");
    expect(typeof defaultDeps.generateTableOfContents).toBe("function");
    expect(typeof defaultDeps.writeTableOfContents).toBe("function");
    expect(typeof defaultDeps.writeArchitectureOverview).toBe("function");
    expect(typeof defaultDeps.scanDocFiles).toBe("function");
    expect(typeof defaultDeps.ensureDestinationDir).toBe("function");
  });
});

// ── T047: Zen catalog unreachable ─────────────────────────────────────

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
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
      (call) => typeof call[0] === "string" && (call[0] as string).includes("Could not reach Opencode model catalog"),
    );
    expect(stderrCall).toBeDefined();
    expect(stderrCall![0]).toContain("Check your internet connection");
    expect(stderrCall![0]).toContain("npx @pruddiman/hem auth login");
  });

  it("should not proceed to discovery phase after ZenCatalogError", async () => {
    const deps = createMockDeps({
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
    expect(deps.createProvider).not.toHaveBeenCalled();
    expect(deps.generateDocumentation).not.toHaveBeenCalled();
  });

  it("should not render dashboard after ZenCatalogError", async () => {
    const deps = createMockDeps({
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
      loadProjectConfig: vi.fn().mockResolvedValue({}),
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
