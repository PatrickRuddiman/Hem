import { describe, it, expect, vi } from "vitest";
import {
  createOrchestrator,
} from "../../src/orchestrator.js";
import type {
  CreateOpencodeFn,
  OrchestratorOptions,
} from "../../src/orchestrator.js";
import type { ModelSelection } from "../../src/types.js";

/*
 * Tests for src/orchestrator.ts — OpenCode server lifecycle (T022)
 *
 * Verifies that:
 *   - createOrchestrator starts the OpenCode server with correct config
 *   - config.model is set to "providerID/modelID"
 *   - config.permission.edit is set to "allow"
 *   - config.permission.bash is set to "allow"
 *   - The returned client is the SDK client
 *   - The shutdown function calls server.close()
 *   - Server start failures produce a clear error message
 *   - Error message mentions Node.js version and network issues
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeModel(overrides?: Partial<ModelSelection>): ModelSelection {
  return {
    providerID: "anthropic",
    modelID: "claude-sonnet-4",
    ...overrides,
  };
}

function makeOptions(overrides?: Partial<OrchestratorOptions>): OrchestratorOptions {
  return {
    destinationPath: "/project/docs",
    ...overrides,
  };
}

/** Create a mock factory that simulates createOpencode(). */
function makeMockFactory(overrides?: {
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
      prompt: vi.fn(),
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

// ── Tests ────────────────────────────────────────────────────────────────

describe("orchestrator", () => {
  describe("createOrchestrator", () => {
    it("calls createOpencode with the correct model string", async () => {
      const factory = makeMockFactory();
      const model = makeModel({ providerID: "opencode", modelID: "gpt-5-nano" });
      const options = makeOptions();

      await createOrchestrator(model, options, factory);

      expect(factory).toHaveBeenCalledOnce();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.model).toBe("opencode/gpt-5-nano");
    });

    it("sets config.permission.edit to 'allow'", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions();

      await createOrchestrator(model, options, factory);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.permission.edit).toBe("allow");
    });

    it("sets config.permission.bash to 'allow'", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions();

      await createOrchestrator(model, options, factory);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.permission.bash).toBe("allow");
    });

    it("returns the SDK client from the factory result", async () => {
      const mockClient = { session: { create: vi.fn(), prompt: vi.fn() } };
      const factory = makeMockFactory({ client: mockClient });
      const model = makeModel();
      const options = makeOptions();

      const result = await createOrchestrator(model, options, factory);

      expect(result.client).toBe(mockClient);
    });

    it("returns a shutdown function that calls server.close()", async () => {
      const closeFn = vi.fn();
      const factory = makeMockFactory({
        server: { url: "http://localhost:12345", close: closeFn },
      });
      const model = makeModel();
      const options = makeOptions();

      const result = await createOrchestrator(model, options, factory);

      expect(closeFn).not.toHaveBeenCalled();
      await result.shutdown();
      expect(closeFn).toHaveBeenCalledOnce();
    });

    it("can call shutdown multiple times safely", async () => {
      const closeFn = vi.fn();
      const factory = makeMockFactory({
        server: { url: "http://localhost:12345", close: closeFn },
      });
      const model = makeModel();
      const options = makeOptions();

      const result = await createOrchestrator(model, options, factory);

      await result.shutdown();
      await result.shutdown();
      expect(closeFn).toHaveBeenCalledTimes(2);
    });

    it("constructs model string from providerID and modelID", async () => {
      const factory = makeMockFactory();
      const model = makeModel({ providerID: "github-copilot", modelID: "claude-opus-4" });
      const options = makeOptions();

      await createOrchestrator(model, options, factory);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.model).toBe("github-copilot/claude-opus-4");
    });

    it("works with different destination paths", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions({ destinationPath: "/another/output/path" });

      const result = await createOrchestrator(model, options, factory);

      // Should succeed regardless of destination path
      expect(result.client).toBeDefined();
      expect(result.shutdown).toBeInstanceOf(Function);
    });

    describe("error handling", () => {
      it("throws with a descriptive error when server fails to start", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("EADDRINUSE: port already in use"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory),
        ).rejects.toThrow("Failed to start OpenCode server: EADDRINUSE: port already in use");
      });

      it("includes Node.js version guidance in the error message", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("spawn ENOENT"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory),
        ).rejects.toThrow("Node.js version issue (requires 20+)");
      });

      it("includes network problem guidance in the error message", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("ECONNREFUSED"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory),
        ).rejects.toThrow("network problem");
      });

      it("handles non-Error thrown values", async () => {
        const factory = vi.fn().mockRejectedValue("string error") as unknown as CreateOpencodeFn;
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory),
        ).rejects.toThrow("Failed to start OpenCode server: string error");
      });

      it("does not return a client or shutdown on failure", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("timeout"),
        });
        const model = makeModel();
        const options = makeOptions();

        let caughtError: Error | undefined;
        try {
          await createOrchestrator(model, options, factory);
        } catch (err) {
          caughtError = err as Error;
        }

        expect(caughtError).toBeDefined();
        expect(caughtError!.message).toContain("Failed to start OpenCode server");
      });
    });
  });
});
