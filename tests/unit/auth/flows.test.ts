import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadPreferences,
  savePreferences,
  renderAndWait,
  handleOAuthFlow,
  handleApiKeyFlow,
  handleFreeModelSelection,
  handleFirstRun,
  fetchFreeModels,
} from "../../../src/auth.js";
import type { UserPreferences, FreeModelInfo, ModelSelection } from "../../../src/types.js";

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
