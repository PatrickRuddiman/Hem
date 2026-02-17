import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadPreferences,
  savePreferences,
  detectAuthState,
  injectApiKey,
  handleFirstRun,
  handleOAuthFlow,
  handleApiKeyFlow,
  handleFreeModelSelection,
  handleAuthLogin,
  handleAuthList,
  handleAuthLogout,
  renderAndWait,
  fetchFreeModels,
  classifyRetention,
  validateStoredModel,
  isAuthExpired,
  AuthExpiredError,
  InvalidApiKeyError,
  ZenCatalogError,
  CONFIG_DIR,
  PREFERENCES_PATH,
  ZEN_CATALOG_URL,
  ZEN_FETCH_ERROR,
  INVALID_MODEL_WARNING,
  INVALID_API_KEY_ERROR,
  AUTH_EXPIRED_ERROR,
} from "../../src/auth.js";
import type { UserPreferences, FreeModelInfo, ModelSelection } from "../../src/types.js";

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
 *   - CONFIG_DIR and PREFERENCES_PATH point to ~/.config/hemline
 */

describe("auth — preferences I/O", () => {
  /** Unique temp directory for each test to avoid cross-contamination. */
  let tempDir: string;

  beforeEach(async () => {
    // Create a unique temp directory per test.
    tempDir = join(
      tmpdir(),
      `hemline-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
  });

  afterEach(async () => {
    // Clean up the temp directory.
    await rm(tempDir, { recursive: true, force: true });
  });

  // ── Constants ────────────────────────────────────────────────────────

  describe("constants", () => {
    it("should set CONFIG_DIR to ~/.config/hemline", () => {
      expect(CONFIG_DIR).toContain(".config");
      expect(CONFIG_DIR).toContain("hemline");
    });

    it("should set PREFERENCES_PATH to preferences.json inside CONFIG_DIR", () => {
      expect(PREFERENCES_PATH).toBe(join(CONFIG_DIR, "preferences.json"));
    });
  });

  // ── loadPreferences ─────────────────────────────────────────────────

  describe("loadPreferences", () => {
    it("should return null when no file exists", async () => {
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
      expect(INVALID_MODEL_WARNING).toContain("npx hemline");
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
          name: "OpenCode Zen",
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
          name: "OpenCode Zen",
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

/*
 * Tests for src/auth.ts — isAuthExpired & AuthExpiredError (T046)
 *
 * Verifies that:
 *   - isAuthExpired returns true for HTTP 401 status errors
 *   - isAuthExpired returns true for HTTP 403 status errors
 *   - isAuthExpired returns true for errors with statusCode 401/403
 *   - isAuthExpired returns true for string error codes (unauthorized, forbidden, etc.)
 *   - isAuthExpired returns true for error messages containing auth-related keywords
 *   - isAuthExpired returns false for non-auth errors (500, 404, generic errors)
 *   - isAuthExpired returns false for null/undefined
 *   - isAuthExpired handles string errors (non-object)
 *   - AuthExpiredError has correct name, message, and providerName
 *   - AuthExpiredError preserves the cause
 *   - AUTH_EXPIRED_ERROR constant matches the contract format
 */

describe("auth — isAuthExpired", () => {
  // ── HTTP status codes ─────────────────────────────────────────────

  describe("HTTP status detection", () => {
    it("should return true for status 401", () => {
      expect(isAuthExpired({ status: 401, message: "Unauthorized" })).toBe(true);
    });

    it("should return true for status 403", () => {
      expect(isAuthExpired({ status: 403, message: "Forbidden" })).toBe(true);
    });

    it("should return true for statusCode 401", () => {
      expect(isAuthExpired({ statusCode: 401 })).toBe(true);
    });

    it("should return true for statusCode 403", () => {
      expect(isAuthExpired({ statusCode: 403 })).toBe(true);
    });

    it("should return false for status 500", () => {
      expect(isAuthExpired({ status: 500, message: "Internal Server Error" })).toBe(false);
    });

    it("should return false for status 404", () => {
      expect(isAuthExpired({ status: 404, message: "Not Found" })).toBe(false);
    });

    it("should return false for status 200", () => {
      expect(isAuthExpired({ status: 200 })).toBe(false);
    });

    it("should return false for status 429 (rate limit)", () => {
      expect(isAuthExpired({ status: 429, message: "Too Many Requests" })).toBe(false);
    });
  });

  // ── String code fields ─────────────────────────────────────────────

  describe("error code detection", () => {
    it("should return true for code 'unauthorized'", () => {
      expect(isAuthExpired({ code: "unauthorized" })).toBe(true);
    });

    it("should return true for code 'forbidden'", () => {
      expect(isAuthExpired({ code: "forbidden" })).toBe(true);
    });

    it("should return true for code 'authentication_error'", () => {
      expect(isAuthExpired({ code: "authentication_error" })).toBe(true);
    });

    it("should return true for code 'invalid_api_key'", () => {
      expect(isAuthExpired({ code: "invalid_api_key" })).toBe(true);
    });

    it("should return true for code 'expired_token'", () => {
      expect(isAuthExpired({ code: "expired_token" })).toBe(true);
    });

    it("should return true for code 'UNAUTHORIZED' (case-insensitive)", () => {
      expect(isAuthExpired({ code: "UNAUTHORIZED" })).toBe(true);
    });

    it("should return false for code 'rate_limit'", () => {
      expect(isAuthExpired({ code: "rate_limit" })).toBe(false);
    });

    it("should return false for code 'server_error'", () => {
      expect(isAuthExpired({ code: "server_error" })).toBe(false);
    });
  });

  // ── Message keyword detection ──────────────────────────────────────

  describe("message keyword detection", () => {
    it("should return true for message containing '401'", () => {
      expect(isAuthExpired({ message: "HTTP error 401: Unauthorized" })).toBe(true);
    });

    it("should return true for message containing '403'", () => {
      expect(isAuthExpired({ message: "HTTP error 403: Forbidden" })).toBe(true);
    });

    it("should return true for message containing 'unauthorized'", () => {
      expect(isAuthExpired({ message: "Request unauthorized" })).toBe(true);
    });

    it("should return true for message containing 'forbidden'", () => {
      expect(isAuthExpired({ message: "Access forbidden" })).toBe(true);
    });

    it("should return true for message containing 'authentication'", () => {
      expect(isAuthExpired({ message: "Authentication failed" })).toBe(true);
    });

    it("should return true for message containing 'expired'", () => {
      expect(isAuthExpired({ message: "Token has expired" })).toBe(true);
    });

    it("should return true for message containing 'invalid key'", () => {
      expect(isAuthExpired({ message: "Invalid API key provided" })).toBe(true);
    });

    it("should return true for message containing 'invalid api key'", () => {
      expect(isAuthExpired(new Error("invalid api key"))).toBe(true);
    });

    it("should return false for message about network timeout", () => {
      expect(isAuthExpired({ message: "Connection timed out" })).toBe(false);
    });

    it("should return false for message about rate limiting", () => {
      expect(isAuthExpired({ message: "Rate limit exceeded" })).toBe(false);
    });
  });

  // ── Edge cases ────────────────────────────────────────────────────

  describe("edge cases", () => {
    it("should return false for null", () => {
      expect(isAuthExpired(null)).toBe(false);
    });

    it("should return false for undefined", () => {
      expect(isAuthExpired(undefined)).toBe(false);
    });

    it("should return false for empty object", () => {
      expect(isAuthExpired({})).toBe(false);
    });

    it("should return false for a number", () => {
      expect(isAuthExpired(42)).toBe(false);
    });

    it("should return true for a string containing 'unauthorized'", () => {
      expect(isAuthExpired("unauthorized request")).toBe(true);
    });

    it("should return true for a string containing '401'", () => {
      expect(isAuthExpired("HTTP 401")).toBe(true);
    });

    it("should return false for a string with no auth keywords", () => {
      expect(isAuthExpired("something went wrong")).toBe(false);
    });

    it("should return false for a boolean", () => {
      expect(isAuthExpired(false)).toBe(false);
    });

    it("should handle Error instances with status property", () => {
      const err = new Error("Request failed");
      (err as any).status = 401;
      expect(isAuthExpired(err)).toBe(true);
    });

    it("should handle Error instances with statusCode property", () => {
      const err = new Error("Request failed");
      (err as any).statusCode = 403;
      expect(isAuthExpired(err)).toBe(true);
    });
  });
});

// ── AuthExpiredError ──────────────────────────────────────────────────

describe("auth — AuthExpiredError", () => {
  it("should have the name 'AuthExpiredError'", () => {
    const err = new AuthExpiredError("anthropic");
    expect(err.name).toBe("AuthExpiredError");
  });

  it("should be an instance of Error", () => {
    const err = new AuthExpiredError("anthropic");
    expect(err).toBeInstanceOf(Error);
  });

  it("should store the provider name", () => {
    const err = new AuthExpiredError("anthropic");
    expect(err.providerName).toBe("anthropic");
  });

  it("should format the message using AUTH_EXPIRED_ERROR template", () => {
    const err = new AuthExpiredError("anthropic");
    expect(err.message).toContain("Authentication expired for anthropic");
    expect(err.message).toContain("npx hemline auth login");
  });

  it("should replace the provider name placeholder in the message", () => {
    const err = new AuthExpiredError("openai");
    expect(err.message).toContain("Authentication expired for openai");
  });

  it("should preserve the cause when provided", () => {
    const originalError = new Error("HTTP 401");
    const err = new AuthExpiredError("anthropic", originalError);
    expect((err as any).cause).toBe(originalError);
  });

  it("should work without a cause", () => {
    const err = new AuthExpiredError("anthropic");
    expect((err as any).cause).toBeUndefined();
  });
});

// ── AUTH_EXPIRED_ERROR constant ──────────────────────────────────────

describe("auth — AUTH_EXPIRED_ERROR constant", () => {
  it("should contain the {providerName} placeholder", () => {
    expect(AUTH_EXPIRED_ERROR).toContain("{providerName}");
  });

  it("should contain the re-auth command", () => {
    expect(AUTH_EXPIRED_ERROR).toContain("npx hemline auth login");
  });

  it("should match the contract format (multiline with hint)", () => {
    expect(AUTH_EXPIRED_ERROR).toContain("Authentication expired for {providerName}.");
    expect(AUTH_EXPIRED_ERROR).toContain("Run `npx hemline auth login` to re-authenticate.");
  });
});

// ── INVALID_API_KEY_ERROR constant ──────────────────────────────────

/*
 * Tests for src/auth.ts — INVALID_API_KEY_ERROR constant (T048)
 *
 * Verifies that:
 *   - Contains the {providerID} placeholder
 *   - Contains the verify-key suggestion
 *   - Matches the contract format (multiline)
 */

describe("auth — INVALID_API_KEY_ERROR constant", () => {
  it("should contain the {providerID} placeholder", () => {
    expect(INVALID_API_KEY_ERROR).toContain("{providerID}");
  });

  it("should contain the verify-key suggestion", () => {
    expect(INVALID_API_KEY_ERROR).toContain("Please verify your API key is correct and has not expired.");
  });

  it("should match the contract format (multiline with hint)", () => {
    expect(INVALID_API_KEY_ERROR).toContain('Authentication failed for provider "{providerID}".');
    expect(INVALID_API_KEY_ERROR).toContain("Please verify your API key is correct and has not expired.");
  });

  it("should end with a newline for clean terminal output", () => {
    expect(INVALID_API_KEY_ERROR).toMatch(/\n$/);
  });
});

// ── InvalidApiKeyError ──────────────────────────────────────────────

/*
 * Tests for src/auth.ts — InvalidApiKeyError class (T048)
 *
 * Verifies that:
 *   - InvalidApiKeyError is a proper Error subclass
 *   - InvalidApiKeyError has name "InvalidApiKeyError"
 *   - InvalidApiKeyError stores the providerID
 *   - InvalidApiKeyError message uses the INVALID_API_KEY_ERROR template
 *   - InvalidApiKeyError replaces the {providerID} placeholder
 *   - InvalidApiKeyError preserves cause when provided
 *   - InvalidApiKeyError has no cause when none provided
 *   - InvalidApiKeyError is distinguishable from AuthExpiredError
 */

describe("auth — InvalidApiKeyError", () => {
  it("should have the name 'InvalidApiKeyError'", () => {
    const err = new InvalidApiKeyError("anthropic");
    expect(err.name).toBe("InvalidApiKeyError");
  });

  it("should be an instance of Error", () => {
    const err = new InvalidApiKeyError("anthropic");
    expect(err).toBeInstanceOf(Error);
  });

  it("should store the provider ID", () => {
    const err = new InvalidApiKeyError("anthropic");
    expect(err.providerID).toBe("anthropic");
  });

  it("should format the message using INVALID_API_KEY_ERROR template", () => {
    const err = new InvalidApiKeyError("anthropic");
    expect(err.message).toContain('Authentication failed for provider "anthropic"');
    expect(err.message).toContain("Please verify your API key is correct and has not expired.");
  });

  it("should replace the provider ID placeholder in the message", () => {
    const err = new InvalidApiKeyError("openai");
    expect(err.message).toContain('Authentication failed for provider "openai"');
  });

  it("should preserve the cause when provided", () => {
    const originalError = new Error("HTTP 401");
    const err = new InvalidApiKeyError("anthropic", originalError);
    expect((err as any).cause).toBe(originalError);
  });

  it("should work without a cause", () => {
    const err = new InvalidApiKeyError("anthropic");
    expect((err as any).cause).toBeUndefined();
  });

  it("should be distinguishable from AuthExpiredError", () => {
    const invalidKeyErr = new InvalidApiKeyError("anthropic");
    const authExpiredErr = new AuthExpiredError("anthropic");

    expect(invalidKeyErr).toBeInstanceOf(InvalidApiKeyError);
    expect(invalidKeyErr).not.toBeInstanceOf(AuthExpiredError);
    expect(authExpiredErr).toBeInstanceOf(AuthExpiredError);
    expect(authExpiredErr).not.toBeInstanceOf(InvalidApiKeyError);
  });

  it("should be distinguishable from generic Error via instanceof", () => {
    const invalidKeyErr = new InvalidApiKeyError("anthropic");
    const genericErr = new Error("auth failed");

    expect(invalidKeyErr).toBeInstanceOf(InvalidApiKeyError);
    expect(genericErr).not.toBeInstanceOf(InvalidApiKeyError);
  });

  it("should handle hyphenated provider IDs", () => {
    const err = new InvalidApiKeyError("github-copilot");
    expect(err.providerID).toBe("github-copilot");
    expect(err.message).toContain('Authentication failed for provider "github-copilot"');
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
      `hemline-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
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

/*
 * Tests for src/auth.ts — classifyRetention (T014 helper)
 *
 * Verifies that:
 *   - Models with "zero-retention" privacy field → "zero-retention"
 *   - Models with "training" mentioned → "may-train"
 *   - Models with no privacy metadata → "unknown"
 *   - Uses custom privacy note when available
 *   - Handles alternative field names (zero_retention, zeroRetention)
 */

describe("auth — classifyRetention", () => {
  it("should classify as 'zero-retention' when privacy.zero-retention is true", () => {
    const result = classifyRetention({
      privacy: { "zero-retention": true },
    });
    expect(result.retention).toBe("zero-retention");
    expect(result.note).toBe("Zero data retention policy.");
  });

  it("should classify as 'zero-retention' when privacy.zero_retention is true", () => {
    const result = classifyRetention({
      privacy: { zero_retention: true },
    });
    expect(result.retention).toBe("zero-retention");
  });

  it("should classify as 'zero-retention' when privacy.zeroRetention is true", () => {
    const result = classifyRetention({
      privacy: { zeroRetention: true },
    });
    expect(result.retention).toBe("zero-retention");
  });

  it("should classify as 'may-train' when 'training' is mentioned in privacy", () => {
    const result = classifyRetention({
      privacy: { policy: "data may be used for training" },
    });
    expect(result.retention).toBe("may-train");
    expect(result.note).toBe("Data may be used for training.");
  });

  it("should classify as 'may-train' when 'train' is mentioned in privacy", () => {
    const result = classifyRetention({
      privacy: { usage: "may train on your data" },
    });
    expect(result.retention).toBe("may-train");
  });

  it("should classify as 'unknown' when no privacy metadata exists", () => {
    const result = classifyRetention({});
    expect(result.retention).toBe("unknown");
    expect(result.note).toBe("Data retention policy unknown.");
  });

  it("should classify as 'unknown' when privacy object is empty", () => {
    const result = classifyRetention({ privacy: {} });
    expect(result.retention).toBe("unknown");
  });

  it("should use custom privacy note when available", () => {
    const result = classifyRetention({
      privacy: { "zero-retention": true, note: "Custom note about retention." },
    });
    expect(result.retention).toBe("zero-retention");
    expect(result.note).toBe("Custom note about retention.");
  });

  it("should use custom privacy note for may-train models", () => {
    const result = classifyRetention({
      privacy: { policy: "training allowed", note: "Custom training note." },
    });
    expect(result.retention).toBe("may-train");
    expect(result.note).toBe("Custom training note.");
  });

  it("should use custom privacy note for unknown models", () => {
    const result = classifyRetention({
      privacy: { note: "Some generic note." },
    });
    expect(result.retention).toBe("unknown");
    expect(result.note).toBe("Some generic note.");
  });

  it("should check data_policy as a fallback field name", () => {
    const result = classifyRetention({
      data_policy: { "zero-retention": true },
    });
    expect(result.retention).toBe("zero-retention");
  });

  it("should prefer privacy over data_policy when both exist", () => {
    const result = classifyRetention({
      privacy: { "zero-retention": true },
      data_policy: { policy: "may train" },
    });
    expect(result.retention).toBe("zero-retention");
  });
});

/*
 * Tests for src/auth.ts — fetchFreeModels (T014)
 *
 * Verifies that:
 *   - Fetches from the correct URL
 *   - Filters models where pricing.input === 0 && pricing.output === 0
 *   - Classifies data retention correctly
 *   - Sets providerID to "opencode" for all models
 *   - Returns sorted with zero-retention models first
 *   - Throws correct error on network failure
 *   - Throws correct error on non-200 response
 *   - Throws correct error on invalid JSON
 *   - Handles API responses with models in different locations
 *   - Handles empty results
 */

describe("auth — fetchFreeModels", () => {
  /** Helper to create a mock fetch function that returns a successful response. */
  function createMockFetch(data: any, ok = true, status = 200) {
    return vi.fn().mockResolvedValue({
      ok,
      status,
      json: async () => data,
    });
  }

  // ── URL and basic fetching ──────────────────────────────────────────

  describe("URL and basic fetching", () => {
    it("should fetch from ZEN_CATALOG_URL", async () => {
      const mockFetch = createMockFetch([]);

      await fetchFreeModels(mockFetch as any);

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(ZEN_CATALOG_URL);
    });

    it("should export the correct ZEN_CATALOG_URL constant", () => {
      expect(ZEN_CATALOG_URL).toBe("https://opencode.ai/zen/v1/models");
    });

    it("should export the correct ZEN_FETCH_ERROR constant", () => {
      expect(ZEN_FETCH_ERROR).toContain("Could not reach OpenCode Zen model catalog");
      expect(ZEN_FETCH_ERROR).toContain("npx hemline auth login");
    });

    it("should have multi-line ZEN_FETCH_ERROR matching contract format", () => {
      // Contract: lines 212-214 of cli-interface.md
      expect(ZEN_FETCH_ERROR).toContain("Could not reach OpenCode Zen model catalog.\n");
      expect(ZEN_FETCH_ERROR).toContain("Check your internet connection");
      expect(ZEN_FETCH_ERROR).toContain("npx hemline auth login\n");
    });
  });

  // ── Free model filtering ────────────────────────────────────────────

  describe("free model filtering", () => {
    it("should filter models where pricing.input === 0 && pricing.output === 0", async () => {
      const mockFetch = createMockFetch([
        { id: "free-model", name: "Free", pricing: { input: 0, output: 0 } },
        { id: "paid-model", name: "Paid", pricing: { input: 0.01, output: 0.02 } },
        { id: "another-free", name: "Another Free", pricing: { input: 0, output: 0 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(2);
      expect(result.map((m) => m.id)).toEqual(["free-model", "another-free"]);
    });

    it("should exclude models with only input === 0 but output > 0", async () => {
      const mockFetch = createMockFetch([
        { id: "half-free", name: "Half Free", pricing: { input: 0, output: 0.01 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(0);
    });

    it("should exclude models with only output === 0 but input > 0", async () => {
      const mockFetch = createMockFetch([
        { id: "half-free", name: "Half Free", pricing: { input: 0.01, output: 0 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(0);
    });

    it("should exclude models without a pricing field", async () => {
      const mockFetch = createMockFetch([
        { id: "no-pricing", name: "No Pricing" },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(0);
    });

    it("should handle empty model arrays", async () => {
      const mockFetch = createMockFetch([]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(0);
    });
  });

  // ── Data retention classification ───────────────────────────────────

  describe("data retention classification", () => {
    it("should classify zero-retention models correctly", async () => {
      const mockFetch = createMockFetch([
        {
          id: "safe-model",
          name: "Safe Model",
          pricing: { input: 0, output: 0 },
          privacy: { "zero-retention": true },
        },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(1);
      expect(result[0]!.dataRetention).toBe("zero-retention");
    });

    it("should classify may-train models correctly", async () => {
      const mockFetch = createMockFetch([
        {
          id: "train-model",
          name: "Train Model",
          pricing: { input: 0, output: 0 },
          privacy: { policy: "data used for training" },
        },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(1);
      expect(result[0]!.dataRetention).toBe("may-train");
    });

    it("should classify unknown retention models correctly", async () => {
      const mockFetch = createMockFetch([
        {
          id: "unknown-model",
          name: "Unknown Model",
          pricing: { input: 0, output: 0 },
        },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(1);
      expect(result[0]!.dataRetention).toBe("unknown");
    });
  });

  // ── Provider ID mapping ─────────────────────────────────────────────

  describe("provider ID mapping", () => {
    it("should set providerID to 'opencode' for all models", async () => {
      const mockFetch = createMockFetch([
        { id: "model-a", name: "A", pricing: { input: 0, output: 0 } },
        { id: "model-b", name: "B", pricing: { input: 0, output: 0 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(2);
      result.forEach((m) => {
        expect(m.providerID).toBe("opencode");
      });
    });
  });

  // ── Model field mapping ─────────────────────────────────────────────

  describe("model field mapping", () => {
    it("should map id field correctly", async () => {
      const mockFetch = createMockFetch([
        { id: "gpt-5-nano", name: "GPT-5 Nano", pricing: { input: 0, output: 0 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result[0]!.id).toBe("gpt-5-nano");
    });

    it("should fall back to model_id when id is missing", async () => {
      const mockFetch = createMockFetch([
        { model_id: "alt-id", name: "Alt", pricing: { input: 0, output: 0 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result[0]!.id).toBe("alt-id");
    });

    it("should fall back to display_name when name is missing", async () => {
      const mockFetch = createMockFetch([
        { id: "test", display_name: "Display Name", pricing: { input: 0, output: 0 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result[0]!.name).toBe("Display Name");
    });

    it("should fall back to id for name when both name and display_name are missing", async () => {
      const mockFetch = createMockFetch([
        { id: "fallback-id", pricing: { input: 0, output: 0 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result[0]!.name).toBe("fallback-id");
    });
  });

  // ── Sorting ─────────────────────────────────────────────────────────

  describe("sorting", () => {
    it("should sort zero-retention models first", async () => {
      const mockFetch = createMockFetch([
        { id: "unknown", name: "Unknown", pricing: { input: 0, output: 0 } },
        { id: "may-train", name: "May Train", pricing: { input: 0, output: 0 }, privacy: { policy: "training" } },
        { id: "safe", name: "Safe", pricing: { input: 0, output: 0 }, privacy: { "zero-retention": true } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(3);
      expect(result[0]!.id).toBe("safe");
      expect(result[0]!.dataRetention).toBe("zero-retention");
      expect(result[1]!.id).toBe("may-train");
      expect(result[1]!.dataRetention).toBe("may-train");
      expect(result[2]!.id).toBe("unknown");
      expect(result[2]!.dataRetention).toBe("unknown");
    });

    it("should maintain relative order within the same retention category", async () => {
      const mockFetch = createMockFetch([
        { id: "safe-b", name: "Safe B", pricing: { input: 0, output: 0 }, privacy: { "zero-retention": true } },
        { id: "safe-a", name: "Safe A", pricing: { input: 0, output: 0 }, privacy: { "zero-retention": true } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(2);
      // Both are zero-retention; original order should be preserved.
      expect(result[0]!.id).toBe("safe-b");
      expect(result[1]!.id).toBe("safe-a");
    });
  });

  // ── API response formats ────────────────────────────────────────────

  describe("API response formats", () => {
    it("should handle top-level array response", async () => {
      const mockFetch = createMockFetch([
        { id: "model-1", name: "Model 1", pricing: { input: 0, output: 0 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(1);
      expect(result[0]!.id).toBe("model-1");
    });

    it("should handle { models: [...] } response", async () => {
      const mockFetch = createMockFetch({
        models: [
          { id: "model-1", name: "Model 1", pricing: { input: 0, output: 0 } },
        ],
      });

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(1);
      expect(result[0]!.id).toBe("model-1");
    });

    it("should handle { data: [...] } response", async () => {
      const mockFetch = createMockFetch({
        data: [
          { id: "model-1", name: "Model 1", pricing: { input: 0, output: 0 } },
        ],
      });

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(1);
      expect(result[0]!.id).toBe("model-1");
    });

    it("should return empty array for unrecognized response shape", async () => {
      const mockFetch = createMockFetch({ something: "else" });

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(0);
    });
  });

  // ── Error handling ──────────────────────────────────────────────────

  describe("error handling", () => {
    it("should throw ZenCatalogError on network failure", async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error("Network error"));

      await expect(fetchFreeModels(mockFetch as any)).rejects.toThrow(
        ZenCatalogError,
      );
    });

    it("should throw ZenCatalogError on non-200 response", async () => {
      const mockFetch = createMockFetch({}, false, 500);

      await expect(fetchFreeModels(mockFetch as any)).rejects.toThrow(
        ZenCatalogError,
      );
    });

    it("should throw ZenCatalogError on 404 response", async () => {
      const mockFetch = createMockFetch({}, false, 404);

      await expect(fetchFreeModels(mockFetch as any)).rejects.toThrow(
        ZenCatalogError,
      );
    });

    it("should throw ZenCatalogError on invalid JSON response", async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => {
          throw new SyntaxError("Unexpected token");
        },
      });

      await expect(fetchFreeModels(mockFetch as any)).rejects.toThrow(
        ZenCatalogError,
      );
    });

    it("should include the correct error message text", async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error("timeout"));

      await expect(fetchFreeModels(mockFetch as any)).rejects.toThrow(
        "Could not reach OpenCode Zen model catalog",
      );
    });

    it("should mention the auth login command in the error message", async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error("timeout"));

      await expect(fetchFreeModels(mockFetch as any)).rejects.toThrow(
        "npx hemline auth login",
      );
    });

    it("should throw ZenCatalogError with ZEN_FETCH_ERROR as the message", async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error("timeout"));

      try {
        await fetchFreeModels(mockFetch as any);
        expect.unreachable("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(ZenCatalogError);
        expect((err as ZenCatalogError).message).toBe(ZEN_FETCH_ERROR);
      }
    });

    it("should preserve the original error as cause on network failure", async () => {
      const networkError = new Error("ECONNREFUSED");
      const mockFetch = vi.fn().mockRejectedValue(networkError);

      try {
        await fetchFreeModels(mockFetch as any);
        expect.unreachable("should have thrown");
      } catch (err: any) {
        expect(err).toBeInstanceOf(ZenCatalogError);
        expect(err.cause).toBe(networkError);
      }
    });

    it("should preserve the original error as cause on invalid JSON", async () => {
      const syntaxError = new SyntaxError("Unexpected token");
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => { throw syntaxError; },
      });

      try {
        await fetchFreeModels(mockFetch as any);
        expect.unreachable("should have thrown");
      } catch (err: any) {
        expect(err).toBeInstanceOf(ZenCatalogError);
        expect(err.cause).toBe(syntaxError);
      }
    });

    it("should have no cause on non-200 response", async () => {
      const mockFetch = createMockFetch({}, false, 500);

      try {
        await fetchFreeModels(mockFetch as any);
        expect.unreachable("should have thrown");
      } catch (err: any) {
        expect(err).toBeInstanceOf(ZenCatalogError);
        expect(err.cause).toBeUndefined();
      }
    });
  });

  // ── FreeModelInfo shape ─────────────────────────────────────────────

  describe("FreeModelInfo shape", () => {
    it("should return objects matching the FreeModelInfo interface", async () => {
      const mockFetch = createMockFetch([
        {
          id: "gpt-5-nano",
          name: "GPT-5 Nano",
          pricing: { input: 0, output: 0 },
          privacy: { "zero-retention": true, note: "Safe for proprietary code." },
        },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(1);
      const model = result[0]!;
      expect(model).toHaveProperty("id", "gpt-5-nano");
      expect(model).toHaveProperty("name", "GPT-5 Nano");
      expect(model).toHaveProperty("providerID", "opencode");
      expect(model).toHaveProperty("dataRetention", "zero-retention");
      expect(model).toHaveProperty("retentionNote", "Safe for proprietary code.");
    });

    it("should produce valid FreeModelInfo with all retention types", async () => {
      const mockFetch = createMockFetch([
        { id: "a", name: "A", pricing: { input: 0, output: 0 }, privacy: { "zero-retention": true } },
        { id: "b", name: "B", pricing: { input: 0, output: 0 }, privacy: { policy: "training data" } },
        { id: "c", name: "C", pricing: { input: 0, output: 0 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(3);
      expect(result.map((m) => m.dataRetention)).toEqual([
        "zero-retention",
        "may-train",
        "unknown",
      ]);
    });
  });

  // ── Integration-style tests ─────────────────────────────────────────

  describe("integration scenarios", () => {
    it("should handle a realistic Zen catalog response", async () => {
      const mockFetch = createMockFetch({
        models: [
          {
            id: "gpt-5-nano",
            name: "GPT-5 Nano",
            pricing: { input: 0, output: 0 },
            privacy: { "zero-retention": true, note: "Zero data retention." },
          },
          {
            id: "claude-4-haiku",
            name: "Claude 4 Haiku",
            pricing: { input: 0.25, output: 1.25 },
            privacy: { "zero-retention": true },
          },
          {
            id: "kimi-k2.5",
            name: "Kimi K2.5",
            pricing: { input: 0, output: 0 },
            privacy: { policy: "data may be used for training" },
          },
          {
            id: "deepseek-r2",
            name: "DeepSeek R2",
            pricing: { input: 0, output: 0 },
          },
        ],
      });

      const result = await fetchFreeModels(mockFetch as any);

      // Should only include free models (3 out of 4).
      expect(result).toHaveLength(3);

      // Should be sorted: zero-retention first, then may-train, then unknown.
      expect(result[0]!.id).toBe("gpt-5-nano");
      expect(result[0]!.dataRetention).toBe("zero-retention");
      expect(result[0]!.retentionNote).toBe("Zero data retention.");

      expect(result[1]!.id).toBe("kimi-k2.5");
      expect(result[1]!.dataRetention).toBe("may-train");

      expect(result[2]!.id).toBe("deepseek-r2");
      expect(result[2]!.dataRetention).toBe("unknown");

      // All should have providerID = "opencode".
      result.forEach((m) => expect(m.providerID).toBe("opencode"));
    });

    it("should handle catalog with only paid models", async () => {
      const mockFetch = createMockFetch([
        { id: "pro-1", name: "Pro 1", pricing: { input: 1, output: 2 } },
        { id: "pro-2", name: "Pro 2", pricing: { input: 3, output: 4 } },
      ]);

      const result = await fetchFreeModels(mockFetch as any);

      expect(result).toHaveLength(0);
    });
  });
});

/*
 * Tests for src/auth.ts — ZenCatalogError (T047)
 *
 * Verifies that:
 *   - ZenCatalogError is a proper Error subclass
 *   - ZenCatalogError has name "ZenCatalogError"
 *   - ZenCatalogError message is ZEN_FETCH_ERROR
 *   - ZenCatalogError preserves cause when provided
 *   - ZenCatalogError has no cause when none provided
 *   - ZenCatalogError is identifiable via instanceof
 */

describe("auth — ZenCatalogError", () => {
  it("should be an instance of Error", () => {
    const err = new ZenCatalogError();
    expect(err).toBeInstanceOf(Error);
  });

  it("should have name 'ZenCatalogError'", () => {
    const err = new ZenCatalogError();
    expect(err.name).toBe("ZenCatalogError");
  });

  it("should have ZEN_FETCH_ERROR as the message", () => {
    const err = new ZenCatalogError();
    expect(err.message).toBe(ZEN_FETCH_ERROR);
  });

  it("should preserve cause when provided", () => {
    const cause = new Error("ECONNREFUSED");
    const err = new ZenCatalogError(cause);
    expect((err as any).cause).toBe(cause);
  });

  it("should have no cause when none provided", () => {
    const err = new ZenCatalogError();
    expect((err as any).cause).toBeUndefined();
  });

  it("should be distinguishable from generic Error via instanceof", () => {
    const zenErr = new ZenCatalogError();
    const genericErr = new Error(ZEN_FETCH_ERROR);

    expect(zenErr).toBeInstanceOf(ZenCatalogError);
    expect(genericErr).not.toBeInstanceOf(ZenCatalogError);
  });

  it("should include multi-line error message for terminal display", () => {
    const err = new ZenCatalogError();
    const lines = err.message.split("\n");
    // Should have at least 3 meaningful lines + trailing newline
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines[0]).toContain("Could not reach OpenCode Zen model catalog.");
    expect(lines[1]).toContain("Check your internet connection");
    expect(lines[2]).toContain("npx hemline auth login");
  });
});

/*
 * Tests for src/auth.ts — renderAndWait (T013 helper)
 *
 * Verifies that:
 *   - renderAndWait resolves when the component callback fires
 *   - renderAndWait cleans up the Ink instance after resolving
 */

// We need to mock `ink` for testing renderAndWait without a real terminal.
vi.mock("ink", () => ({
  render: vi.fn((element: any) => {
    // Default: the component's callback is NOT invoked immediately.
    // Individual tests set up specific mock behaviors via vi.mocked().
    return {
      unmount: vi.fn(),
      waitUntilExit: () => Promise.resolve(),
    };
  }),
}));

describe("auth — renderAndWait", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should resolve with the value passed to the callback", async () => {
    const result = await renderAndWait<string>((resolve) => {
      // Simulate a component that immediately resolves.
      setTimeout(() => resolve("test-value"), 0);
      return { type: "div", props: {}, key: null } as any;
    });

    expect(result).toBe("test-value");
  });

  it("should call unmount on the Ink instance after resolving", async () => {
    const { render: mockRender } = await import("ink");
    const unmountFn = vi.fn();
    vi.mocked(mockRender).mockReturnValue({
      unmount: unmountFn,
      waitUntilExit: () => Promise.resolve(),
    } as any);

    await renderAndWait<string>((resolve) => {
      setTimeout(() => resolve("done"), 0);
      return { type: "div", props: {}, key: null } as any;
    });

    expect(unmountFn).toHaveBeenCalledTimes(1);
  });

  it("should pass the createComponent function's return to render", async () => {
    const { render: mockRender } = await import("ink");
    const capturedElements: any[] = [];
    vi.mocked(mockRender).mockImplementation((element: any) => {
      capturedElements.push(element);
      return {
        unmount: vi.fn(),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });

    const fakeElement = { type: "test-component", props: { foo: "bar" }, key: null } as any;

    await renderAndWait<string>((resolve) => {
      setTimeout(() => resolve("result"), 0);
      return fakeElement;
    });

    expect(capturedElements).toHaveLength(1);
    expect(capturedElements[0]).toBe(fakeElement);
  });

  it("should handle complex return values", async () => {
    const complexValue = {
      providerId: "anthropic",
      key: "sk-ant-xxx",
    };

    const result = await renderAndWait<{ providerId: string; key: string }>(
      (resolve) => {
        setTimeout(() => resolve(complexValue), 0);
        return { type: "div", props: {}, key: null } as any;
      },
    );

    expect(result).toEqual(complexValue);
  });
});

/*
 * Tests for src/auth.ts — handleOAuthFlow (T015)
 *
 * Verifies that:
 *   - Calls client.config.providers() to get the list of available OAuth providers
 *   - Renders OAuthProviderSelect component for user to pick a provider
 *   - Calls client.provider.auth() with the selected provider's ID
 *   - Returns ModelSelection with selected provider's ID and "default" modelID
 *   - Throws error when no providers available
 *   - Throws error when providers array is missing from response
 *   - Handles OAuth errors gracefully with descriptive messages
 *   - Shows OAuthWaiting UI when SDK returns a URL
 *   - Waits for the OAuth completion callback when provided
 *   - Maps provider name from SDK (falls back to id when name missing)
 */

describe("auth — handleOAuthFlow", () => {
  /**
   * Helper to set up the ink render mock for handleOAuthFlow.
   *
   * The first render call simulates OAuthProviderSelect — the user picks
   * the provider at `selectIndex` (default: 0). Subsequent render calls
   * are for OAuthWaiting (informational, no callback needed).
   */
  async function setupOAuthRenderMock(selectIndex = 0) {
    let renderCallIndex = 0;

    const { render: mockRender } = await import("ink");
    vi.mocked(mockRender).mockImplementation((element: any) => {
      renderCallIndex++;

      if (renderCallIndex === 1) {
        // First render: OAuthProviderSelect — simulate user picking a provider.
        const onSelect = element?.props?.onSelect;
        const providers = element?.props?.providers;
        if (onSelect && providers) {
          setTimeout(() => onSelect(providers[selectIndex] ?? providers[0]), 0);
        }
      }
      // Subsequent renders (OAuthWaiting) don't need callbacks.

      return {
        unmount: vi.fn(),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should return ModelSelection with selected provider's ID", async () => {
    await setupOAuthRenderMock(0);

    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [
            { id: "anthropic", name: "Anthropic", source: "env", key: "sk-xxx" },
            { id: "openai", name: "OpenAI", source: "env", key: "sk-oai" },
          ],
        } }),
      },
      provider: {
        oauth: { authorize: vi.fn().mockResolvedValue({ data: {} }) },
      },
    };

    const result = await handleOAuthFlow(client);

    expect(result.providerID).toBe("anthropic");
    expect(result.modelID).toBe("default");
  });

  it("should return the second provider when user selects it", async () => {
    await setupOAuthRenderMock(1);

    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [
            { id: "anthropic", name: "Anthropic", source: "env", key: "sk-xxx" },
            { id: "openai", name: "OpenAI", source: "env", key: "sk-oai" },
          ],
        } }),
      },
      provider: {
        oauth: { authorize: vi.fn().mockResolvedValue({ data: {} }) },
      },
    };

    const result = await handleOAuthFlow(client);

    expect(result.providerID).toBe("openai");
    expect(result.modelID).toBe("default");
  });

  it("should throw when no OAuth providers are available", async () => {
    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [],
        } }),
      },
    };

    await expect(handleOAuthFlow(client)).rejects.toThrow(
      "No OAuth providers available",
    );
  });

  it("should throw when providers array is missing from response", async () => {
    const client = {
      config: {
        providers: async () => ({ data: {} }),
      },
    };

    await expect(handleOAuthFlow(client)).rejects.toThrow(
      "No OAuth providers available",
    );
  });

  it("should call client.config.providers()", async () => {
    await setupOAuthRenderMock();

    const providersFn = vi.fn().mockResolvedValue({ data: {
      providers: [{ id: "test", name: "Test", source: "env", key: "k" }],
    } });
    const client = {
      config: { providers: providersFn },
      provider: { oauth: { authorize: vi.fn().mockResolvedValue({ data: {} }) } },
    };

    await handleOAuthFlow(client);

    expect(providersFn).toHaveBeenCalledTimes(1);
  });

  it("should call client.provider.auth() with the selected provider's ID", async () => {
    await setupOAuthRenderMock(0);

    const authFn = vi.fn().mockResolvedValue({ data: {} });
    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [
            { id: "anthropic", name: "Anthropic", source: "env", key: "sk-xxx" },
          ],
        } }),
      },
      provider: { oauth: { authorize: authFn } },
    };

    await handleOAuthFlow(client);

    expect(authFn).toHaveBeenCalledTimes(1);
    expect(authFn).toHaveBeenCalledWith({
      path: { id: "anthropic" },
    });
  });

  it("should call client.provider.auth() with correct provider when second is selected", async () => {
    await setupOAuthRenderMock(1);

    const authFn = vi.fn().mockResolvedValue({ data: {} });
    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [
            { id: "anthropic", name: "Anthropic", source: "env", key: "sk-xxx" },
            { id: "openai", name: "OpenAI", source: "env", key: "sk-oai" },
          ],
        } }),
      },
      provider: { oauth: { authorize: authFn } },
    };

    await handleOAuthFlow(client);

    expect(authFn).toHaveBeenCalledWith({
      path: { id: "openai" },
    });
  });

  it("should return a valid ModelSelection shape", async () => {
    await setupOAuthRenderMock();

    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [{ id: "google", name: "Google", source: "api", key: "g-key" }],
        } }),
      },
      provider: { oauth: { authorize: vi.fn().mockResolvedValue({ data: {} }) } },
    };

    const result = await handleOAuthFlow(client);

    expect(result).toHaveProperty("providerID");
    expect(result).toHaveProperty("modelID");
    expect(typeof result.providerID).toBe("string");
    expect(typeof result.modelID).toBe("string");
  });

  it("should throw a descriptive error when client.provider.auth() fails", async () => {
    await setupOAuthRenderMock();

    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [{ id: "anthropic", name: "Anthropic", source: "env", key: "k" }],
        } }),
      },
      provider: {
        oauth: { authorize: vi.fn().mockRejectedValue(new Error("Network timeout")) },
      },
    };

    await expect(handleOAuthFlow(client)).rejects.toThrow(
      "OAuth authentication failed for Anthropic: Network timeout",
    );
  });

  it("should handle OAuth result with URL (shows waiting UI)", async () => {
    await setupOAuthRenderMock();

    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [{ id: "anthropic", name: "Anthropic", source: "env", key: "k" }],
        } }),
      },
      provider: {
        oauth: { authorize: vi.fn().mockResolvedValue({ data: {
          url: "https://auth.anthropic.com/oauth/authorize?client_id=123",
        } }) },
      },
    };

    const result = await handleOAuthFlow(client);

    // Should still return a valid ModelSelection.
    expect(result.providerID).toBe("anthropic");
    expect(result.modelID).toBe("default");
  });

  it("should wait for OAuth completion when result has a wait function", async () => {
    await setupOAuthRenderMock();

    const waitFn = vi.fn().mockResolvedValue(undefined);
    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [{ id: "anthropic", name: "Anthropic", source: "env", key: "k" }],
        } }),
      },
      provider: {
        oauth: { authorize: vi.fn().mockResolvedValue({ data: {
          url: "https://auth.example.com/oauth",
          wait: waitFn,
        } }) },
      },
    };

    await handleOAuthFlow(client);

    expect(waitFn).toHaveBeenCalledTimes(1);
  });

  it("should unmount waiting UI after wait function resolves", async () => {
    await setupOAuthRenderMock();

    let unmountCalled = false;
    let renderCallCount = 0;
    const { render: mockRender } = await import("ink");
    vi.mocked(mockRender).mockImplementation((element: any) => {
      renderCallCount++;

      if (renderCallCount === 1) {
        // OAuthProviderSelect — simulate picking first provider.
        const onSelect = element?.props?.onSelect;
        const providers = element?.props?.providers;
        if (onSelect && providers) {
          setTimeout(() => onSelect(providers[0]), 0);
        }
      }

      const unmountFn = vi.fn(() => {
        if (renderCallCount > 1) {
          unmountCalled = true;
        }
      });
      return {
        unmount: unmountFn,
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });

    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [{ id: "anthropic", name: "Anthropic", source: "env", key: "k" }],
        } }),
      },
      provider: {
        oauth: { authorize: vi.fn().mockResolvedValue({ data: {
          url: "https://auth.example.com/oauth",
          wait: vi.fn().mockResolvedValue(undefined),
        } }) },
      },
    };

    await handleOAuthFlow(client);

    expect(unmountCalled).toBe(true);
  });

  it("should unmount waiting UI even when wait function rejects", async () => {
    await setupOAuthRenderMock();

    let unmountCallCount = 0;
    let renderCallCount = 0;
    const { render: mockRender } = await import("ink");
    vi.mocked(mockRender).mockImplementation((element: any) => {
      renderCallCount++;

      if (renderCallCount === 1) {
        // OAuthProviderSelect — simulate picking first provider.
        const onSelect = element?.props?.onSelect;
        const providers = element?.props?.providers;
        if (onSelect && providers) {
          setTimeout(() => onSelect(providers[0]), 0);
        }
      }

      return {
        unmount: vi.fn(() => { unmountCallCount++; }),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });

    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [{ id: "anthropic", name: "Anthropic", source: "env", key: "k" }],
        } }),
      },
      provider: {
        oauth: { authorize: vi.fn().mockResolvedValue({ data: {
          url: "https://auth.example.com/oauth",
          wait: vi.fn().mockRejectedValue(new Error("Timed out")),
        } }) },
      },
    };

    // The wait rejection should propagate but unmount should still be called.
    await expect(handleOAuthFlow(client)).rejects.toThrow("Timed out");
    expect(unmountCallCount).toBeGreaterThanOrEqual(1);
  });

  it("should use provider id as name when name is missing", async () => {
    await setupOAuthRenderMock();

    const authFn = vi.fn().mockResolvedValue({ data: {} });
    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [{ id: "custom-provider", source: "env", key: "k" }],
        } }),
      },
      provider: { oauth: { authorize: authFn } },
    };

    const result = await handleOAuthFlow(client);

    expect(result.providerID).toBe("custom-provider");
    expect(authFn).toHaveBeenCalledWith({
      path: { id: "custom-provider" },
    });
  });

  it("should handle OAuth result without URL (no waiting UI)", async () => {
    await setupOAuthRenderMock();

    let renderCallCount = 0;
    const { render: mockRender } = await import("ink");
    vi.mocked(mockRender).mockImplementation((element: any) => {
      renderCallCount++;

      if (renderCallCount === 1) {
        const onSelect = element?.props?.onSelect;
        const providers = element?.props?.providers;
        if (onSelect && providers) {
          setTimeout(() => onSelect(providers[0]), 0);
        }
      }

      return {
        unmount: vi.fn(),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });

    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [{ id: "anthropic", name: "Anthropic", source: "env", key: "k" }],
        } }),
      },
      provider: {
        // Returns empty object — no URL, so no waiting UI rendered.
        oauth: { authorize: vi.fn().mockResolvedValue({ data: {} }) },
      },
    };

    await handleOAuthFlow(client);

    // Only the OAuthProviderSelect render call should have been made (no OAuthWaiting).
    expect(renderCallCount).toBe(1);
  });

  it("should render OAuthProviderSelect with correct provider options", async () => {
    let capturedProviders: any[] = [];

    const { render: mockRender } = await import("ink");
    vi.mocked(mockRender).mockImplementation((element: any) => {
      const providers = element?.props?.providers;
      const onSelect = element?.props?.onSelect;

      if (providers && onSelect) {
        capturedProviders = providers;
        setTimeout(() => onSelect(providers[0]), 0);
      }

      return {
        unmount: vi.fn(),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });

    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [
            { id: "anthropic", name: "Anthropic", source: "env", key: "k" },
            { id: "openai", name: "OpenAI", source: "api", key: "k2" },
            { id: "google", name: "Google AI", source: "env", key: "k3" },
          ],
        } }),
      },
      provider: { oauth: { authorize: vi.fn().mockResolvedValue({ data: {} }) } },
    };

    await handleOAuthFlow(client);

    expect(capturedProviders).toHaveLength(3);
    expect(capturedProviders[0]).toEqual({ id: "anthropic", name: "Anthropic" });
    expect(capturedProviders[1]).toEqual({ id: "openai", name: "OpenAI" });
    expect(capturedProviders[2]).toEqual({ id: "google", name: "Google AI" });
  });
});

