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

import { handleGenerate } from "../../../src/index.js";
import type { AuthState, ModelSelection, ProgressState, UserPreferences } from "../../../src/types.js";
import {
  createMockDeps,
  createMockClient,
  createMockServer,
  createMockFiles,
} from "./_helpers.js";

/*
 * Tests for src/index.ts — handleGenerate (T010, T017)
 *
 * Verifies that:
 *   - --api-key without --model exits with error code 2 and correct message
 *   - --api-key with --model does not error
 *   - Default options are correctly parsed
 *   - Custom options are correctly parsed
 *   - handleGenerate wires the full startup sequence
 *   - Model resolution (--model flag overrides preferences)
 *   - First-run flow triggers when no credentials and no model override
 *   - First-run exit (null) sets process.exitCode = 0
 *   - Execution order is correct
 */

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
        "Example: npx @pruddiman/hem --model anthropic/claude-sonnet-4 --api-key sk-ant-xxx",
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
        name: "mock-project",
        verbose: false,
        full: false,
        worktree: false,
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

  // ── providerLabel population ────────────────────────────────────────

  describe("providerLabel population", () => {
    it("should use ConnectedProvider.name when providerID matches a connected provider", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: true,
          connectedProviders: [
            { id: "anthropic", name: "Anthropic", authMethod: "api-key" as const },
          ],
          activeModel: undefined,
          isFirstRun: false,
        } satisfies AuthState),
        resolveActualModel: vi.fn().mockResolvedValue({
          modelLabel: "anthropic/claude-sonnet-4",
          providerLabel: "Anthropic",
        }),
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

      const initialState = (deps.renderDashboard as ReturnType<typeof vi.fn>).mock.calls[0][0] as ProgressState;
      expect(initialState.providerLabel).toBe("Anthropic");
    });

    it("should capitalize raw providerID when no matching connected provider exists", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: true,
          connectedProviders: [],
          activeModel: undefined,
          isFirstRun: false,
        } satisfies AuthState),
        resolveActualModel: vi.fn().mockResolvedValue({
          modelLabel: "anthropic/claude-sonnet-4",
          providerLabel: "Anthropic",
        }),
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

      const initialState = (deps.renderDashboard as ReturnType<typeof vi.fn>).mock.calls[0][0] as ProgressState;
      expect(initialState.providerLabel).toBe("Anthropic");
    });

    it("should use fallback model labels when no model is resolved from flag or preferences", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: true,
          connectedProviders: [
            { id: "anthropic", name: "Anthropic", authMethod: "api-key" as const },
          ],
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

      const initialState = (deps.renderDashboard as ReturnType<typeof vi.fn>).mock.calls[0][0] as ProgressState;
      expect(initialState.providerLabel).toBe("Opencode");
      expect(initialState.modelLabel).toBe("opencode/default");
    });

    it("should receive correct fallback labels when no --model flag and no preferences exist", async () => {
      const deps = createMockDeps();

      await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
        },
        deps,
      );

      const initialState = (deps.renderDashboard as ReturnType<typeof vi.fn>).mock.calls[0][0] as ProgressState;
      expect(initialState.providerLabel).toBe("Opencode");
      expect(initialState.modelLabel).toBe("opencode/default");
    });

    it("should use 'Opencode' for opencode provider when matched", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: true,
          connectedProviders: [
            { id: "opencode", name: "Opencode", authMethod: "oauth" as const },
          ],
          activeModel: undefined,
          isFirstRun: false,
        } satisfies AuthState),
        resolveActualModel: vi.fn().mockResolvedValue({
          modelLabel: "opencode/gpt-5-nano",
          providerLabel: "Opencode",
        }),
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

      const initialState = (deps.renderDashboard as ReturnType<typeof vi.fn>).mock.calls[0][0] as ProgressState;
      expect(initialState.providerLabel).toBe("Opencode");
    });

    it("should set providerLabel correctly when model comes from preferences", async () => {
      const deps = createMockDeps({
        loadPreferences: vi.fn().mockResolvedValue({
          model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
          agreedToFreeModelTerms: false,
          lastUsedAt: undefined,
        } satisfies UserPreferences),
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: true,
          connectedProviders: [
            { id: "anthropic", name: "Anthropic", authMethod: "api-key" as const },
          ],
          activeModel: undefined,
          isFirstRun: false,
        } satisfies AuthState),
        resolveActualModel: vi.fn().mockResolvedValue({
          modelLabel: "anthropic/claude-sonnet-4",
          providerLabel: "Anthropic",
        }),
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

      const initialState = (deps.renderDashboard as ReturnType<typeof vi.fn>).mock.calls[0][0] as ProgressState;
      expect(initialState.providerLabel).toBe("Anthropic");
      expect(initialState.modelLabel).toBe("anthropic/claude-sonnet-4");
    });

    it("should set providerLabel correctly for free model from first-run flow", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue({
          hasCredentials: false,
          connectedProviders: [
            { id: "opencode", name: "Opencode", authMethod: "oauth" as const },
          ],
          activeModel: undefined,
          isFirstRun: true,
        } satisfies AuthState),
        handleFirstRun: vi.fn().mockResolvedValue({
          providerID: "opencode",
          modelID: "gpt-5-nano",
        } satisfies ModelSelection),
        resolveActualModel: vi.fn().mockResolvedValue({
          modelLabel: "opencode/gpt-5-nano",
          providerLabel: "Opencode",
        }),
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

      const initialState = (deps.renderDashboard as ReturnType<typeof vi.fn>).mock.calls[0][0] as ProgressState;
      expect(initialState.providerLabel).toBe("Opencode");
      expect(initialState.modelLabel).toBe("opencode/gpt-5-nano");
    });
  });

  // ── T017: First-run flow ───────────────────────────────────────────

  describe("first-run flow", () => {
    it("should call handleFirstRun when no credentials and no model override", async () => {
      const deps = createMockDeps({
        loadProjectConfig: vi.fn().mockResolvedValue({}),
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
        loadProjectConfig: vi.fn().mockResolvedValue({}),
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
        loadProjectConfig: vi.fn().mockResolvedValue({}),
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

  // ── Exit-if-unconfigured guard ─────────────────────────────────────

  describe("exit-if-unconfigured guard", () => {
    it("should exit with code 2 when no project config and no --model/--api-key", async () => {
      const deps = createMockDeps({
        loadProjectConfig: vi.fn().mockResolvedValue(null),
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
      expect(process.exitCode).toBe(2);
      expect(deps.createOpencode).not.toHaveBeenCalled();
    });

    it("should write error message directing user to run hem config", async () => {
      const deps = createMockDeps({
        loadProjectConfig: vi.fn().mockResolvedValue(null),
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

      expect(stderrSpy).toHaveBeenCalledTimes(1);
      const msg = stderrSpy.mock.calls[0]![0] as string;
      expect(msg).toContain("hem config");
    });

    it("should NOT exit when project config exists", async () => {
      const deps = createMockDeps({
        loadProjectConfig: vi.fn().mockResolvedValue({
          model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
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
      expect(process.exitCode).toBeUndefined();
    });

    it("should NOT exit when --model flag is provided even without project config", async () => {
      const deps = createMockDeps({
        loadProjectConfig: vi.fn().mockResolvedValue(null),
      });

      const result = await handleGenerate(
        {
          source: "./src",
          destination: "./docs",
          files: "**/*",
          concurrency: 5,
          model: "opencode/gpt-5-nano",
        },
        deps,
      );

      expect(result).not.toBeNull();
      expect(process.exitCode).toBeUndefined();
    });

    it("should NOT exit when --api-key flag is provided even without project config", async () => {
      const deps = createMockDeps({
        loadProjectConfig: vi.fn().mockResolvedValue(null),
      });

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

    it("should use project config model when no --model flag", async () => {
      const deps = createMockDeps({
        loadProjectConfig: vi.fn().mockResolvedValue({
          model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        }),
        resolveActualModel: vi.fn().mockResolvedValue({
          modelLabel: "anthropic/claude-sonnet-4",
          providerLabel: "Anthropic",
        }),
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

      // Should NOT trigger first-run because project config provides a model
      expect(deps.handleFirstRun).not.toHaveBeenCalled();
      // Should use the project config model for label resolution
      expect(deps.resolveActualModel).toHaveBeenCalledTimes(1);
    });

    it("should prefer --model flag over project config model", async () => {
      const deps = createMockDeps({
        loadProjectConfig: vi.fn().mockResolvedValue({
          model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        }),
        resolveActualModel: vi.fn().mockResolvedValue({
          modelLabel: "opencode/gpt-5-nano",
          providerLabel: "Opencode",
        }),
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

      // resolveActualModel should have been called with the --model flag value
      const callArgs = (deps.resolveActualModel as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(callArgs![1]).toEqual({
        providerID: "opencode",
        modelID: "gpt-5-nano",
      });
    });

    it("should prefer project config model over global preferences", async () => {
      const deps = createMockDeps({
        loadProjectConfig: vi.fn().mockResolvedValue({
          model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        }),
        loadPreferences: vi.fn().mockResolvedValue({
          model: { providerID: "opencode", modelID: "gpt-5-nano" },
          agreedToFreeModelTerms: false,
          lastUsedAt: undefined,
        }),
        resolveActualModel: vi.fn().mockResolvedValue({
          modelLabel: "anthropic/claude-sonnet-4",
          providerLabel: "Anthropic",
        }),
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

      // resolveActualModel should receive the project config model, not preferences
      const callArgs = (deps.resolveActualModel as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(callArgs![1]).toEqual({
        providerID: "anthropic",
        modelID: "claude-sonnet-4",
      });
    });

    it("should call loadProjectConfig before createOpencode", async () => {
      const callOrder: string[] = [];
      const deps = createMockDeps({
        loadProjectConfig: vi.fn().mockImplementation(async () => {
          callOrder.push("loadProjectConfig");
          return { model: { providerID: "opencode", modelID: "default" } };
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

      expect(callOrder.indexOf("loadProjectConfig")).toBeLessThan(
        callOrder.indexOf("createOpencode"),
      );
    });
  });

  // ── Backbone availability ─────────────────────────────────────────

  describe("backbone availability pre-flight", () => {
    it("errors with install hint and skips opencode startup when opencode CLI is missing for an opencode model", async () => {
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: false, copilot: true }),
        loadProjectConfig: vi.fn().mockResolvedValue({
          model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        }),
      });

      const result = await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(result).toBeNull();
      expect(process.exitCode).toBe(2);
      expect(deps.createOpencode).not.toHaveBeenCalled();
      const msg = stderrSpy.mock.calls.map((c) => c[0]).join("");
      expect(msg).toContain("opencode CLI is required");
      expect(msg).toContain("opencode-ai");
    });

    it("errors with install hint and skips opencode startup when copilot CLI is missing for a copilot model", async () => {
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: true, copilot: false }),
        loadProjectConfig: vi.fn().mockResolvedValue({
          model: { providerID: "github-copilot", modelID: "default" },
        }),
      });

      const result = await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(result).toBeNull();
      expect(process.exitCode).toBe(2);
      expect(deps.createOpencode).not.toHaveBeenCalled();
      const msg = stderrSpy.mock.calls.map((c) => c[0]).join("");
      expect(msg).toContain("copilot CLI is required");
      expect(msg).toContain("@github/copilot");
    });

    it("proceeds normally when the configured model's backbone CLI is available", async () => {
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: true, copilot: false }),
        loadProjectConfig: vi.fn().mockResolvedValue({
          model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        }),
      });

      await handleGenerate(
        { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
        deps,
      );

      expect(deps.createOpencode).toHaveBeenCalledTimes(1);
    });
  });
});
