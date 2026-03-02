import { vi } from "vitest";
import type { CreateOpencodeFn } from "../../../src/providers/opencode.js";
import type { OrchestratorOptions } from "../../../src/orchestrator.js";
import type { ModelSelection } from "../../../src/types.js";

export function makeModel(overrides?: Partial<ModelSelection>): ModelSelection {
  return {
    providerID: "anthropic",
    modelID: "claude-sonnet-4",
    ...overrides,
  };
}

export function makeOptions(overrides?: Partial<OrchestratorOptions>): OrchestratorOptions {
  return {
    destinationPath: "/project/docs",
    ...overrides,
  };
}

/** Create a mock factory that simulates createOpencode(). */
export function makeMockFactory(overrides?: {
  client?: unknown;
  server?: { url: string; close: ReturnType<typeof vi.fn> };
  shouldThrow?: Error;
}): CreateOpencodeFn {
  if (overrides?.shouldThrow) {
    return vi.fn().mockRejectedValue(overrides.shouldThrow) as unknown as CreateOpencodeFn;
  }

  const mockClient = overrides?.client ?? {
    session: {
      create: vi.fn(),
      promptAsync: vi.fn(),
      status: vi.fn(),
      messages: vi.fn(),
    },
  };

  const mockServer = overrides?.server ?? {
    url: "http://localhost:12345",
    close: vi.fn(),
  };

  return vi.fn().mockResolvedValue({
    client: mockClient,
    server: mockServer,
  }) as unknown as CreateOpencodeFn;
}

/** Mock findPort that returns a fixed port (avoids real port discovery in tests). */
export const mockFindPort = vi.fn().mockResolvedValue(54321);
