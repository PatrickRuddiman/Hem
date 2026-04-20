import { describe, it, expect, vi } from "vitest";
import {
  injectApiKey,
  classifyRetention,
  fetchFreeModels,
  ZenCatalogError,
  ZEN_CATALOG_URL,
  ZEN_FETCH_ERROR,
} from "../../../src/auth.js";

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
      expect(ZEN_FETCH_ERROR).toContain("Could not reach Opencode model catalog");
      expect(ZEN_FETCH_ERROR).toContain("npx @pruddiman/hem auth login");
    });

    it("should have multi-line ZEN_FETCH_ERROR matching contract format", () => {
      // Contract: lines 212-214 of cli-interface.md
      expect(ZEN_FETCH_ERROR).toContain("Could not reach Opencode model catalog.\n");
      expect(ZEN_FETCH_ERROR).toContain("Check your internet connection");
      expect(ZEN_FETCH_ERROR).toContain("npx @pruddiman/hem auth login\n");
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
        "Could not reach Opencode model catalog",
      );
    });

    it("should mention the auth login command in the error message", async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error("timeout"));

      await expect(fetchFreeModels(mockFetch as any)).rejects.toThrow(
        "npx @pruddiman/hem auth login",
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
    expect(lines[0]).toContain("Could not reach Opencode model catalog.");
    expect(lines[1]).toContain("Check your internet connection");
    expect(lines[2]).toContain("npx @pruddiman/hem auth login");
  });
});