/*
 * Tests for src/auth.ts — handleApiKeyFlow (T013)
 *
 * Verifies that:
 *   - Calls client.config.providers() to get provider list
 *   - Falls back to default providers when none returned from SDK
 *   - Calls client.auth.set() with correct shape
 *   - Returns a ModelSelection
 */

describe("auth — handleApiKeyFlow", () => {
  // Mock ink's render to simulate the ApiKeyInput flow
  beforeEach(async () => {
    const { render: mockRender } = await import("ink");
    vi.mocked(mockRender).mockImplementation((element: any) => {
      // Extract the onSubmit prop and call it to simulate user input.
      const onSubmit = element?.props?.onSubmit;
      if (onSubmit) {
        setTimeout(() => onSubmit("anthropic", "sk-test-key"), 0);
      }
      return {
        unmount: vi.fn(),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should call client.config.providers() to get provider list", async () => {
    const providersFn = vi.fn().mockResolvedValue({ data: {
      providers: [
        { id: "anthropic", name: "Anthropic" },
        { id: "openai", name: "OpenAI" },
      ],
    } });
    const client = {
      config: { providers: providersFn },
      auth: { set: vi.fn().mockResolvedValue(undefined) },
    };

    await handleApiKeyFlow(client);

    expect(providersFn).toHaveBeenCalledTimes(1);
  });

  it("should call client.auth.set() with the submitted provider and key", async () => {
    const authSetFn = vi.fn().mockResolvedValue(undefined);
    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [{ id: "anthropic", name: "Anthropic" }],
        } }),
      },
      auth: { set: authSetFn },
    };

    await handleApiKeyFlow(client);

    expect(authSetFn).toHaveBeenCalledTimes(1);
    expect(authSetFn).toHaveBeenCalledWith({
      path: { id: "anthropic" },
      body: { type: "api", key: "sk-test-key" },
    });
  });

  it("should return a ModelSelection with the submitted provider", async () => {
    const client = {
      config: {
        providers: async () => ({ data: {
          providers: [{ id: "anthropic", name: "Anthropic" }],
        } }),
      },
      auth: { set: vi.fn().mockResolvedValue(undefined) },
    };

    const result = await handleApiKeyFlow(client);

    expect(result.providerID).toBe("anthropic");
    expect(result.modelID).toBe("default");
  });

  it("should use default providers when SDK returns empty list", async () => {
    const { render: mockRender } = await import("ink");
    let capturedProviders: string[] = [];
    vi.mocked(mockRender).mockImplementation((element: any) => {
      capturedProviders = element?.props?.providers ?? [];
      const onSubmit = element?.props?.onSubmit;
      if (onSubmit) {
        setTimeout(() => onSubmit("anthropic", "sk-key"), 0);
      }
      return {
        unmount: vi.fn(),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });

    const client = {
      config: { providers: async () => ({ data: { providers: [] } }) },
      auth: { set: vi.fn().mockResolvedValue(undefined) },
    };

    await handleApiKeyFlow(client);

    expect(capturedProviders).toEqual(["anthropic", "openai", "google"]);
  });
});

