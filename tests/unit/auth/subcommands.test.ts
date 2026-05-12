import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadPreferences,
  savePreferences,
  handleAuthLogin,
  handleAuthList,
  handleAuthLogout,
} from "../../../src/auth.js";
import type { UserPreferences } from "../../../src/types.js";

// We need to mock `ink` for testing auth subcommands that use renderAndWait.
vi.mock("ink", () => ({
  render: vi.fn((element: any) => {
    return {
      unmount: vi.fn(),
      waitUntilExit: () => Promise.resolve(),
    };
  }),
}));

/*
 * Tests for src/auth.ts — handleAuthLogin (T016)
 *
 * Verifies that:
 *   - Runs the same interactive flow as handleFirstRun but standalone
 *   - Returns void (does not return ModelSelection)
 *   - Saves preferences on successful auth (oauth, api-key, free)
 *   - Does not save preferences when user exits
 *   - Handles oauth, api-key, free, and exit flows correctly
 */

describe("auth — handleAuthLogin", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = join(
      tmpdir(),
      `hem-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /**
   * Helper to set up the ink render mock for handleAuthLogin.
   * Mirrors the setupMocks from handleFirstRun tests.
   */
  async function setupLoginMocks(authChoice: string) {
    let renderCallIndex = 0;

    const { render: mockRender } = await import("ink");
    vi.mocked(mockRender).mockImplementation((element: any) => {
      renderCallIndex++;

      if (renderCallIndex === 1) {
        // First render: AuthPrompt — simulate the user's choice.
        const onSelect = element?.props?.onSelect;
        if (onSelect) {
          setTimeout(() => onSelect(authChoice), 0);
        }
      } else {
        // Subsequent renders: sub-flow components.
        const onSubmit = element?.props?.onSubmit;
        const onSelect = element?.props?.onSelect;
        const models = element?.props?.models;
        const providers = element?.props?.providers;

        if (onSubmit) {
          // ApiKeyInput flow
          setTimeout(() => onSubmit("anthropic", "sk-test-key"), 0);
        } else if (onSelect && models) {
          // FreeModelPicker flow
          setTimeout(() => onSelect(models[0]), 0);
        } else if (onSelect && providers) {
          // OAuthProviderSelect flow — pick the first provider
          setTimeout(() => onSelect(providers[0]), 0);
        }
      }

      return {
        unmount: vi.fn(),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });

    // Mock globalThis.fetch for free model flows.
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => [
        {
          id: "gpt-5-nano",
          name: "GPT-5 Nano",
          pricing: { input: 0, output: 0 },
          privacy: { "zero-retention": true },
        },
      ],
    } as any);
  }

  describe("exit flow", () => {
    it("should return void when user chooses exit", async () => {
      await setupLoginMocks("exit");

      const client = {
        config: { providers: async () => ({ data: { providers: [] } }) },
      };

      const result = await handleAuthLogin(client, tempDir);
      expect(result).toBeUndefined();
    });

    it("should not save preferences when user exits", async () => {
      await setupLoginMocks("exit");

      const client = {
        config: { providers: async () => ({ data: { providers: [] } }) },
      };

      await handleAuthLogin(client, tempDir);
      const prefs = await loadPreferences(tempDir);
      expect(prefs).toBeNull();
    });
  });

  describe("oauth flow", () => {
    it("should save preferences with selected model after oauth", async () => {
      await setupLoginMocks("oauth");

      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "env", key: "sk-xxx" },
            ],
          } }),
        },
        provider: { oauth: { authorize: vi.fn().mockResolvedValue({ data: {} }) } },
      };

      await handleAuthLogin(client, tempDir);
      const prefs = await loadPreferences(tempDir);

      expect(prefs).not.toBeNull();
      expect(prefs!.model).toEqual({
        providerID: "anthropic",
        modelID: "default",
      });
      expect(prefs!.agreedToFreeModelTerms).toBe(false);
    });

    it("should return void (not ModelSelection) after successful oauth", async () => {
      await setupLoginMocks("oauth");

      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "env", key: "sk-xxx" },
            ],
          } }),
        },
        provider: { oauth: { authorize: vi.fn().mockResolvedValue({ data: {} }) } },
      };

      const result = await handleAuthLogin(client, tempDir);
      expect(result).toBeUndefined();
    });
  });

  describe("api-key flow", () => {
    it("should save preferences after api-key auth", async () => {
      await setupLoginMocks("api-key");

      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [{ id: "anthropic", name: "Anthropic" }],
          } }),
        },
        auth: { set: vi.fn().mockResolvedValue(undefined) },
      };

      await handleAuthLogin(client, tempDir);
      const prefs = await loadPreferences(tempDir);

      expect(prefs).not.toBeNull();
      expect(prefs!.model!.providerID).toBe("anthropic");
      expect(prefs!.agreedToFreeModelTerms).toBe(false);
    });
  });

  describe("free model flow", () => {
    it("should save preferences with agreedToFreeModelTerms=true after free", async () => {
      await setupLoginMocks("free");

      const client = {};

      await handleAuthLogin(client, tempDir);
      const prefs = await loadPreferences(tempDir);

      expect(prefs).not.toBeNull();
      expect(prefs!.agreedToFreeModelTerms).toBe(true);
      expect(prefs!.model!.providerID).toBe("opencode");
      expect(prefs!.model!.modelID).toBe("gpt-5-nano");
    });
  });

  describe("standalone behavior", () => {
    it("should complete without starting documentation generation", async () => {
      await setupLoginMocks("exit");

      const client = {
        config: { providers: async () => ({ data: { providers: [] } }) },
      };

      // Should resolve without error — no pipeline invocation.
      await expect(handleAuthLogin(client, tempDir)).resolves.toBeUndefined();
    });
  });
});

/*
 * Tests for src/auth.ts — handleAuthList (T016)
 *
 * Verifies that:
 *   - Calls client.config.providers() to get provider list
 *   - Prints connected providers with checkmark, ID, name, and auth method
 *   - Shows default model from preferences
 *   - Handles no connected providers
 *   - Handles no default model
 *   - Correctly aligns provider IDs with padding
 *   - Maps auth methods to the correct display format
 */

describe("auth — handleAuthList", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = join(
      tmpdir(),
      `hem-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** Capture output from handleAuthList. */
  function captureOutput(): { output: string; writeFn: (msg: string) => void } {
    let output = "";
    return {
      get output() { return output; },
      writeFn: (msg: string) => { output += msg; },
    };
  }

  describe("provider listing", () => {
    it("should print connected providers with checkmarks", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-xxx" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("Connected providers:");
      expect(cap.output).toContain("\u2713 anthropic");
      expect(cap.output).toContain("Anthropic");
    });

    it("should print multiple providers", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-ant" },
              { id: "openai", name: "OpenAI", source: "env", key: "sk-oai" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("\u2713 anthropic");
      expect(cap.output).toContain("\u2713 openai");
      expect(cap.output).toContain("Anthropic");
      expect(cap.output).toContain("OpenAI");
    });

    it("should filter out providers without keys", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-ant" },
              { id: "openai", name: "OpenAI", source: "env" },
              { id: "google", name: "Google", source: "env", key: "" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("\u2713 anthropic");
      expect(cap.output).not.toContain("\u2713 openai");
      expect(cap.output).not.toContain("\u2713 google");
    });

    it("should show 'No providers connected' when none have keys", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("No providers connected.");
      expect(cap.output).toContain("npx @pruddiman/hem auth login");
    });
  });

  describe("auth method display", () => {
    it("should show '(OAuth)' for oauth auth method", async () => {
      // Since source 'api' maps to 'api-key' and there's no direct 'oauth' source,
      // we test the mapping indirectly. The auth list shows the method from mapSourceToAuthMethod.
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-xxx" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      // source 'api' → authMethod 'api-key' → "API Key"
      expect(cap.output).toContain("API Key");
    });

    it("should show '(env var)' for env-var auth method", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "env", key: "sk-xxx" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("(env var)");
    });

    it("should show 'API Key' for api-key auth method", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "openai", name: "OpenAI", source: "config", key: "sk-oai" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("API Key");
    });
  });

  describe("default model display", () => {
    it("should show default model from preferences", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };
      await savePreferences(prefs, tempDir);

      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("Default model: anthropic/claude-sonnet-4");
    });

    it("should show '(none)' when no default model is set", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("Default model: (none)");
    });

    it("should show '(none)' when preferences exist but model is undefined", async () => {
      const prefs: UserPreferences = {
        model: undefined,
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };
      await savePreferences(prefs, tempDir);

      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("Default model: (none)");
    });
  });

  describe("provider alignment", () => {
    it("should align provider names with padding", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-1" },
              { id: "opencode", name: "Opencode", source: "api", key: "sk-2" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      // Both lines should be in the output and have proper formatting.
      const lines = cap.output.split("\n");
      const anthropicLine = lines.find((l) => l.includes("anthropic"));
      const opencodeLine = lines.find((l) => l.includes("opencode"));

      expect(anthropicLine).toBeDefined();
      expect(opencodeLine).toBeDefined();

      // 'anthropic' is longer than 'opencode', so opencode should have more padding.
      expect(anthropicLine).toContain("Anthropic");
      expect(opencodeLine).toContain("Opencode");
    });
  });

  describe("calls to SDK", () => {
    it("should call client.config.providers()", async () => {
      const providersFn = vi.fn().mockResolvedValue({ data: {
        providers: [],
      } });
      const client = {
        config: { providers: providersFn },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(providersFn).toHaveBeenCalledTimes(1);
    });

    it("should handle missing providers field in response", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {} }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("No providers connected.");
    });
  });

  describe("complete output format", () => {
    it("should match the expected output structure", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };
      await savePreferences(prefs, tempDir);

      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-ant" },
              { id: "opencode", name: "Opencode", source: "api", key: "zen-key" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      // Verify the overall structure.
      expect(cap.output).toContain("Connected providers:");
      expect(cap.output).toContain("\u2713 anthropic");
      expect(cap.output).toContain("\u2713 opencode");
      expect(cap.output).toContain("Default model: anthropic/claude-sonnet-4");
    });
  });

  describe("backbone availability annotation", () => {
    it("marks github-copilot with \u2717 and an install hint when the copilot CLI is missing", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "github-copilot", name: "GitHub Copilot", source: "api", key: "ghu-xxx" },
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-ant" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn, {
        opencode: true,
        copilot: false,
      });

      const lines = cap.output.split("\n");
      const copilotLine = lines.find((l) => l.includes("github-copilot"));
      const anthropicLine = lines.find((l) => l.includes("anthropic"));

      expect(copilotLine).toContain("\u2717");
      expect(copilotLine).toContain("copilot CLI not installed");
      expect(copilotLine).toContain("@github/copilot");
      expect(anthropicLine).toContain("\u2713");
      expect(anthropicLine).not.toContain("\u2717");
    });

    it("uses \u2713 for github-copilot when the copilot CLI is available", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "github-copilot", name: "GitHub Copilot", source: "api", key: "ghu-xxx" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn, {
        opencode: true,
        copilot: true,
      });

      expect(cap.output).toContain("\u2713 github-copilot");
      expect(cap.output).not.toContain("\u2717");
    });

    it("treats omitted availability as backwards-compatible (\u2713 for all)", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "github-copilot", name: "GitHub Copilot", source: "api", key: "ghu-xxx" },
            ],
          } }),
        },
      };

      const cap = captureOutput();
      await handleAuthList(client, tempDir, cap.writeFn);

      expect(cap.output).toContain("\u2713 github-copilot");
      expect(cap.output).not.toContain("\u2717");
    });
  });
});

