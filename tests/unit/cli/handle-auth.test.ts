import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { handleAuth } from "../../../src/index.js";
import { createMockDeps } from "./_helpers.js";

/*
 * Tests for src/index.ts — handleAuth (T017)
 *
 * Verifies that:
 *   - handleAuth dispatches to handleAuthLogin/handleAuthList/handleAuthLogout
 *   - Invalid auth actions are rejected with exitCode 2
 *   - Server is always closed (via finally block)
 *   - CLIOptions are constructed correctly
 */

describe("CLI entry point — handleAuth", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  // ── Invalid auth actions (no deps needed — exits before createOpencode) ─

  describe("invalid auth actions", () => {
    it("should reject unknown auth action with exitCode 2", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("foobar", undefined, deps);
      expect(result).toBeNull();
      expect(process.exitCode).toBe(2);
      // Should NOT call createOpencode (early exit)
      expect(deps.createOpencode).not.toHaveBeenCalled();
    });

    it("should write an error message for unknown auth action", async () => {
      const deps = createMockDeps();
      await handleAuth("invalid", undefined, deps);
      expect(stderrSpy).toHaveBeenCalledTimes(1);
      const msg = stderrSpy.mock.calls[0]![0] as string;
      expect(msg).toContain('Unknown auth action: "invalid"');
      expect(msg).toContain("login, list, logout");
    });
  });

  // ── Valid auth actions ─────────────────────────────────────────────

  describe("valid auth actions", () => {
    it("should accept 'login' and call handleAuthLogin", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("login", undefined, deps);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBe("login");
      expect(result!.command).toBe("auth");
      expect(deps.handleAuthLogin).toHaveBeenCalledTimes(1);
    });

    it("should accept 'list' and call handleAuthList", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("list", undefined, deps);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBe("list");
      expect(deps.handleAuthList).toHaveBeenCalledTimes(1);
    });

    it("should accept 'logout' and call handleAuthLogout", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("logout", undefined, deps);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBe("logout");
      expect(deps.handleAuthLogout).toHaveBeenCalledTimes(1);
    });

    it("should pass target to handleAuthLogout", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("logout", "anthropic", deps);
      expect(result).not.toBeNull();
      expect(result!.authTarget).toBe("anthropic");
      expect(deps.handleAuthLogout).toHaveBeenCalledWith(
        expect.anything(),
        "anthropic",
      );
    });

    it("should default to 'login' when no action is provided", async () => {
      const deps = createMockDeps();
      const result = await handleAuth(undefined, undefined, deps);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBeUndefined();
      // Should call handleAuthLogin as default
      expect(deps.handleAuthLogin).toHaveBeenCalledTimes(1);
    });
  });

  // ── T017: Server lifecycle ─────────────────────────────────────────

  describe("server lifecycle", () => {
    it("should start OpenCode server for auth operations", async () => {
      const deps = createMockDeps();
      await handleAuth("login", undefined, deps);
      expect(deps.createOpencode).toHaveBeenCalledTimes(1);
    });

    it("should close the server after successful auth operation", async () => {
      const deps = createMockDeps();
      await handleAuth("list", undefined, deps);

      const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(server.close).toHaveBeenCalledTimes(1);
    });

    it("should close the server even when auth handler throws", async () => {
      const deps = createMockDeps({
        handleAuthLogin: vi.fn().mockRejectedValue(new Error("auth error")),
      });

      await expect(handleAuth("login", undefined, deps)).rejects.toThrow("auth error");

      const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(server.close).toHaveBeenCalledTimes(1);
    });
  });

  // ── T017: Auth handler dispatch ────────────────────────────────────

  describe("auth handler dispatch", () => {
    it("should pass the SDK client to handleAuthLogin", async () => {
      const deps = createMockDeps();
      await handleAuth("login", undefined, deps);

      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.handleAuthLogin).toHaveBeenCalledWith(client);
    });

    it("should pass the SDK client and availability to handleAuthList", async () => {
      const deps = createMockDeps();
      await handleAuth("list", undefined, deps);

      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.handleAuthList).toHaveBeenCalledWith(
        client,
        undefined,
        undefined,
        { opencode: true, copilot: true },
      );
    });

    it("should pass the SDK client and target to handleAuthLogout", async () => {
      const deps = createMockDeps();
      await handleAuth("logout", "openai", deps);

      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.handleAuthLogout).toHaveBeenCalledWith(client, "openai");
    });

    it("should pass undefined target to handleAuthLogout when not specified", async () => {
      const deps = createMockDeps();
      await handleAuth("logout", undefined, deps);

      const { client } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
      expect(deps.handleAuthLogout).toHaveBeenCalledWith(client, undefined);
    });

    it("should NOT call login/list when action is 'logout'", async () => {
      const deps = createMockDeps();
      await handleAuth("logout", undefined, deps);

      expect(deps.handleAuthLogin).not.toHaveBeenCalled();
      expect(deps.handleAuthList).not.toHaveBeenCalled();
    });

    it("should NOT call login/logout when action is 'list'", async () => {
      const deps = createMockDeps();
      await handleAuth("list", undefined, deps);

      expect(deps.handleAuthLogin).not.toHaveBeenCalled();
      expect(deps.handleAuthLogout).not.toHaveBeenCalled();
    });
  });

  // ── CLIOptions construction ────────────────────────────────────────

  describe("CLIOptions construction", () => {
    it("should set command to 'auth'", async () => {
      const deps = createMockDeps();
      const result = await handleAuth("login", undefined, deps);
      expect(result!.command).toBe("auth");
    });
  });

  // ── Backbone availability ──────────────────────────────────────────

  describe("backbone availability", () => {
    it("`auth list` prints backbone status when opencode CLI is missing", async () => {
      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        const deps = createMockDeps({
          getBackboneAvailability: vi.fn().mockReturnValue({ opencode: false, copilot: true }),
        });

        await handleAuth("list", undefined, deps);

        expect(deps.createOpencode).not.toHaveBeenCalled();
        expect(deps.handleAuthList).not.toHaveBeenCalled();
        const out = stdoutSpy.mock.calls.map((c) => c[0]).join("");
        expect(out).toContain("Backbones:");
        expect(out).toMatch(/\u2717 opencode/);
        expect(out).toMatch(/\u2713 copilot/);
      } finally {
        stdoutSpy.mockRestore();
      }
    });

    it("`auth login` errors with install hint when opencode CLI is missing", async () => {
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: false, copilot: true }),
      });

      await handleAuth("login", undefined, deps);

      expect(deps.createOpencode).not.toHaveBeenCalled();
      expect(deps.handleAuthLogin).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(2);
      const msg = stderrSpy.mock.calls.map((c) => c[0]).join("");
      expect(msg).toContain("opencode");
      expect(msg).toContain("opencode-ai");
    });

    it("`auth logout` errors with install hint when opencode CLI is missing", async () => {
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: false, copilot: true }),
      });

      await handleAuth("logout", undefined, deps);

      expect(deps.createOpencode).not.toHaveBeenCalled();
      expect(deps.handleAuthLogout).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(2);
    });

    it("starts the opencode server normally when opencode CLI is available", async () => {
      const deps = createMockDeps({
        getBackboneAvailability: vi.fn().mockReturnValue({ opencode: true, copilot: false }),
      });

      await handleAuth("list", undefined, deps);

      expect(deps.createOpencode).toHaveBeenCalledTimes(1);
      expect(deps.handleAuthList).toHaveBeenCalledTimes(1);
    });
  });
});
