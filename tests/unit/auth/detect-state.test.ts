import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadPreferences,
  savePreferences,
  detectAuthState,
} from "../../../src/auth.js";
import type { UserPreferences } from "../../../src/types.js";

/*
 * Tests for src/auth.ts — detectAuthState (T009)
 *
 * Verifies that:
 *   - Returns isFirstRun=true when no preferences and no credentials
 *   - Returns isFirstRun=false when preferences exist
 *   - Returns isFirstRun=false when credentials exist (even without preferences)
 *   - Maps connected providers correctly from SDK response
 *   - Maps provider source to authMethod correctly
 *   - Sets hasCredentials based on providers with keys
 *   - Resolves activeModel from preferences
 *   - Handles empty provider list
 *   - Filters out providers without keys
 *   - Handles providers with null/empty keys
 */

describe("auth — detectAuthState", () => {
  /** Unique temp directory for each test to avoid cross-contamination. */
  let tempDir: string;

  /** Helper to create a mock SDK client. */
  function createMockClient(providers: any[] = []) {
    return {
      config: {
        providers: async () => ({ data: {
          providers,
          default: {},
        } }),
      },
    };
  }

  beforeEach(async () => {
    tempDir = join(
      tmpdir(),
      `hem-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  // ── First-run detection ─────────────────────────────────────────────

  describe("first-run detection", () => {
    it("should return isFirstRun=true when no preferences and no credentials", async () => {
      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      expect(state.isFirstRun).toBe(true);
      expect(state.hasCredentials).toBe(false);
      expect(state.connectedProviders).toEqual([]);
      expect(state.activeModel).toBeUndefined();
    });

    it("should return isFirstRun=false when preferences exist", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: "2026-02-16T12:00:00Z",
      };
      await savePreferences(prefs, tempDir);

      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      expect(state.isFirstRun).toBe(false);
    });

    it("should return isFirstRun=false when credentials exist but no preferences", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          source: "env",
          key: "sk-ant-xxx",
          env: ["ANTHROPIC_API_KEY"],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.isFirstRun).toBe(false);
      expect(state.hasCredentials).toBe(true);
    });

    it("should return isFirstRun=false when both preferences and credentials exist", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };
      await savePreferences(prefs, tempDir);

      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          source: "api",
          key: "sk-ant-xxx",
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.isFirstRun).toBe(false);
      expect(state.hasCredentials).toBe(true);
    });
  });

  // ── Provider mapping ────────────────────────────────────────────────

  describe("provider mapping", () => {
    it("should map SDK providers to ConnectedProvider[]", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          source: "env",
          key: "sk-ant-xxx",
          env: ["ANTHROPIC_API_KEY"],
          options: {},
          models: {},
        },
        {
          id: "openai",
          name: "OpenAI",
          source: "api",
          key: "sk-oai-xxx",
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders).toHaveLength(2);
      expect(state.connectedProviders[0]).toEqual({
        id: "anthropic",
        name: "Anthropic",
        authMethod: "env-var",
      });
      expect(state.connectedProviders[1]).toEqual({
        id: "openai",
        name: "OpenAI",
        authMethod: "api-key",
      });
    });

    it("should map source 'env' to authMethod 'env-var'", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          source: "env",
          key: "sk-xxx",
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders[0]!.authMethod).toBe("env-var");
    });

    it("should map source 'api' to authMethod 'api-key'", async () => {
      const client = createMockClient([
        {
          id: "openai",
          name: "OpenAI",
          source: "api",
          key: "sk-xxx",
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders[0]!.authMethod).toBe("api-key");
    });

    it("should map source 'config' to authMethod 'api-key'", async () => {
      const client = createMockClient([
        {
          id: "openai",
          name: "OpenAI",
          source: "config",
          key: "sk-xxx",
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders[0]!.authMethod).toBe("api-key");
    });

    it("should map source 'custom' to authMethod 'oauth'", async () => {
      const client = createMockClient([
        {
          id: "custom-provider",
          name: "Custom",
          source: "custom",
          key: "sk-xxx",
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders[0]!.authMethod).toBe("oauth");
    });

    it("should default to 'env-var' when source is missing", async () => {
      const client = createMockClient([
        {
          id: "unknown",
          name: "Unknown",
          key: "sk-xxx",
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders[0]!.authMethod).toBe("env-var");
    });

    it("should default to 'env-var' AND warn when source is an unrecognized value", async () => {
      const client = createMockClient([
        {
          id: "weird",
          name: "Weird",
          source: "future-source-value",
          key: "sk-xxx",
          env: [],
          options: {},
          models: {},
        },
      ]);

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      let warnCalls: unknown[][] = [];
      try {
        const state = await detectAuthState(client, tempDir);
        expect(state.connectedProviders[0]!.authMethod).toBe("env-var");
      } finally {
        warnCalls = warnSpy.mock.calls.map((c) => [...c]);
        warnSpy.mockRestore();
      }

      const warnings = warnCalls
        .map((c) => String(c[0]))
        .filter((s) => s.includes("Unknown SDK provider source"));
      expect(warnings.length).toBeGreaterThan(0);
      expect(warnings[0]).toContain("future-source-value");
    });
  });

  // ── Credential filtering ───────────────────────────────────────────

  describe("credential filtering", () => {
    it("should filter out providers without a key", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          source: "env",
          // No key field
          env: ["ANTHROPIC_API_KEY"],
          options: {},
          models: {},
        },
        {
          id: "openai",
          name: "OpenAI",
          source: "api",
          key: "sk-oai-xxx",
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders).toHaveLength(1);
      expect(state.connectedProviders[0]!.id).toBe("openai");
      expect(state.hasCredentials).toBe(true);
    });

    it("should filter out providers with null key", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          source: "env",
          key: null,
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders).toHaveLength(0);
      expect(state.hasCredentials).toBe(false);
    });

    it("should filter out providers with empty string key", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          source: "env",
          key: "",
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders).toHaveLength(0);
      expect(state.hasCredentials).toBe(false);
    });

    it("should return hasCredentials=false when all providers lack keys", async () => {
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          source: "env",
          env: ["ANTHROPIC_API_KEY"],
          options: {},
          models: {},
        },
        {
          id: "openai",
          name: "OpenAI",
          source: "env",
          key: "",
          env: ["OPENAI_API_KEY"],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.hasCredentials).toBe(false);
      expect(state.connectedProviders).toHaveLength(0);
    });
  });

  // ── Active model resolution ─────────────────────────────────────────

  describe("active model resolution", () => {
    it("should resolve activeModel from preferences", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: "2026-02-16T12:00:00Z",
      };
      await savePreferences(prefs, tempDir);

      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      expect(state.activeModel).toEqual({
        providerID: "opencode",
        modelID: "gpt-5-nano",
      });
    });

    it("should return undefined activeModel when no preferences exist", async () => {
      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      expect(state.activeModel).toBeUndefined();
    });

    it("should return undefined activeModel when preferences have no model", async () => {
      const prefs: UserPreferences = {
        model: undefined,
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };
      await savePreferences(prefs, tempDir);

      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      expect(state.activeModel).toBeUndefined();
    });
  });

  // ── Edge cases ──────────────────────────────────────────────────────

  describe("edge cases", () => {
    it("should handle empty providers array from SDK", async () => {
      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders).toEqual([]);
      expect(state.hasCredentials).toBe(false);
    });

    it("should handle SDK response with missing providers field", async () => {
      const client = {
        config: {
          providers: async () => ({ data: {
            default: {},
          } }),
        },
      };
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders).toEqual([]);
      expect(state.hasCredentials).toBe(false);
      expect(state.isFirstRun).toBe(true);
    });

    it("should return a complete AuthState object shape", async () => {
      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      // Verify all AuthState fields are present.
      expect(state).toHaveProperty("hasCredentials");
      expect(state).toHaveProperty("connectedProviders");
      expect(state).toHaveProperty("activeModel");
      expect(state).toHaveProperty("isFirstRun");
    });
  });

  // ── Copilot env-var detection ──────────────────────────────────────

  describe("copilot env-var detection", () => {
    const COPILOT_VARS = [
      "COPILOT_GITHUB_TOKEN",
      "GH_TOKEN",
      "GITHUB_TOKEN",
    ] as const;

    /** Saved original env values. */
    let savedEnv: Record<string, string | undefined>;

    beforeEach(() => {
      savedEnv = {};
      for (const key of COPILOT_VARS) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
      }
    });

    afterEach(() => {
      for (const key of COPILOT_VARS) {
        if (savedEnv[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = savedEnv[key];
        }
      }
    });

    it("should include github-copilot provider when COPILOT_GITHUB_TOKEN is set", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test123";
      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      const copilot = state.connectedProviders.find(
        (p) => p.id === "github-copilot",
      );
      expect(copilot).toEqual({
        id: "github-copilot",
        name: "GitHub Copilot",
        authMethod: "env-var",
      });
      expect(state.hasCredentials).toBe(true);
    });

    it("should include github-copilot provider when GH_TOKEN is set", async () => {
      process.env.GH_TOKEN = "ghp_test456";
      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      const copilot = state.connectedProviders.find(
        (p) => p.id === "github-copilot",
      );
      expect(copilot).toBeDefined();
      expect(copilot!.id).toBe("github-copilot");
      expect(state.hasCredentials).toBe(true);
    });

    it("should include github-copilot provider when GITHUB_TOKEN is set", async () => {
      process.env.GITHUB_TOKEN = "ghp_test789";
      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      const copilot = state.connectedProviders.find(
        (p) => p.id === "github-copilot",
      );
      expect(copilot).toBeDefined();
      expect(copilot!.id).toBe("github-copilot");
      expect(state.hasCredentials).toBe(true);
    });

    it("should not include github-copilot when no copilot env vars are set", async () => {
      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      const copilot = state.connectedProviders.find(
        (p) => p.id === "github-copilot",
      );
      expect(copilot).toBeUndefined();
    });

    it("should not duplicate github-copilot if SDK already provides it", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_test_dup";
      const client = createMockClient([
        {
          id: "github-copilot",
          name: "GitHub Copilot (SDK)",
          source: "custom",
          key: "sdk-key",
          env: [],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      const copilotEntries = state.connectedProviders.filter(
        (p) => p.id === "github-copilot",
      );
      expect(copilotEntries).toHaveLength(1);
      // Should keep the SDK entry, not the env-var one.
      expect(copilotEntries[0]!.name).toBe("GitHub Copilot (SDK)");
    });

    it("should not treat empty env var as valid copilot token", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "";
      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      const copilot = state.connectedProviders.find(
        (p) => p.id === "github-copilot",
      );
      expect(copilot).toBeUndefined();
      expect(state.hasCredentials).toBe(false);
    });

    it("should set isFirstRun=false when copilot env var provides credentials", async () => {
      process.env.GH_TOKEN = "ghp_firstrun";
      const client = createMockClient([]);
      const state = await detectAuthState(client, tempDir);

      expect(state.isFirstRun).toBe(false);
      expect(state.hasCredentials).toBe(true);
    });

    it("should include copilot alongside other SDK providers", async () => {
      process.env.COPILOT_GITHUB_TOKEN = "ghp_mixed";
      const client = createMockClient([
        {
          id: "anthropic",
          name: "Anthropic",
          source: "env",
          key: "sk-ant-xxx",
          env: ["ANTHROPIC_API_KEY"],
          options: {},
          models: {},
        },
      ]);
      const state = await detectAuthState(client, tempDir);

      expect(state.connectedProviders).toHaveLength(2);
      expect(state.connectedProviders[0]!.id).toBe("anthropic");
      expect(state.connectedProviders[1]!.id).toBe("github-copilot");
      expect(state.hasCredentials).toBe(true);
    });
  });
});