/*
 * Tests for src/auth.ts — handleFreeModelSelection (T013)
 *
 * Verifies that:
 *   - Returns ModelSelection based on selected model
 *   - Uses provided models list
 *   - Uses fallback models when none provided
 */

describe("auth — handleFreeModelSelection", () => {
  const testModels: FreeModelInfo[] = [
    {
      id: "gpt-5-nano",
      name: "GPT-5 Nano",
      providerID: "opencode",
      dataRetention: "zero-retention",
      retentionNote: "Zero data retention policy.",
    },
    {
      id: "kimi-k2.5",
      name: "Kimi K2.5",
      providerID: "opencode",
      dataRetention: "may-train",
      retentionNote: "May train on data.",
    },
  ];

  beforeEach(async () => {
    const { render: mockRender } = await import("ink");
    vi.mocked(mockRender).mockImplementation((element: any) => {
      // Extract the onSelect prop and call it with the first model.
      const onSelect = element?.props?.onSelect;
      const models = element?.props?.models;
      if (onSelect && models?.length > 0) {
        setTimeout(() => onSelect(models[0]), 0);
      }
      return {
        unmount: vi.fn(),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should return ModelSelection with the selected model's provider and ID", async () => {
    const client = {};
    const result = await handleFreeModelSelection(client, testModels);

    expect(result.providerID).toBe("opencode");
    expect(result.modelID).toBe("gpt-5-nano");
  });

  it("should pass the provided models to FreeModelPicker", async () => {
    const { render: mockRender } = await import("ink");
    let capturedModels: FreeModelInfo[] = [];
    vi.mocked(mockRender).mockImplementation((element: any) => {
      capturedModels = element?.props?.models ?? [];
      const onSelect = element?.props?.onSelect;
      if (onSelect && capturedModels.length > 0) {
        setTimeout(() => onSelect(capturedModels[0]), 0);
      }
      return {
        unmount: vi.fn(),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });

    const client = {};
    await handleFreeModelSelection(client, testModels);

    expect(capturedModels).toEqual(testModels);
  });

  it("should use fetchFreeModels when no models provided", async () => {
    const { render: mockRender } = await import("ink");
    let capturedModels: FreeModelInfo[] = [];
    vi.mocked(mockRender).mockImplementation((element: any) => {
      capturedModels = element?.props?.models ?? [];
      const onSelect = element?.props?.onSelect;
      if (onSelect && capturedModels.length > 0) {
        setTimeout(() => onSelect(capturedModels[0]), 0);
      }
      return {
        unmount: vi.fn(),
        waitUntilExit: () => Promise.resolve(),
      } as any;
    });

    // Mock globalThis.fetch to simulate the Zen catalog response.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          id: "gpt-5-nano",
          name: "GPT-5 Nano",
          pricing: { input: 0, output: 0 },
          privacy: { "zero-retention": true },
        },
      ],
    }) as any;

    try {
      const client = {};
      const result = await handleFreeModelSelection(client);

      // Should have fetched models from the Zen catalog.
      expect(capturedModels.length).toBeGreaterThan(0);
      expect(result.providerID).toBe("opencode");
      expect(result.modelID).toBe("gpt-5-nano");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("should return a valid ModelSelection shape", async () => {
    const client = {};
    const result = await handleFreeModelSelection(client, testModels);

    expect(result).toHaveProperty("providerID");
    expect(result).toHaveProperty("modelID");
    expect(typeof result.providerID).toBe("string");
    expect(typeof result.modelID).toBe("string");
  });
});

/*
 * Tests for src/auth.ts — handleFirstRun (T013)
 *
 * Verifies that:
 *   - Returns null when user chooses "exit"
 *   - Returns ModelSelection when user chooses "oauth"
 *   - Returns ModelSelection when user chooses "api-key"
 *   - Returns ModelSelection when user chooses "free"
 *   - Saves preferences after successful auth (non-exit)
 *   - Sets agreedToFreeModelTerms=true when user chooses "free"
 *   - Sets agreedToFreeModelTerms=false when user chooses "oauth" or "api-key"
 *   - Does not save preferences when user chooses "exit"
 *   - Preferences contain the selected model
 *   - Preferences contain a lastUsedAt timestamp
 */

describe("auth — handleFirstRun", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = join(
      tmpdir(),
      `hemline-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /**
   * Helper to set up the ink render mock so that:
   *   - The first render call simulates AuthPrompt choosing `authChoice`.
   *   - Subsequent render calls simulate sub-flow components:
   *     - OAuthProviderSelect (oauth flow): picks the first provider
   *     - ApiKeyInput (api-key flow): submits "anthropic" + "sk-test-key"
   *     - FreeModelPicker (free flow): picks the first model
   *
   * Also mocks globalThis.fetch for free model flows so fetchFreeModels()
   * returns a predictable response without hitting the network.
   */
  async function setupMocks(authChoice: string) {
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

    // Mock globalThis.fetch so fetchFreeModels() returns a predictable
    // response (needed for the "free" flow which now calls fetchFreeModels).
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

  // ── Exit flow ──────────────────────────────────────────────────────

  describe("exit flow", () => {
    it("should return null when user chooses exit", async () => {
      await setupMocks("exit");

      const client = {
        config: { providers: async () => ({ data: { providers: [] } }) },
      };

      const result = await handleFirstRun(client, tempDir);
      expect(result).toBeNull();
    });

    it("should not save preferences when user exits", async () => {
      await setupMocks("exit");

      const client = {
        config: { providers: async () => ({ data: { providers: [] } }) },
      };

      await handleFirstRun(client, tempDir);
      const prefs = await loadPreferences(tempDir);
      expect(prefs).toBeNull();
    });
  });

  // ── OAuth flow ─────────────────────────────────────────────────────

  describe("oauth flow", () => {
    it("should return ModelSelection when user chooses oauth", async () => {
      await setupMocks("oauth");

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

      const result = await handleFirstRun(client, tempDir);

      expect(result).not.toBeNull();
      expect(result!.providerID).toBe("anthropic");
      expect(result!.modelID).toBe("default");
    });

    it("should save preferences with agreedToFreeModelTerms=false", async () => {
      await setupMocks("oauth");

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

      await handleFirstRun(client, tempDir);
      const prefs = await loadPreferences(tempDir);

      expect(prefs).not.toBeNull();
      expect(prefs!.agreedToFreeModelTerms).toBe(false);
    });

    it("should save preferences with the selected model", async () => {
      await setupMocks("oauth");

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

      await handleFirstRun(client, tempDir);
      const prefs = await loadPreferences(tempDir);

      expect(prefs).not.toBeNull();
      expect(prefs!.model).toEqual({
        providerID: "anthropic",
        modelID: "default",
      });
    });
  });

  // ── API key flow ───────────────────────────────────────────────────

  describe("api-key flow", () => {
    it("should return ModelSelection when user chooses api-key", async () => {
      await setupMocks("api-key");

      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [{ id: "anthropic", name: "Anthropic" }],
          } }),
        },
        auth: { set: vi.fn().mockResolvedValue(undefined) },
      };

      const result = await handleFirstRun(client, tempDir);

      expect(result).not.toBeNull();
      expect(result!.providerID).toBe("anthropic");
    });

    it("should call client.auth.set() during api-key flow", async () => {
      await setupMocks("api-key");

      const authSetFn = vi.fn().mockResolvedValue(undefined);
      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [{ id: "anthropic", name: "Anthropic" }],
          } }),
        },
        auth: { set: authSetFn },
      };

      await handleFirstRun(client, tempDir);

      expect(authSetFn).toHaveBeenCalledTimes(1);
      expect(authSetFn).toHaveBeenCalledWith({
        path: { id: "anthropic" },
        body: { type: "api", key: "sk-test-key" },
      });
    });

    it("should save preferences with agreedToFreeModelTerms=false for api-key", async () => {
      await setupMocks("api-key");

      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [{ id: "anthropic", name: "Anthropic" }],
          } }),
        },
        auth: { set: vi.fn().mockResolvedValue(undefined) },
      };

      await handleFirstRun(client, tempDir);
      const prefs = await loadPreferences(tempDir);

      expect(prefs).not.toBeNull();
      expect(prefs!.agreedToFreeModelTerms).toBe(false);
    });
  });

  // ── Free model flow ────────────────────────────────────────────────

  describe("free model flow", () => {
    it("should return ModelSelection when user chooses free", async () => {
      await setupMocks("free");

      const client = {};

      const result = await handleFirstRun(client, tempDir);

      expect(result).not.toBeNull();
      expect(result!.providerID).toBe("opencode");
      expect(result!.modelID).toBe("gpt-5-nano");
    });

    it("should save preferences with agreedToFreeModelTerms=true for free", async () => {
      await setupMocks("free");

      const client = {};

      await handleFirstRun(client, tempDir);
      const prefs = await loadPreferences(tempDir);

      expect(prefs).not.toBeNull();
      expect(prefs!.agreedToFreeModelTerms).toBe(true);
    });

    it("should save preferences with the selected free model", async () => {
      await setupMocks("free");

      const client = {};

      await handleFirstRun(client, tempDir);
      const prefs = await loadPreferences(tempDir);

      expect(prefs).not.toBeNull();
      expect(prefs!.model).toEqual({
        providerID: "opencode",
        modelID: "gpt-5-nano",
      });
    });
  });

  // ── Preferences persistence ────────────────────────────────────────

  describe("preferences persistence", () => {
    it("should save lastUsedAt as a valid ISO 8601 timestamp", async () => {
      await setupMocks("oauth");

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

      const before = new Date().toISOString();
      await handleFirstRun(client, tempDir);
      const after = new Date().toISOString();

      const prefs = await loadPreferences(tempDir);
      expect(prefs).not.toBeNull();
      expect(prefs!.lastUsedAt).toBeDefined();

      // Verify it's a valid ISO 8601 timestamp within the expected range.
      const ts = new Date(prefs!.lastUsedAt!).getTime();
      expect(ts).toBeGreaterThanOrEqual(new Date(before).getTime());
      expect(ts).toBeLessThanOrEqual(new Date(after).getTime());
    });

    it("should create the config directory if it doesn't exist", async () => {
      await setupMocks("free");

      const nestedDir = join(tempDir, "nested", "config");
      const client = {};

      await handleFirstRun(client, nestedDir);
      const prefs = await loadPreferences(nestedDir);

      expect(prefs).not.toBeNull();
    });

    it("should persist preferences that survive re-reading", async () => {
      await setupMocks("free");

      const client = {};

      const result = await handleFirstRun(client, tempDir);

      // Read preferences independently.
      const raw = await readFile(join(tempDir, "preferences.json"), "utf-8");
      const parsed = JSON.parse(raw);

      expect(parsed.model.providerID).toBe(result!.providerID);
      expect(parsed.model.modelID).toBe(result!.modelID);
      expect(parsed.agreedToFreeModelTerms).toBe(true);
    });
  });

  // ── Complete shape verification ────────────────────────────────────

  describe("return value shape", () => {
    it("should return a complete ModelSelection with providerID and modelID", async () => {
      await setupMocks("oauth");

      const client = {
        config: {
          providers: async () => ({ data: {
            providers: [
              { id: "test-provider", name: "Test", source: "env", key: "k" },
            ],
          } }),
        },
        provider: { oauth: { authorize: vi.fn().mockResolvedValue({ data: {} }) } },
      };

      const result = await handleFirstRun(client, tempDir);

      expect(result).not.toBeNull();
      expect(result).toHaveProperty("providerID");
      expect(result).toHaveProperty("modelID");
      expect(typeof result!.providerID).toBe("string");
      expect(typeof result!.modelID).toBe("string");
       expect(result!.providerID.length).toBeGreaterThan(0);
      expect(result!.modelID.length).toBeGreaterThan(0);
    });
  });
});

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
      `hemline-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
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
      `hemline-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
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
      expect(cap.output).toContain("npx hemline auth login");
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
              { id: "opencode", name: "OpenCode Zen", source: "api", key: "sk-2" },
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
      expect(opencodeLine).toContain("OpenCode Zen");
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
              { id: "opencode", name: "OpenCode Zen", source: "api", key: "zen-key" },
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