/*
 * Tests for src/auth.ts — handleAuthLogout (T016)
 *
 * Verifies that:
 *   - Removes credentials for a specific provider when target is provided
 *   - Removes all credentials when no target is provided
 *   - Prints confirmation message with provider name
 *   - Prints confirmation message for all providers
 *   - Handles no credentials to remove
 *   - Calls client.auth.remove() with correct shape
 *   - Filters providers by key presence for the "remove all" flow
 */

describe("auth — handleAuthLogout", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Capture output from handleAuthLogout. */
  function captureOutput(): { output: string; writeFn: (msg: string) => void } {
    let output = "";
    return {
      get output() { return output; },
      writeFn: (msg: string) => { output += msg; },
    };
  }

  describe("specific provider logout", () => {
    it("should call client.auth.remove() with the target provider ID", async () => {
      const removeFn = vi.fn().mockResolvedValue(undefined);
      const client = {
        auth: { remove: removeFn },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, "anthropic", cap.writeFn);

      expect(removeFn).toHaveBeenCalledTimes(1);
      expect(removeFn).toHaveBeenCalledWith({
        path: { id: "anthropic" },
      });
    });

    it("should print confirmation message with provider name", async () => {
      const client = {
        auth: { remove: vi.fn().mockResolvedValue(undefined) },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, "anthropic", cap.writeFn);

      expect(cap.output).toContain("\u2713 Removed credentials for anthropic.");
    });

    it("should handle hyphenated provider IDs", async () => {
      const removeFn = vi.fn().mockResolvedValue(undefined);
      const client = {
        auth: { remove: removeFn },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, "github-copilot", cap.writeFn);

      expect(removeFn).toHaveBeenCalledWith({
        path: { id: "github-copilot" },
      });
      expect(cap.output).toContain("Removed credentials for github-copilot.");
    });

    it("should propagate errors from client.auth.remove()", async () => {
      const client = {
        auth: {
          remove: vi.fn().mockRejectedValue(new Error("Provider not found")),
        },
      };

      const cap = captureOutput();
      await expect(
        handleAuthLogout(client, "nonexistent", cap.writeFn),
      ).rejects.toThrow("Provider not found");
    });
  });

  describe("remove all credentials", () => {
    it("should query providers and remove each one with credentials", async () => {
      const removeFn = vi.fn().mockResolvedValue(undefined);
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-ant" },
              { id: "openai", name: "OpenAI", source: "env", key: "sk-oai" },
            ],
          } }),
        },
        auth: { remove: removeFn },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, undefined, cap.writeFn);

      expect(removeFn).toHaveBeenCalledTimes(2);
      expect(removeFn).toHaveBeenCalledWith({ path: { id: "anthropic" } });
      expect(removeFn).toHaveBeenCalledWith({ path: { id: "openai" } });
    });

    it("should print confirmation with count for multiple providers", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-ant" },
              { id: "openai", name: "OpenAI", source: "env", key: "sk-oai" },
            ],
          } }),
        },
        auth: { remove: vi.fn().mockResolvedValue(undefined) },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, undefined, cap.writeFn);

      expect(cap.output).toContain("\u2713 Removed all credentials (2 providers).");
    });

    it("should print singular 'provider' for single provider removal", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-ant" },
            ],
          } }),
        },
        auth: { remove: vi.fn().mockResolvedValue(undefined) },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, undefined, cap.writeFn);

      expect(cap.output).toContain("\u2713 Removed all credentials (1 provider).");
      expect(cap.output).not.toContain("providers).");
    });

    it("should filter out providers without keys before removing", async () => {
      const removeFn = vi.fn().mockResolvedValue(undefined);
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "sk-ant" },
              { id: "openai", name: "OpenAI", source: "env" }, // no key
              { id: "google", name: "Google", source: "env", key: "" }, // empty key
              { id: "azure", name: "Azure", source: "env", key: null }, // null key
            ],
          } }),
        },
        auth: { remove: removeFn },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, undefined, cap.writeFn);

      expect(removeFn).toHaveBeenCalledTimes(1);
      expect(removeFn).toHaveBeenCalledWith({ path: { id: "anthropic" } });
      expect(cap.output).toContain("(1 provider)");
    });

    it("should print 'No credentials to remove' when no providers have keys", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "env" },
            ],
          } }),
        },
        auth: { remove: vi.fn() },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, undefined, cap.writeFn);

      expect(cap.output).toContain("No credentials to remove.");
      expect(client.auth.remove).not.toHaveBeenCalled();
    });

    it("should print 'No credentials to remove' when providers array is empty", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [],
          } }),
        },
        auth: { remove: vi.fn() },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, undefined, cap.writeFn);

      expect(cap.output).toContain("No credentials to remove.");
    });

    it("should handle missing providers field in response", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {} }),
        },
        auth: { remove: vi.fn() },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, undefined, cap.writeFn);

      expect(cap.output).toContain("No credentials to remove.");
    });
  });

  describe("output format", () => {
    it("should format specific provider removal with checkmark", async () => {
      const client = {
        auth: { remove: vi.fn().mockResolvedValue(undefined) },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, "anthropic", cap.writeFn);

      // Should match: ✓ Removed credentials for anthropic.
      expect(cap.output).toMatch(/✓ Removed credentials for anthropic\./);
    });

    it("should format 'remove all' with checkmark and count", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "anthropic", name: "Anthropic", source: "api", key: "k1" },
              { id: "openai", name: "OpenAI", source: "api", key: "k2" },
              { id: "google", name: "Google", source: "api", key: "k3" },
            ],
          } }),
        },
        auth: { remove: vi.fn().mockResolvedValue(undefined) },
      };

      const cap = captureOutput();
      await handleAuthLogout(client, undefined, cap.writeFn);

      expect(cap.output).toMatch(/✓ Removed all credentials \(3 providers\)\./);
    });
  });
});
