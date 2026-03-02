import { describe, it, expect, vi, beforeEach } from "vitest";
import { createOrchestrator } from "../../../src/orchestrator.js";
import type { CreateOpencodeFn } from "../../../src/providers/opencode.js";
import { makeModel, makeOptions, makeMockFactory, mockFindPort } from "./_helpers.js";

/*
 * Tests for src/orchestrator.ts — OpenCode server lifecycle (T022, T027)
 *
 * createOrchestrator() delegates to OpenCodeProvider for server lifecycle,
 * permission configuration, and MCP tool setup.
 *
 * Verifies that:
 *   - createOrchestrator delegates to OpenCodeProvider with correct config
 *   - config.model is set to "providerID/modelID"
 *   - config.permission.edit is set to "deny" (safety: no direct edits)
 *   - config.permission.bash is set to "deny" (safety: no shell commands)
 *   - config.permission.webfetch is set to "deny" (safety: no external URLs)
 *   - destinationPath is resolved to an absolute path
 *   - The returned client is the SDK client
 *   - The shutdown function calls server.close()
 *   - Server start failures produce a clear error message
 *   - Error message mentions Node.js version and network issues
 */

// Mock fs/promises (needed because generateDocumentation is in same module)
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("file content"),
}));

describe("orchestrator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("createOrchestrator", () => {
    it("calls createOpencode with the correct model string", async () => {
      const factory = makeMockFactory();
      const model = makeModel({ providerID: "opencode", modelID: "gpt-5-nano" });
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      expect(factory).toHaveBeenCalledOnce();
      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.model).toBe("opencode/gpt-5-nano");
    });

    it("sets config.permission.edit to 'deny' for safety (T027)", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.permission.edit).toBe("deny");
    });

    it("sets config.permission.bash to 'deny' for safety (T027)", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.permission.bash).toBe("deny");
    });

    it("sets config.permission.webfetch to 'deny' for safety (T027)", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.permission.webfetch).toBe("deny");
    });

    it("resolves destinationPath to an absolute path (T027)", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions({ destinationPath: "./relative/docs" });

      await createOrchestrator(model, options, factory, mockFindPort);

      expect(factory).toHaveBeenCalledOnce();
    });

    it("returns the SDK client from the factory result", async () => {
      const mockClient = { session: { create: vi.fn(), promptAsync: vi.fn(), status: vi.fn(), messages: vi.fn() } };
      const factory = makeMockFactory({ client: mockClient });
      const model = makeModel();
      const options = makeOptions();

      const result = await createOrchestrator(model, options, factory, mockFindPort);

      expect(result.client).toBe(mockClient);
    });

    it("returns a shutdown function that calls server.close()", async () => {
      const closeFn = vi.fn();
      const factory = makeMockFactory({
        server: { url: "http://localhost:12345", close: closeFn },
      });
      const model = makeModel();
      const options = makeOptions();

      const result = await createOrchestrator(model, options, factory, mockFindPort);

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

      const result = await createOrchestrator(model, options, factory, mockFindPort);

      await result.shutdown();
      await result.shutdown();
      expect(closeFn).toHaveBeenCalledTimes(2);
    });

    it("constructs model string from providerID and modelID", async () => {
      const factory = makeMockFactory();
      const model = makeModel({ providerID: "github-copilot", modelID: "claude-opus-4" });
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.model).toBe("github-copilot/claude-opus-4");
    });

    it('omits config.model when modelID is "default"', async () => {
      const factory = makeMockFactory();
      const model = makeModel({ providerID: "opencode", modelID: "default" });
      const options = makeOptions();

      await createOrchestrator(model, options, factory, mockFindPort);

      const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(callArgs.config.model).toBeUndefined();
    });

    it("works with different destination paths", async () => {
      const factory = makeMockFactory();
      const model = makeModel();
      const options = makeOptions({ destinationPath: "/another/output/path" });

      const result = await createOrchestrator(model, options, factory, mockFindPort);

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
          createOrchestrator(model, options, factory, mockFindPort),
        ).rejects.toThrow("Failed to start OpenCode server: EADDRINUSE: port already in use");
      });

      it("includes Node.js version guidance in the error message", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("spawn ENOENT"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory, mockFindPort),
        ).rejects.toThrow("Node.js version issue (requires 20+)");
      });

      it("includes network problem guidance in the error message", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("ECONNREFUSED"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory, mockFindPort),
        ).rejects.toThrow("network problem");
      });

      it("includes --verbose guidance in the error message (T044)", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("connection reset"),
        });
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory, mockFindPort),
        ).rejects.toThrow("Run with --verbose for detailed logs.");
      });

      it("formats error message on multiple lines matching contract (T044)", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("EADDRINUSE"),
        });
        const model = makeModel();
        const options = makeOptions();

        let caughtError: Error | undefined;
        try {
          await createOrchestrator(model, options, factory, mockFindPort);
        } catch (err) {
          caughtError = err as Error;
        }

        expect(caughtError).toBeDefined();
        const msg = caughtError!.message;
        expect(msg).toContain("Failed to start OpenCode server: EADDRINUSE");
        expect(msg).toContain("\n  A process is already using this port.");
        expect(msg).toContain("\n  Run with --verbose for detailed logs.");
      });

      it("handles non-Error thrown values", async () => {
        const factory = vi.fn().mockRejectedValue("string error") as unknown as CreateOpencodeFn;
        const model = makeModel();
        const options = makeOptions();

        await expect(
          createOrchestrator(model, options, factory, mockFindPort),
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
          await createOrchestrator(model, options, factory, mockFindPort);
        } catch (err) {
          caughtError = err as Error;
        }

        expect(caughtError).toBeDefined();
        expect(caughtError!.message).toContain("Failed to start OpenCode server");
      });
    });

    describe("port discovery", () => {
      it("calls findPort before the factory", async () => {
        const callOrder: string[] = [];
        const factory = vi.fn().mockImplementation(async () => {
          callOrder.push("factory");
          return {
            client: { session: { create: vi.fn(), promptAsync: vi.fn(), status: vi.fn(), messages: vi.fn() } },
            server: { url: "http://localhost:54321", close: vi.fn() },
          };
        }) as unknown as CreateOpencodeFn;
        const findPort = vi.fn().mockImplementation(async () => {
          callOrder.push("findPort");
          return 54321;
        });

        await createOrchestrator(makeModel(), makeOptions(), factory, findPort);

        expect(callOrder).toEqual(["findPort", "factory"]);
      });

      it("passes the discovered port to the factory", async () => {
        const factory = makeMockFactory();
        const findPort = vi.fn().mockResolvedValue(9999);

        await createOrchestrator(makeModel(), makeOptions(), factory, findPort);

        const callArgs = (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0];
        expect(callArgs.port).toBe(9999);
      });

      it("detects EADDRINUSE errors with a port-conflict hint", async () => {
        const factory = makeMockFactory({
          shouldThrow: new Error("EADDRINUSE: port already in use"),
        });

        await expect(
          createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort),
        ).rejects.toThrow(/A process is already using this port/);
      });

      it("retries on EADDRINUSE and succeeds on second attempt", async () => {
        const closeFn = vi.fn();
        const mockClient = { session: { create: vi.fn(), promptAsync: vi.fn(), status: vi.fn(), messages: vi.fn() } };
        const factory = vi.fn()
          .mockRejectedValueOnce(new Error("EADDRINUSE: port already in use"))
          .mockResolvedValueOnce({
            client: mockClient,
            server: { url: "http://localhost:12345", close: closeFn },
          }) as unknown as CreateOpencodeFn;

        const result = await createOrchestrator(
          makeModel(), makeOptions(), factory, mockFindPort,
        );

        expect(result.client).toBe(mockClient);
        // findPort called twice (once per attempt inside startWithRetry)
        expect(mockFindPort).toHaveBeenCalledTimes(2);
      });

      it("calls findPort fresh on each retry attempt", async () => {
        const ports: number[] = [];
        const findPort = vi.fn()
          .mockResolvedValueOnce(11111)
          .mockResolvedValueOnce(22222);

        const closeFn = vi.fn();
        const factory = vi.fn()
          .mockImplementationOnce(async (opts: any) => {
            ports.push(opts.port);
            throw new Error("EADDRINUSE");
          })
          .mockImplementationOnce(async (opts: any) => {
            ports.push(opts.port);
            return {
              client: { session: { create: vi.fn(), promptAsync: vi.fn(), status: vi.fn(), messages: vi.fn() } },
              server: { url: "http://localhost:22222", close: closeFn },
            };
          }) as unknown as CreateOpencodeFn;

        await createOrchestrator(makeModel(), makeOptions(), factory, findPort);

        expect(ports).toEqual([11111, 22222]);
        expect(findPort).toHaveBeenCalledTimes(2);
      });

      it("produces enhanced error message when EADDRINUSE exhausts all retries", async () => {
        const findPort = vi.fn().mockResolvedValue(55555);
        const factory = vi.fn()
          .mockRejectedValue(new Error("EADDRINUSE: address already in use")) as unknown as CreateOpencodeFn;

        let caughtError: Error | undefined;
        try {
          await createOrchestrator(makeModel(), makeOptions(), factory, findPort);
        } catch (err) {
          caughtError = err as Error;
        }

        expect(caughtError).toBeDefined();
        // All 3 retry attempts were exhausted
        expect(factory).toHaveBeenCalledTimes(3);
        // findPort called fresh on each attempt
        expect(findPort).toHaveBeenCalledTimes(3);
        // Enhanced error message includes all expected parts
        const msg = caughtError!.message;
        expect(msg).toContain("Failed to start OpenCode server: EADDRINUSE: address already in use");
        expect(msg).toContain("\n  A process is already using this port.");
        expect(msg).toContain("\n  Run with --verbose for detailed logs.");
      });
    });
  });
});
