import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { handleConfig } from "../../../src/index.js";
import { createMockDeps } from "./_helpers.js";
import type { AuthState, ModelSelection } from "./_helpers.js";

/*
 * Tests for src/index.ts — handleConfig
 *
 * Verifies that:
 *   - Config saves to .hem/
 *   - Auth flow triggered when no providers connected
 *   - Server is always closed (via finally block)
 *   - CLIOptions are constructed correctly
 */

describe("CLI entry point — handleConfig", () => {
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

  // ── Shared auth state fixtures ────────────────────────────────────

  const connectedState: AuthState = {
    hasCredentials: true,
    connectedProviders: [
      { id: "anthropic", name: "Anthropic", authMethod: "api-key" as const },
    ],
    activeModel: undefined,
    isFirstRun: false,
  };

  const emptyState: AuthState = {
    hasCredentials: true,
    connectedProviders: [],
    activeModel: undefined,
    isFirstRun: false,
  };

  // ── Config saves to .hem/ ─────────────────────────────────────────

  describe("config saves to .hem/", () => {
    it("should save config when providers are connected", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
        renderAndWait: vi.fn().mockResolvedValue({
          providerID: "anthropic",
          modelID: "claude-sonnet-4",
        } satisfies ModelSelection),
      });

      await handleConfig(deps);

      expect(deps.saveProjectConfig).toHaveBeenCalledTimes(1);
      expect(deps.saveProjectConfig).toHaveBeenCalledWith({
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
      });
    });

    it("should save config after first-run flow completes", async () => {
      const opencodeState: AuthState = {
        hasCredentials: true,
        connectedProviders: [
          { id: "opencode", name: "OpenCode", authMethod: "oauth" as const },
        ],
        activeModel: undefined,
        isFirstRun: false,
      };

      const deps = createMockDeps({
        detectAuthState: vi.fn()
          .mockResolvedValueOnce(emptyState)
          .mockResolvedValueOnce(opencodeState),
        handleFirstRun: vi.fn().mockResolvedValue({
          providerID: "opencode",
          modelID: "gpt-5-nano",
        } satisfies ModelSelection),
      });

      await handleConfig(deps);

      expect(deps.saveProjectConfig).toHaveBeenCalledTimes(1);
    });

    it("should print confirmation message after saving", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
        renderAndWait: vi.fn().mockResolvedValue({
          providerID: "anthropic",
          modelID: "claude-sonnet-4",
        } satisfies ModelSelection),
      });

      await handleConfig(deps);

      const logCalls = consoleSpy.mock.calls.map((c) => c[0] as string);
      const allOutput = logCalls.join("\n");
      expect(allOutput).toContain("Configuration saved to .hem/config.json");
      expect(allOutput).toContain("anthropic");
      expect(allOutput).toContain("claude-sonnet-4");
    });
  });

  // ── Auth flow triggered when no providers connected ───────────────

  describe("auth flow triggered when no providers connected", () => {
    it("should call handleFirstRun when no providers are connected", async () => {
      const opencodeState: AuthState = {
        hasCredentials: true,
        connectedProviders: [
          { id: "opencode", name: "OpenCode", authMethod: "oauth" as const },
        ],
        activeModel: undefined,
        isFirstRun: false,
      };

      const deps = createMockDeps({
        detectAuthState: vi.fn()
          .mockResolvedValueOnce(emptyState)
          .mockResolvedValueOnce(opencodeState),
      });

      await handleConfig(deps);

      expect(deps.handleFirstRun).toHaveBeenCalledTimes(1);
    });

    it("should return null when user exits first-run flow", async () => {
      const deps = createMockDeps({
        handleFirstRun: vi.fn().mockResolvedValue(null),
      });

      const result = await handleConfig(deps);

      expect(result).toBeNull();
      expect(process.exitCode).toBe(0);
    });

    it("should return null with exitCode 2 when no providers after first-run", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn()
          .mockResolvedValueOnce(emptyState)
          .mockResolvedValueOnce(emptyState),
        handleFirstRun: vi.fn().mockResolvedValue({
          providerID: "opencode",
          modelID: "gpt-5-nano",
        } satisfies ModelSelection),
      });

      const result = await handleConfig(deps);

      expect(result).toBeNull();
      expect(process.exitCode).toBe(2);
      expect(stderrSpy).toHaveBeenCalledTimes(1);
      const msg = stderrSpy.mock.calls[0]![0] as string;
      expect(msg).toContain("No providers connected");
    });

    it("should not call handleFirstRun when providers are already connected", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
      });

      await handleConfig(deps);

      expect(deps.handleFirstRun).not.toHaveBeenCalled();
    });

    it("should re-detect auth state after first-run", async () => {
      const opencodeState: AuthState = {
        hasCredentials: true,
        connectedProviders: [
          { id: "opencode", name: "OpenCode", authMethod: "oauth" as const },
        ],
        activeModel: undefined,
        isFirstRun: false,
      };

      const deps = createMockDeps({
        detectAuthState: vi.fn()
          .mockResolvedValueOnce(emptyState)
          .mockResolvedValueOnce(opencodeState),
      });

      await handleConfig(deps);

      expect(deps.detectAuthState).toHaveBeenCalledTimes(2);
    });
  });

  // ── Server lifecycle ──────────────────────────────────────────────

  describe("server lifecycle", () => {
    it("should start OpenCode server", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
      });

      await handleConfig(deps);

      expect(deps.createOpencode).toHaveBeenCalledTimes(1);
    });

    it("should close the server after successful config", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
      });

      await handleConfig(deps);

      const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(server.close).toHaveBeenCalledTimes(1);
    });

    it("should close the server even when handler throws", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockRejectedValue(new Error("detect error")),
      });

      await expect(handleConfig(deps)).rejects.toThrow("detect error");

      const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(server.close).toHaveBeenCalledTimes(1);
    });
  });

  // ── Model selection ──────────────────────────────────────────────

  describe("model selection", () => {
    it("calls listProviderModels with the selected provider ID", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
        renderAndWait: vi.fn().mockResolvedValue({ providerID: "anthropic", modelID: "default" }),
      });

      await handleConfig(deps);

      expect(deps.listProviderModels).toHaveBeenCalledWith(
        expect.anything(),
        "anthropic",
      );
    });

    it("calls renderAndWait three times when provider has models (backbone + provider + model pickers)", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
        listProviderModels: vi.fn().mockResolvedValue([
          { id: "claude-opus-4-6", name: "Claude Opus 4.6" },
          { id: "claude-sonnet-4", name: "Claude Sonnet 4" },
        ]),
        renderAndWait: vi.fn()
          // 1: backbone picker → opencode
          .mockResolvedValueOnce({ providerID: "opencode", modelID: "default" })
          // 2: provider picker → anthropic
          .mockResolvedValueOnce({ providerID: "anthropic", modelID: "default" })
          // 3: model picker → claude-opus-4-6
          .mockResolvedValueOnce({ providerID: "anthropic", modelID: "claude-opus-4-6" }),
      });

      await handleConfig(deps);

      expect(deps.renderAndWait).toHaveBeenCalledTimes(3);
      expect(deps.saveProjectConfig).toHaveBeenCalledWith({
        model: { providerID: "anthropic", modelID: "claude-opus-4-6" },
      });
    });

    it("encodes sub-provider into modelID for opencode models with providerID", async () => {
      const opencodeState: AuthState = {
        hasCredentials: true,
        connectedProviders: [
          { id: "opencode", name: "OpenCode", authMethod: "oauth" as const },
        ],
        activeModel: undefined,
        isFirstRun: false,
      };

      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue(opencodeState),
        listProviderModels: vi.fn().mockResolvedValue([
          { id: "opus-4.6", name: "GitHub Copilot \u2014 opus-4.6", providerID: "github-copilot" },
        ]),
        // 1: backbone picker → opencode
        // 2: provider picker → opencode
        // 3: model picker → call the factory to extract the generated option values
        renderAndWait: vi.fn()
          .mockResolvedValueOnce({ providerID: "opencode", modelID: "default" } satisfies ModelSelection)
          .mockResolvedValueOnce({ providerID: "opencode", modelID: "default" } satisfies ModelSelection)
          .mockImplementationOnce(async (factory: (resolve: (v: ModelSelection) => void) => any) => {
            // Call the factory to inspect the option values it generates
            const element = factory(() => {});
            const options: Array<{ value: ModelSelection; label: string }> = element.props.options;
            // Find the GitHub Copilot model option (not "Default")
            const copilotOption = options.find((o) => o.label === "GitHub Copilot \u2014 opus-4.6");
            return copilotOption?.value;
          }),
      });

      await handleConfig(deps);

      // The fix: providerID must stay "opencode", sub-provider encoded into modelID
      expect(deps.saveProjectConfig).toHaveBeenCalledWith({
        model: { providerID: "opencode", modelID: "github-copilot/opus-4.6" },
      });
    });

    it("saves provider default when no models are available", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
        listProviderModels: vi.fn().mockResolvedValue([]),
        renderAndWait: vi.fn()
          // 1: backbone picker → opencode
          .mockResolvedValueOnce({ providerID: "opencode", modelID: "default" })
          // 2: provider picker → anthropic
          .mockResolvedValueOnce({ providerID: "anthropic", modelID: "default" }),
      });

      await handleConfig(deps);

      // Backbone picker + provider picker — no model picker because there are
      // no models to choose from.
      expect(deps.renderAndWait).toHaveBeenCalledTimes(2);
      expect(deps.saveProjectConfig).toHaveBeenCalledWith({
        model: { providerID: "anthropic", modelID: "default" },
      });
    });
  });

  // ── CLIOptions construction ───────────────────────────────────────

  describe("CLIOptions construction", () => {
    it("should set command to 'config'", async () => {
      const deps = createMockDeps({
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
      });

      const result = await handleConfig(deps);

      expect(result!.command).toBe("config");
    });
  });

  // ── Backbone availability ─────────────────────────────────────────

  describe("backbone availability", () => {
    it("errors with install hints when neither backbone CLI is available", async () => {
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: false, copilot: false }),
      });

      const result = await handleConfig(deps);

      expect(result).toBeNull();
      expect(process.exitCode).toBe(2);
      expect(deps.createOpencode).not.toHaveBeenCalled();
      const msg = stderrSpy.mock.calls.map((c) => c[0]).join("");
      expect(msg).toContain("No model backbone is available");
      expect(msg).toContain("opencode");
      expect(msg).toContain("copilot");
    });

    it("saves a copilot config when the user picks copilot in the backbone picker", async () => {
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: false, copilot: true }),
        // User picks the copilot row in the backbone picker.
        renderAndWait: vi.fn().mockResolvedValueOnce({
          providerID: "github-copilot",
          modelID: "default",
        } satisfies ModelSelection),
      });

      const result = await handleConfig(deps);

      expect(result).not.toBeNull();
      expect(result!.command).toBe("config");
      // Copilot path skips the opencode server entirely.
      expect(deps.createOpencode).not.toHaveBeenCalled();
      expect(deps.detectAuthState).not.toHaveBeenCalled();
      expect(deps.saveProjectConfig).toHaveBeenCalledTimes(1);
      expect(deps.saveProjectConfig).toHaveBeenCalledWith({
        model: { providerID: "github-copilot", modelID: "default" },
      });
    });

    it("starts the opencode server normally when opencode CLI is available", async () => {
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: true, copilot: false }),
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
        renderAndWait: vi.fn()
          // 1: backbone picker → opencode
          .mockResolvedValueOnce({ providerID: "opencode", modelID: "default" })
          // 2: provider picker → anthropic
          .mockResolvedValueOnce({ providerID: "anthropic", modelID: "default" }),
      });

      await handleConfig(deps);

      expect(deps.createOpencode).toHaveBeenCalledTimes(1);
      expect(deps.detectAuthState).toHaveBeenCalled();
    });

    it("renders the backbone picker with green \u2713 / red \u2717 indicators for every supported backbone", async () => {
      let capturedOptions: Array<{ label: string; description: string; disabled?: boolean }> = [];
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: true, copilot: false }),
        detectAuthState: vi.fn().mockResolvedValue(connectedState),
        renderAndWait: vi.fn()
          // 1: backbone picker — capture options, then pick opencode so the
          // rest of the flow proceeds without crashing.
          .mockImplementationOnce(async (factory: any) => {
            const element = factory(() => {});
            capturedOptions = element.props.options.map((o: any) => ({
              label: o.label,
              description: o.description,
              disabled: o.disabled,
            }));
            return { providerID: "opencode", modelID: "default" };
          })
          // 2: provider picker → anthropic
          .mockResolvedValueOnce({ providerID: "anthropic", modelID: "default" }),
      });

      await handleConfig(deps);

      expect(capturedOptions.length).toBe(2);
      const opencodeOpt = capturedOptions.find((o) => o.label.includes("OpenCode"));
      const copilotOpt = capturedOptions.find((o) => o.label.includes("GitHub Copilot"));

      // OpenCode is installed → green check, selectable, "installed" description.
      expect(opencodeOpt).toBeDefined();
      expect(opencodeOpt!.label).toContain("\u2713");
      expect(opencodeOpt!.label).not.toContain("\u2717");
      expect(opencodeOpt!.disabled).toBe(false);
      expect(opencodeOpt!.description).toBe("installed");

      // Copilot is missing → red ✗, disabled, install hint in description.
      expect(copilotOpt).toBeDefined();
      expect(copilotOpt!.label).toContain("\u2717");
      expect(copilotOpt!.disabled).toBe(true);
      expect(copilotOpt!.description).toContain("@github/copilot");
    });

    it("annotates the connected-providers picker with red \u2717 'not installed' for unreachable backbones", async () => {
      const copilotState = {
        hasCredentials: true,
        connectedProviders: [
          { id: "github-copilot", name: "GitHub Copilot", authMethod: "env-var" as const },
          { id: "anthropic", name: "Anthropic", authMethod: "api-key" as const },
        ],
        activeModel: undefined,
        isFirstRun: false,
      };
      let capturedOptions: Array<{ label: string; description: string }> = [];
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: true, copilot: false }),
        detectAuthState: vi.fn().mockResolvedValue(copilotState),
        renderAndWait: vi.fn()
          // 1: backbone picker → opencode (we're testing the *next* picker)
          .mockResolvedValueOnce({ providerID: "opencode", modelID: "default" })
          // 2: connected-providers picker — capture options
          .mockImplementationOnce(async (factory: any) => {
            const element = factory(() => {});
            capturedOptions = element.props.options.map((o: any) => ({
              label: o.label,
              description: o.description,
            }));
            return { providerID: "anthropic", modelID: "default" };
          }),
      });

      await handleConfig(deps);

      const copilotOpt = capturedOptions.find((o) => o.label.includes("GitHub Copilot"));
      const anthropicOpt = capturedOptions.find((o) => o.label.includes("Anthropic"));
      expect(copilotOpt?.label).toMatch(/\u2717 \(not installed\)/);
      expect(copilotOpt?.description).toContain("@github/copilot");
      expect(anthropicOpt?.label).not.toContain("\u2717");
    });
  });
});
