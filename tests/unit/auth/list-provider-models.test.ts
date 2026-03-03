import { describe, it, expect, vi } from "vitest";
import { listProviderModels } from "../../../src/auth.js";

/*
 * Tests for src/auth.ts — listProviderModels
 *
 * Verifies that:
 *   - Returns models sorted by name for a known provider
 *   - Returns [] when provider is not in the list
 *   - Returns [] when provider has no models map
 *   - Returns [] when models map is not an object
 *   - Returns [] when API call throws
 *   - Uses modelID as name fallback when name is missing
 */

describe("auth — listProviderModels", () => {
  /** Helper to create a mock client with a given providers array. */
  function createMockClient(allProviders: any[] = []) {
    return {
      provider: {
        list: vi.fn().mockResolvedValue({ data: { all: allProviders } }),
      },
    };
  }

  it("returns models sorted by name for a known provider", async () => {
    const client = createMockClient([
      {
        id: "anthropic",
        models: {
          "claude-sonnet-4": { name: "Claude Sonnet 4" },
          "claude-opus-4-6": { name: "Claude Opus 4.6" },
          "claude-haiku-4": { name: "Claude Haiku 4" },
        },
      },
    ]);

    const result = await listProviderModels(client, "anthropic");

    expect(result).toEqual([
      { id: "claude-haiku-4", name: "Claude Haiku 4" },
      { id: "claude-opus-4-6", name: "Claude Opus 4.6" },
      { id: "claude-sonnet-4", name: "Claude Sonnet 4" },
    ]);
  });

  it("returns [] when provider is not in the list", async () => {
    const client = createMockClient([
      { id: "openai", models: { "gpt-4": { name: "GPT-4" } } },
    ]);

    const result = await listProviderModels(client, "anthropic");

    expect(result).toEqual([]);
  });

  it("returns [] when provider has no models map", async () => {
    const client = createMockClient([{ id: "anthropic" }]);

    const result = await listProviderModels(client, "anthropic");

    expect(result).toEqual([]);
  });

  it("returns [] when models map is not an object", async () => {
    const client = createMockClient([{ id: "anthropic", models: null }]);

    const result = await listProviderModels(client, "anthropic");

    expect(result).toEqual([]);
  });

  it("returns [] when API call throws", async () => {
    const client = {
      provider: {
        list: vi.fn().mockRejectedValue(new Error("network error")),
      },
    };

    const result = await listProviderModels(client, "anthropic");

    expect(result).toEqual([]);
  });

  it("uses modelID as name fallback when name is missing", async () => {
    const client = createMockClient([
      {
        id: "anthropic",
        models: {
          "claude-sonnet-4": {},
          "claude-haiku-4": { name: "Claude Haiku 4" },
        },
      },
    ]);

    const result = await listProviderModels(client, "anthropic");

    expect(result).toEqual([
      { id: "claude-haiku-4", name: "Claude Haiku 4" },
      { id: "claude-sonnet-4", name: "claude-sonnet-4" },
    ]);
  });

  it("handles response without data wrapper", async () => {
    const client = {
      provider: {
        list: vi.fn().mockResolvedValue({
          all: [{ id: "anthropic", models: { "claude-sonnet-4": { name: "Claude Sonnet 4" } } }],
        }),
      },
    };

    const result = await listProviderModels(client, "anthropic");

    expect(result).toEqual([{ id: "claude-sonnet-4", name: "Claude Sonnet 4" }]);
  });
});
