import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadPreferences,
  savePreferences,
  detectAuthState,
  injectApiKey,
  CONFIG_DIR,
  PREFERENCES_PATH,
} from "../../src/auth.js";
import type { UserPreferences } from "../../src/types.js";

/*
 * Tests for src/auth.ts — Preferences I/O (T008)
 *
 * Verifies that:
 *   - loadPreferences() returns null when no file exists
 *   - loadPreferences() returns null on malformed JSON
 *   - loadPreferences() returns valid UserPreferences when file exists
 *   - loadPreferences() auto-creates the config directory
 *   - savePreferences() writes formatted JSON with trailing newline
 *   - savePreferences() auto-creates the config directory
 *   - Round-trip: save then load returns identical data
 *   - CONFIG_DIR and PREFERENCES_PATH point to ~/.config/docgen-ai
 */

describe("auth — preferences I/O", () => {
  /** Unique temp directory for each test to avoid cross-contamination. */
  let tempDir: string;

  beforeEach(async () => {
    // Create a unique temp directory per test.
    tempDir = join(
      tmpdir(),
      `docgen-ai-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
  });

  afterEach(async () => {
    // Clean up the temp directory.
    await rm(tempDir, { recursive: true, force: true });
  });

  // ── Constants ────────────────────────────────────────────────────────

  describe("constants", () => {
    it("should set CONFIG_DIR to ~/.config/docgen-ai", () => {
      expect(CONFIG_DIR).toContain(".config");
      expect(CONFIG_DIR).toContain("docgen-ai");
    });

    it("should set PREFERENCES_PATH to preferences.json inside CONFIG_DIR", () => {
      expect(PREFERENCES_PATH).toBe(join(CONFIG_DIR, "preferences.json"));
    });
  });

  // ── loadPreferences ──────────────────────────────────────────────────

  describe("loadPreferences", () => {
    it("should return null when the file does not exist", async () => {
      const result = await loadPreferences(tempDir);
      expect(result).toBeNull();
    });

    it("should auto-create the config directory if missing", async () => {
      const nestedDir = join(tempDir, "nested", "deep");
      await loadPreferences(nestedDir);

      // Verify the directory was created (readFile would fail if not).
      const { stat } = await import("node:fs/promises");
      const stats = await stat(nestedDir);
      expect(stats.isDirectory()).toBe(true);
    });

    it("should return null on malformed JSON", async () => {
      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        join(tempDir, "preferences.json"),
        "this is not valid json {{{",
        "utf-8",
      );

      const result = await loadPreferences(tempDir);
      expect(result).toBeNull();
    });

    it("should return null on empty file", async () => {
      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(join(tempDir, "preferences.json"), "", "utf-8");

      const result = await loadPreferences(tempDir);
      expect(result).toBeNull();
    });

    it("should return valid UserPreferences when file exists", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: "2026-02-16T12:00:00Z",
      };

      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        join(tempDir, "preferences.json"),
        JSON.stringify(prefs),
        "utf-8",
      );

      const result = await loadPreferences(tempDir);
      expect(result).toEqual(prefs);
    });

    it("should return preferences with undefined optional fields", async () => {
      const prefs: UserPreferences = {
        model: undefined,
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        join(tempDir, "preferences.json"),
        JSON.stringify(prefs),
        "utf-8",
      );

      const result = await loadPreferences(tempDir);
      expect(result).not.toBeNull();
      expect(result!.agreedToFreeModelTerms).toBe(false);
    });
  });

  // ── savePreferences ──────────────────────────────────────────────────

  describe("savePreferences", () => {
    it("should write formatted JSON with 2-space indent", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await savePreferences(prefs, tempDir);

      const raw = await readFile(
        join(tempDir, "preferences.json"),
        "utf-8",
      );
      // Verify it's formatted (contains newlines and indentation).
      expect(raw).toContain("\n");
      expect(raw).toContain("  ");
      // Verify it ends with a trailing newline.
      expect(raw.endsWith("\n")).toBe(true);
    });

    it("should auto-create the config directory if missing", async () => {
      const nestedDir = join(tempDir, "new", "nested", "dir");
      const prefs: UserPreferences = {
        model: undefined,
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await savePreferences(prefs, nestedDir);

      // File should now exist.
      const raw = await readFile(
        join(nestedDir, "preferences.json"),
        "utf-8",
      );
      expect(raw).toBeTruthy();
    });

    it("should overwrite existing preferences", async () => {
      const prefs1: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: "2026-01-01T00:00:00Z",
      };
      const prefs2: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: "2026-02-16T12:00:00Z",
      };

      await savePreferences(prefs1, tempDir);
      await savePreferences(prefs2, tempDir);

      const raw = await readFile(
        join(tempDir, "preferences.json"),
        "utf-8",
      );
      const loaded = JSON.parse(raw);
      expect(loaded.model.providerID).toBe("anthropic");
      expect(loaded.model.modelID).toBe("claude-sonnet-4");
    });
  });

  // ── Round-trip ───────────────────────────────────────────────────────

  describe("round-trip", () => {
    it("should save and load identical preferences", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: "2026-02-16T12:00:00Z",
      };

      await savePreferences(prefs, tempDir);
      const loaded = await loadPreferences(tempDir);

      expect(loaded).toEqual(prefs);
    });

    it("should round-trip preferences with no model", async () => {
      const prefs: UserPreferences = {
        model: undefined,
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await savePreferences(prefs, tempDir);
      const loaded = await loadPreferences(tempDir);

      // Note: JSON.parse converts undefined values to absent keys,
      // so we check the meaningful fields explicitly.
      expect(loaded).not.toBeNull();
      expect(loaded!.agreedToFreeModelTerms).toBe(false);
    });

    it("should handle multiple save/load cycles", async () => {
      const prefs1: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: "2026-01-01T00:00:00Z",
      };
      const prefs2: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: "2026-02-16T12:00:00Z",
      };

      await savePreferences(prefs1, tempDir);
      const loaded1 = await loadPreferences(tempDir);
      expect(loaded1).toEqual(prefs1);

      await savePreferences(prefs2, tempDir);
      const loaded2 = await loadPreferences(tempDir);
      expect(loaded2).toEqual(prefs2);
    });
  });
});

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
        providers: async () => ({
          providers,
          default: {},
        }),
      },
    };
  }

  beforeEach(async () => {
    tempDir = join(
      tmpdir(),
      `docgen-ai-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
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

    it("should map source 'custom' to authMethod 'env-var'", async () => {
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

      expect(state.connectedProviders[0]!.authMethod).toBe("env-var");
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
          providers: async () => ({
            default: {},
          }),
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
});

/*
 * Tests for src/auth.ts — injectApiKey (T011)
 *
 * Verifies that:
 *   - Correctly parses provider ID from "provider/model" format
 *   - Calls client.auth.set() with the correct path and body
 *   - Handles multi-segment model names (provider/org/model)
 *   - Throws on invalid model format (no slash)
 *   - Throws on model string starting with "/" (empty provider)
 *   - Propagates SDK errors from client.auth.set()
 */

describe("auth — injectApiKey", () => {
  /** Helper to create a mock SDK client with an auth.set spy. */
  function createMockClient() {
    const setFn = { calls: [] as any[] };
    return {
      client: {
        auth: {
          set: async (args: any) => {
            setFn.calls.push(args);
          },
        },
      },
      setFn,
    };
  }

  // ── Provider ID parsing ─────────────────────────────────────────────

  describe("provider ID parsing", () => {
    it("should extract provider ID from 'provider/model' format", async () => {
      const { client, setFn } = createMockClient();
      await injectApiKey(client, "anthropic/claude-sonnet-4", "sk-ant-xxx");

      expect(setFn.calls).toHaveLength(1);
      expect(setFn.calls[0].path.id).toBe("anthropic");
    });

    it("should handle provider with hyphenated name", async () => {
      const { client, setFn } = createMockClient();
      await injectApiKey(
        client,
        "github-copilot/gpt-4o",
        "ghp-xxx",
      );

      expect(setFn.calls[0].path.id).toBe("github-copilot");
    });

    it("should use only the part before the first slash as provider ID", async () => {
      const { client, setFn } = createMockClient();
      await injectApiKey(
        client,
        "openai/o3-mini/latest",
        "sk-oai-xxx",
      );

      expect(setFn.calls[0].path.id).toBe("openai");
    });

    it("should handle single-character provider ID", async () => {
      const { client, setFn } = createMockClient();
      await injectApiKey(client, "x/model-name", "key-123");

      expect(setFn.calls[0].path.id).toBe("x");
    });
  });

  // ── client.auth.set() call shape ───────────────────────────────────

  describe("client.auth.set() call shape", () => {
    it("should pass the correct body with type 'api' and the provided key", async () => {
      const { client, setFn } = createMockClient();
      await injectApiKey(client, "anthropic/claude-sonnet-4", "sk-ant-xxx");

      expect(setFn.calls[0].body).toEqual({
        type: "api",
        key: "sk-ant-xxx",
      });
    });

    it("should pass the provider ID in path.id", async () => {
      const { client, setFn } = createMockClient();
      await injectApiKey(client, "openai/gpt-5", "sk-oai-xxx");

      expect(setFn.calls[0].path).toEqual({ id: "openai" });
    });

    it("should pass the full API key value without modification", async () => {
      const longKey = "sk-ant-" + "a".repeat(200);
      const { client, setFn } = createMockClient();
      await injectApiKey(client, "anthropic/claude-sonnet-4", longKey);

      expect(setFn.calls[0].body.key).toBe(longKey);
    });
  });

  // ── Invalid model format ───────────────────────────────────────────

  describe("invalid model format", () => {
    it("should throw on model string with no slash", async () => {
      const { client } = createMockClient();
      await expect(
        injectApiKey(client, "claude-sonnet-4", "sk-ant-xxx"),
      ).rejects.toThrow('Invalid model format: "claude-sonnet-4"');
    });

    it("should throw on model string starting with slash (empty provider)", async () => {
      const { client } = createMockClient();
      await expect(
        injectApiKey(client, "/claude-sonnet-4", "sk-ant-xxx"),
      ).rejects.toThrow('Invalid model format: "/claude-sonnet-4"');
    });

    it("should throw on empty model string", async () => {
      const { client } = createMockClient();
      await expect(
        injectApiKey(client, "", "sk-ant-xxx"),
      ).rejects.toThrow('Invalid model format: ""');
    });

    it("should include expected format in error message", async () => {
      const { client } = createMockClient();
      await expect(
        injectApiKey(client, "no-slash", "key"),
      ).rejects.toThrow("provider/model-name");
    });
  });

  // ── SDK error propagation ──────────────────────────────────────────

  describe("SDK error propagation", () => {
    it("should propagate errors from client.auth.set()", async () => {
      const client = {
        auth: {
          set: async () => {
            throw new Error("SDK auth error: invalid credentials");
          },
        },
      };

      await expect(
        injectApiKey(client, "anthropic/claude-sonnet-4", "bad-key"),
      ).rejects.toThrow("SDK auth error: invalid credentials");
    });

    it("should not call client.auth.set() if model format is invalid", async () => {
      const setCalled = { value: false };
      const client = {
        auth: {
          set: async () => {
            setCalled.value = true;
          },
        },
      };

      try {
        await injectApiKey(client, "no-slash", "key");
      } catch {
        // Expected to throw
      }

      expect(setCalled.value).toBe(false);
    });
  });
});
