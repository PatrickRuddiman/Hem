import { describe, it, expect, vi } from "vitest";
import {
  validateStoredModel,
  INVALID_MODEL_WARNING,
} from "../../../src/auth.js";
import type { UserPreferences } from "../../../src/types.js";

/*
 * Tests for src/auth.ts — validateStoredModel (T045)
 *
 * Verifies that:
 *   - Returns true when stored model has a valid provider and model ID
 *   - Returns false when stored provider is not in the providers list
 *   - Returns true when model is "default" (always valid)
 *   - Returns true when provider exists but has no models map
 *   - Returns true when provider exists but models map is empty
 *   - Returns false when provider exists but model ID is not in models map
 *   - Returns true when preferences have no stored model (nothing to validate)
 *   - Calls client.config.providers() exactly once
 *   - Handles SDK response with missing providers field
 *   - INVALID_MODEL_WARNING constant contains expected format
 */

describe("auth — validateStoredModel", () => {
  /** Helper to create a mock SDK client with specific providers. */
  function createMockClient(providers: any[] = []) {
    return {
      config: {
        providers: vi.fn().mockResolvedValue({ data: {
          providers,
        } }),
      },
    };
  }

  // ── INVALID_MODEL_WARNING constant ──────────────────────────────────

  describe("INVALID_MODEL_WARNING constant", () => {
    it("should contain the provider/model placeholder format", () => {
      expect(INVALID_MODEL_WARNING).toContain("{providerID}/{modelID}");
    });

    it("should contain the fallback suggestion", () => {
      expect(INVALID_MODEL_WARNING).toContain("npx @pruddiman/hem");
      expect(INVALID_MODEL_WARNING).toContain("without --model");
    });

    it("should mention the model is no longer available", () => {
      expect(INVALID_MODEL_WARNING).toContain("no longer available");
    });
  });

  // ── Valid model scenarios ──────────────────────────────────────────

  describe("valid model scenarios", () => {
    it("should return true when provider and model are both available", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          key: "sk-xxx",
          models: {
            "claude-sonnet-4": { id: "claude-sonnet-4" },
            "claude-opus-4": { id: "claude-opus-4" },
          },
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(true);
    });

    it("should return true when model is 'default' (always valid)", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          key: "sk-xxx",
          models: {
            "claude-sonnet-4": { id: "claude-sonnet-4" },
          },
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "default" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(true);
    });

    it("should return true when provider exists but has no models map", async () => {
      const client = createMockClient([
        {
          id: "opencode",
          name: "Opencode",
          key: "zen-xxx",
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(true);
    });

    it("should return true when provider exists but models map is empty", async () => {
      const client = createMockClient([
        {
          id: "opencode",
          name: "Opencode",
          key: "zen-xxx",
          models: {},
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(true);
    });

    it("should return true when preferences have no stored model", async () => {
      const client = createMockClient([]);

      const prefs: UserPreferences = {
        model: undefined,
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(true);
    });
  });

  // ── Invalid model scenarios ────────────────────────────────────────

  describe("invalid model scenarios", () => {
    it("should return false when provider is not in the providers list", async () => {
      const client = createMockClient([
        {
          id: "openai",
          name: "OpenAI",
          key: "sk-oai",
          models: { "gpt-5": {} },
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(false);
    });

    it("should return false when provider exists but model is not in models map", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          key: "sk-ant",
          models: {
            "claude-opus-4": { id: "claude-opus-4" },
            "claude-haiku-4": { id: "claude-haiku-4" },
          },
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "some-removed-model" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(false);
    });

    it("should return false when providers list is empty", async () => {
      const client = createMockClient([]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(false);
    });
  });

  // ── SDK interaction ────────────────────────────────────────────────

  describe("SDK interaction", () => {
    it("should call client.config.providers() exactly once", async () => {
      const client = createMockClient([
        { id: "anthropic", name: "Anthropic", key: "sk-xxx" },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await validateStoredModel(client, prefs);
      expect(client.config.providers).toHaveBeenCalledTimes(1);
    });

    it("should not call client.config.providers() when no model is stored", async () => {
      const client = createMockClient([]);

      const prefs: UserPreferences = {
        model: undefined,
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await validateStoredModel(client, prefs);
      expect(client.config.providers).not.toHaveBeenCalled();
    });

    it("should handle SDK response with missing providers field", async () => {
      const client = {
        config: {
          providers: vi.fn().mockResolvedValue({ data: {} }),
        },
      };

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(false);
    });

    it("should propagate SDK errors", async () => {
      const client = {
        config: {
          providers: vi.fn().mockRejectedValue(new Error("SDK error")),
        },
      };

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await expect(validateStoredModel(client, prefs)).rejects.toThrow("SDK error");
    });
  });

  // ── OpenCode meta-provider with encoded sub-provider modelID ──────

  describe("opencode meta-provider with encoded modelID", () => {
    it("returns true when sub-provider and model are both available", async () => {
      const client = createMockClient([
        {
          id: "github-copilot",
          name: "GitHub Copilot",
          models: { "opus-4.6": { name: "opus-4.6" } },
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "github-copilot/opus-4.6" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(true);
    });

    it("returns false when sub-provider is not found", async () => {
      const client = createMockClient([
        { id: "anthropic", name: "Anthropic", models: { "claude-sonnet-4": {} } },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "github-copilot/opus-4.6" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(false);
    });

    it("returns false when model is not in sub-provider models map", async () => {
      const client = createMockClient([
        {
          id: "github-copilot",
          name: "GitHub Copilot",
          models: { "gpt-4o": {} },
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "github-copilot/opus-4.6" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(false);
    });

    it("returns true when sub-provider has no models map", async () => {
      const client = createMockClient([
        { id: "github-copilot", name: "GitHub Copilot" },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "github-copilot/opus-4.6" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(true);
    });

    it("returns true when sub-provider has an empty models map", async () => {
      const client = createMockClient([
        { id: "github-copilot", name: "GitHub Copilot", models: {} },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "github-copilot/opus-4.6" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(true);
    });
  });

  // ── Open-fallback observability ────────────────────────────────────

  describe("onUnverified observability", () => {
    it("invokes onUnverified when a top-level provider has no models map", async () => {
      const onUnverified = vi.fn();
      const client = createMockClient([
        { id: "custom", name: "Custom", key: "k" },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "custom", modelID: "any-model" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs, onUnverified);

      expect(result).toBe(true);
      expect(onUnverified).toHaveBeenCalledTimes(1);
      const msg = onUnverified.mock.calls[0]![0] as string;
      expect(msg).toContain("custom");
      expect(msg).toContain("any-model");
      expect(msg).toContain("without verification");
    });

    it("invokes onUnverified when a sub-provider has no models map", async () => {
      const onUnverified = vi.fn();
      const client = createMockClient([
        { id: "github-copilot", name: "GitHub Copilot" },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "github-copilot/opus-4.6" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs, onUnverified);

      expect(result).toBe(true);
      expect(onUnverified).toHaveBeenCalledTimes(1);
      expect(onUnverified.mock.calls[0]![0]).toContain("github-copilot");
    });

    it("does NOT invoke onUnverified when the model is found in the models map", async () => {
      const onUnverified = vi.fn();
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          key: "k",
          models: { "claude-sonnet-4": { name: "Claude Sonnet 4" } },
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs, onUnverified);

      expect(result).toBe(true);
      expect(onUnverified).not.toHaveBeenCalled();
    });

    it("does NOT invoke onUnverified when the provider is not found", async () => {
      const onUnverified = vi.fn();
      const client = createMockClient([
        { id: "openai", name: "OpenAI" },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs, onUnverified);

      expect(result).toBe(false);
      expect(onUnverified).not.toHaveBeenCalled();
    });
  });

  // ── Edge cases ─────────────────────────────────────────────────────

  describe("edge cases", () => {
    it("should match provider ID exactly (case-sensitive)", async () => {
      const client = createMockClient([
        { id: "Anthropic", name: "Anthropic", key: "sk-xxx" },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(false);
    });

    it("should handle provider with models as non-object value", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          key: "sk-xxx",
          models: "not-an-object",
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      // models is not an object, so we can't verify model ID — assume valid.
      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(true);
    });

    it("should handle multiple providers and find the correct one", async () => {
      const client = createMockClient([
        {
          id: "openai",
          name: "OpenAI",
          key: "sk-oai",
          models: { "gpt-5": {} },
        },
        {
          id: "anthropic",
          name: "Anthropic",
          key: "sk-ant",
          models: {
            "claude-sonnet-4": { id: "claude-sonnet-4" },
          },
        },
      ]);

      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      const result = await validateStoredModel(client, prefs);
      expect(result).toBe(true);
    });
  });
});
