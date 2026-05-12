import { describe, it, expect, vi } from "vitest";
import { resolveActualModel } from "../../../src/auth.js";
import type { ModelSelection } from "../../../src/types.js";

/*
 * Tests for src/auth.ts — resolveActualModel
 *
 * Verifies that:
 *   - Default model ("opencode/default") resolves to actual connected provider model
 *   - Explicit models get human-readable names from provider metadata
 *   - Falls back to capitalized-ID labels when provider/model not found
 *   - Falls back gracefully when client.provider.list() throws
 *   - Connected provider names resolve from metadata
 */

function createMockClient(
  opts: {
    all?: any[];
    default?: Record<string, string>;
    connected?: string[];
  } = {},
) {
  return {
    provider: {
      list: vi.fn().mockResolvedValue({
        data: {
          all: opts.all ?? [],
          default: opts.default ?? {},
          connected: opts.connected ?? [],
        },
      }),
    },
  };
}

describe("auth — resolveActualModel", () => {
  describe("default model resolution", () => {
    it("should resolve opencode/default to the first connected provider's actual model", async () => {
      const client = createMockClient({
        all: [
          {
            id: "github-copilot",
            name: "GitHub Copilot",
            models: { "claude-opus-4-6": { name: "Claude Opus 4.6" } },
          },
        ],
        default: { "github-copilot": "claude-opus-4-6" },
        connected: ["github-copilot"],
      });
      const model: ModelSelection = { providerID: "opencode", modelID: "default" };
      const result = await resolveActualModel(client, model);
      expect(result.modelLabel).toBe("Claude Opus 4.6");
      expect(result.providerLabel).toBe("GitHub Copilot");
    });

    it("should resolve non-opencode provider default via the default map", async () => {
      const client = createMockClient({
        all: [
          {
            id: "anthropic",
            name: "Anthropic",
            models: { "claude-sonnet-4": { name: "Claude Sonnet 4" } },
          },
        ],
        default: { "anthropic": "claude-sonnet-4" },
      });
      const model: ModelSelection = { providerID: "anthropic", modelID: "default" };
      const result = await resolveActualModel(client, model);
      expect(result.modelLabel).toBe("Claude Sonnet 4");
      expect(result.providerLabel).toBe("Anthropic");
    });

    it("should skip connected providers without a default map entry", async () => {
      const client = createMockClient({
        all: [
          { id: "no-default", name: "No Default", models: {} },
          {
            id: "github-copilot",
            name: "GitHub Copilot",
            models: { "claude-opus-4-6": { name: "Claude Opus 4.6" } },
          },
        ],
        default: { "github-copilot": "claude-opus-4-6" },
        connected: ["no-default", "github-copilot"],
      });
      const model: ModelSelection = { providerID: "opencode", modelID: "default" };
      const result = await resolveActualModel(client, model);
      expect(result.modelLabel).toBe("Claude Opus 4.6");
      expect(result.providerLabel).toBe("GitHub Copilot");
    });

    it("should fall back to capitalized ID labels when default model has no metadata", async () => {
      const client = createMockClient({
        all: [],
        default: { "anthropic": "claude-sonnet-4" },
      });
      const model: ModelSelection = { providerID: "anthropic", modelID: "default" };
      const result = await resolveActualModel(client, model);
      expect(result.modelLabel).toBe("anthropic/claude-sonnet-4");
      expect(result.providerLabel).toBe("Anthropic");
    });
  });

  describe("explicit model lookup", () => {
    it("should return human-readable names for an explicit model", async () => {
      const client = createMockClient({
        all: [
          {
            id: "anthropic",
            name: "Anthropic",
            models: { "claude-sonnet-4": { name: "Claude Sonnet 4" } },
          },
        ],
      });
      const model: ModelSelection = { providerID: "anthropic", modelID: "claude-sonnet-4" };
      const result = await resolveActualModel(client, model);
      expect(result.modelLabel).toBe("Claude Sonnet 4");
      expect(result.providerLabel).toBe("Anthropic");
    });

    it("should fall back to providerID/modelID when model is not in metadata", async () => {
      const client = createMockClient({
        all: [{ id: "anthropic", name: "Anthropic", models: {} }],
      });
      const model: ModelSelection = { providerID: "anthropic", modelID: "unknown-model" };
      const result = await resolveActualModel(client, model);
      expect(result.modelLabel).toBe("anthropic/unknown-model");
      expect(result.providerLabel).toBe("Anthropic");
    });

    it("should fall back to capitalized provider ID when provider is not in metadata", async () => {
      const client = createMockClient({ all: [] });
      const model: ModelSelection = { providerID: "anthropic", modelID: "claude-sonnet-4" };
      const result = await resolveActualModel(client, model);
      expect(result.modelLabel).toBe("anthropic/claude-sonnet-4");
      expect(result.providerLabel).toBe("Anthropic");
    });
  });

  describe("provider not found fallback", () => {
    it("should return fallback labels when model is undefined", async () => {
      const client = createMockClient();
      const result = await resolveActualModel(client, undefined);
      expect(result.modelLabel).toBe("default");
      expect(result.providerLabel).toBe("Default");
      expect(client.provider.list).not.toHaveBeenCalled();
    });

    it("should capitalize multi-word provider IDs correctly", async () => {
      const client = createMockClient({ all: [] });
      const model: ModelSelection = { providerID: "github-copilot", modelID: "some-model" };
      const result = await resolveActualModel(client, model);
      expect(result.providerLabel).toBe("Github-copilot");
    });
  });

  describe("API failure fallback", () => {
    it("should return fallback labels when client.provider.list() rejects", async () => {
      const client = {
        provider: {
          list: vi.fn().mockRejectedValue(new Error("connection failed")),
        },
      };
      const model: ModelSelection = { providerID: "anthropic", modelID: "claude-sonnet-4" };

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      let warnCalls: unknown[][] = [];
      let result: { modelLabel: string; providerLabel: string };
      try {
        result = await resolveActualModel(client, model);
      } finally {
        warnCalls = warnSpy.mock.calls.map((c) => [...c]);
        warnSpy.mockRestore();
      }

      expect(result.modelLabel).toBe("anthropic/claude-sonnet-4");
      expect(result.providerLabel).toBe("Anthropic");
      const warnings = warnCalls
        .map((c) => String(c[0]))
        .filter((s) => s.includes("resolveActualModel") && s.includes("connection failed"));
      expect(warnings.length).toBeGreaterThan(0);
    });

    it("should return fallback when provider.list() throws for default model", async () => {
      const client = {
        provider: {
          list: vi.fn().mockRejectedValue(new Error("connection failed")),
        },
      };
      const model: ModelSelection = { providerID: "opencode", modelID: "default" };
      const result = await resolveActualModel(client, model);
      expect(result.modelLabel).toBe("opencode/default");
      expect(result.providerLabel).toBe("Opencode");
    });
  });

  describe("connected provider name resolution", () => {
    it("should use connected provider's name from metadata when resolving opencode/default", async () => {
      const client = createMockClient({
        all: [
          {
            id: "github-copilot",
            name: "GitHub Copilot",
            models: { "gpt-5": { name: "GPT-5" } },
          },
        ],
        default: { "github-copilot": "gpt-5" },
        connected: ["github-copilot"],
      });
      const model: ModelSelection = { providerID: "opencode", modelID: "default" };
      const result = await resolveActualModel(client, model);
      expect(result.providerLabel).toBe("GitHub Copilot");
      expect(result.modelLabel).toBe("GPT-5");
    });

    it("should handle response without data wrapper", async () => {
      const client = {
        provider: {
          list: vi.fn().mockResolvedValue({
            all: [
              {
                id: "anthropic",
                name: "Anthropic",
                models: { "claude-sonnet-4": { name: "Claude Sonnet 4" } },
              },
            ],
            default: { "anthropic": "claude-sonnet-4" },
            connected: [],
          }),
        },
      };
      const model: ModelSelection = { providerID: "anthropic", modelID: "claude-sonnet-4" };
      const result = await resolveActualModel(client, model);
      expect(result.modelLabel).toBe("Claude Sonnet 4");
      expect(result.providerLabel).toBe("Anthropic");
    });

    it("should call client.provider.list() exactly once", async () => {
      const client = createMockClient({
        all: [
          {
            id: "anthropic",
            name: "Anthropic",
            models: { "claude-sonnet-4": { name: "Claude Sonnet 4" } },
          },
        ],
      });
      const model: ModelSelection = { providerID: "anthropic", modelID: "claude-sonnet-4" };
      await resolveActualModel(client, model);
      expect(client.provider.list).toHaveBeenCalledTimes(1);
    });
  });
});
