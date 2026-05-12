import { describe, it, expect, vi, beforeEach } from "vitest";
import { createServer } from "node:net";
import { findFreePort, isCliAvailable, requireCli, trackServer, untrackServer, startWithRetry } from "../../src/server-utils.js";

/*
 * Tests for src/server-utils.ts
 *
 * Covers:
 *   - findFreePort(): returns a valid, bindable port
 *   - trackServer() / untrackServer(): cleanup lifecycle
 */

// ── findFreePort ────────────────────────────────────────────────────────

describe("findFreePort", () => {
  it("should return a positive integer", async () => {
    const port = await findFreePort();
    expect(Number.isInteger(port)).toBe(true);
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThanOrEqual(65535);
  });

  it("should return a port that is actually bindable", async () => {
    const port = await findFreePort();

    // Verify we can bind to the returned port
    await new Promise<void>((resolve, reject) => {
      const srv = createServer();
      srv.listen(port, "127.0.0.1", () => {
        srv.close(() => resolve());
      });
      srv.on("error", reject);
    });
  });

  it("should return different ports on successive calls", async () => {
    const port1 = await findFreePort();
    const port2 = await findFreePort();
    expect(port1).not.toBe(port2);
  });
});

// ── trackServer / untrackServer ─────────────────────────────────────────

describe("trackServer / untrackServer", () => {
  beforeEach(() => {
    // Clear any tracked server between tests
    untrackServer();
  });

  it("should store the cleanup function", () => {
    const closeFn = vi.fn();
    trackServer(closeFn);

    // The function should not be called just by tracking
    expect(closeFn).not.toHaveBeenCalled();
  });

  it("should allow untracking without error when nothing is tracked", () => {
    expect(() => untrackServer()).not.toThrow();
  });

  it("should replace a previously tracked server", () => {
    const close1 = vi.fn();
    const close2 = vi.fn();

    trackServer(close1);
    trackServer(close2);

    // Emit a simulated exit event to trigger cleanup
    process.emit("exit", 0);

    // Only the latest should be called
    expect(close1).not.toHaveBeenCalled();
    expect(close2).toHaveBeenCalledOnce();
  });

  it("should call cleanup on process exit event", () => {
    const closeFn = vi.fn();
    trackServer(closeFn);

    process.emit("exit", 0);

    expect(closeFn).toHaveBeenCalledOnce();
  });

  it("should not call cleanup after untrackServer()", () => {
    const closeFn = vi.fn();
    trackServer(closeFn);
    untrackServer();

    process.emit("exit", 0);

    expect(closeFn).not.toHaveBeenCalled();
  });

  it("should only call cleanup once even if exit fires multiple times", () => {
    const closeFn = vi.fn();
    trackServer(closeFn);

    process.emit("exit", 0);
    process.emit("exit", 0);

    // First call clears the cleanup, second call is a no-op
    expect(closeFn).toHaveBeenCalledOnce();
  });

  it("should call cleanup on SIGINT signal", () => {
    const closeFn = vi.fn();
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
    trackServer(closeFn);

    process.emit("SIGINT", "SIGINT");

    expect(closeFn).toHaveBeenCalledOnce();
    // Should re-raise SIGINT
    expect(killSpy).toHaveBeenCalledWith(process.pid, "SIGINT");

    killSpy.mockRestore();
  });

  it("should call cleanup on SIGTERM signal", () => {
    const closeFn = vi.fn();
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
    trackServer(closeFn);

    process.emit("SIGTERM", "SIGTERM");

    expect(closeFn).toHaveBeenCalledOnce();
    expect(killSpy).toHaveBeenCalledWith(process.pid, "SIGTERM");

    killSpy.mockRestore();
  });

  it("should call cleanup on SIGHUP signal", () => {
    const closeFn = vi.fn();
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
    trackServer(closeFn);

    process.emit("SIGHUP", "SIGHUP");

    expect(closeFn).toHaveBeenCalledOnce();
    expect(killSpy).toHaveBeenCalledWith(process.pid, "SIGHUP");

    killSpy.mockRestore();
  });

  it("should call cleanup on uncaughtException", () => {
    const closeFn = vi.fn();
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    trackServer(closeFn);

    process.emit("uncaughtException", new Error("boom"));

    expect(closeFn).toHaveBeenCalledOnce();
    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
  });

  it("should call cleanup on unhandledRejection", () => {
    const closeFn = vi.fn();
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    trackServer(closeFn);

    const rejected = Promise.reject(new Error("rejected"));
    rejected.catch(() => {}); // Prevent unhandled rejection in test runner
    process.emit("unhandledRejection", new Error("rejected"), rejected);

    expect(closeFn).toHaveBeenCalledOnce();
    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
  });

  it("should not call cleanup on uncaughtException after untrackServer()", () => {
    const closeFn = vi.fn();
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    trackServer(closeFn);
    untrackServer();

    process.emit("uncaughtException", new Error("boom"));

    expect(closeFn).not.toHaveBeenCalled();
    // process.exit(1) is still called by the handler even with no cleanup
    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
  });

  it("should not call cleanup on unhandledRejection after untrackServer()", () => {
    const closeFn = vi.fn();
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    trackServer(closeFn);
    untrackServer();

    const rejected = Promise.reject(new Error("rejected"));
    rejected.catch(() => {}); // Prevent unhandled rejection in test runner
    process.emit("unhandledRejection", new Error("rejected"), rejected);

    expect(closeFn).not.toHaveBeenCalled();
    // process.exit(1) is still called by the handler even with no cleanup
    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
  });
});

// ── startWithRetry ──────────────────────────────────────────────────────

describe("startWithRetry", () => {
  it("should return the factory result on first success", async () => {
    const factory = vi.fn().mockResolvedValue({ port: 12345 });

    const result = await startWithRetry(factory);

    expect(result).toEqual({ port: 12345 });
    expect(factory).toHaveBeenCalledOnce();
  });

  it("should retry on EADDRINUSE and succeed on second attempt", async () => {
    const factory = vi.fn()
      .mockRejectedValueOnce(new Error("EADDRINUSE: address already in use"))
      .mockResolvedValueOnce({ port: 54321 });

    const result = await startWithRetry(factory);

    expect(result).toEqual({ port: 54321 });
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("should retry on 'port in use' variations", async () => {
    const factory = vi.fn()
      .mockRejectedValueOnce(new Error("port 8080 in use"))
      .mockResolvedValueOnce({ ok: true });

    const result = await startWithRetry(factory);

    expect(result).toEqual({ ok: true });
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("should retry on 'already listening' variations", async () => {
    const factory = vi.fn()
      .mockRejectedValueOnce(new Error("already listening on port 3000"))
      .mockResolvedValueOnce({ ok: true });

    const result = await startWithRetry(factory);

    expect(result).toEqual({ ok: true });
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("should propagate non-port-conflict errors immediately", async () => {
    const factory = vi.fn()
      .mockRejectedValue(new Error("ECONNREFUSED: connection refused"));

    await expect(startWithRetry(factory)).rejects.toThrow("ECONNREFUSED: connection refused");
    expect(factory).toHaveBeenCalledOnce();
  });

  it("should throw the last error after exhausting all attempts", async () => {
    const factory = vi.fn()
      .mockRejectedValue(new Error("EADDRINUSE: address already in use"));

    await expect(startWithRetry(factory)).rejects.toThrow("EADDRINUSE: address already in use");
    expect(factory).toHaveBeenCalledTimes(3);
  });

  it("should respect a custom maxAttempts", async () => {
    const factory = vi.fn()
      .mockRejectedValue(new Error("EADDRINUSE: address already in use"));

    await expect(startWithRetry(factory, 5)).rejects.toThrow("EADDRINUSE");
    expect(factory).toHaveBeenCalledTimes(5);
  });

  it("should succeed on the last allowed attempt", async () => {
    const factory = vi.fn()
      .mockRejectedValueOnce(new Error("EADDRINUSE"))
      .mockRejectedValueOnce(new Error("EADDRINUSE"))
      .mockResolvedValueOnce({ recovered: true });

    const result = await startWithRetry(factory);

    expect(result).toEqual({ recovered: true });
    expect(factory).toHaveBeenCalledTimes(3);
  });

  it("should not retry on non-Error thrown values that are not port conflicts", async () => {
    const factory = vi.fn().mockRejectedValue("some string error");

    await expect(startWithRetry(factory)).rejects.toBe("some string error");
    expect(factory).toHaveBeenCalledOnce();
  });

  it("should retry on non-Error thrown values that match port conflict pattern", async () => {
    const factory = vi.fn()
      .mockRejectedValueOnce("EADDRINUSE: port taken")
      .mockResolvedValueOnce({ ok: true });

    const result = await startWithRetry(factory);

    expect(result).toEqual({ ok: true });
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("should work with maxAttempts of 1 (no retries)", async () => {
    const factory = vi.fn()
      .mockRejectedValue(new Error("EADDRINUSE"));

    await expect(startWithRetry(factory, 1)).rejects.toThrow("EADDRINUSE");
    expect(factory).toHaveBeenCalledOnce();
  });
});

// ── isCliAvailable ──────────────────────────────────────────────────────

describe("isCliAvailable", () => {
  it("returns true when the lookup succeeds", () => {
    const lookup = vi.fn().mockReturnValue("/usr/bin/opencode\n");
    expect(isCliAvailable("opencode", lookup)).toBe(true);
    const expectedFinder = process.platform === "win32" ? "where" : "which";
    expect(lookup).toHaveBeenCalledWith(expectedFinder, ["opencode"]);
  });

  it("returns false when the lookup throws", () => {
    const lookup = vi.fn(() => {
      throw new Error("not found");
    });
    expect(isCliAvailable("opencode", lookup)).toBe(false);
  });
});

// ── requireCli ──────────────────────────────────────────────────────────

describe("requireCli", () => {
  it("returns silently when the lookup succeeds", () => {
    const lookup = vi.fn().mockReturnValue("/usr/bin/opencode\n");
    expect(() => requireCli("opencode", undefined, lookup)).not.toThrow();
  });

  it("throws an actionable error when the lookup fails", () => {
    const lookup = vi.fn(() => {
      throw new Error("Command failed: which opencode");
    });
    expect(() => requireCli("opencode", undefined, lookup)).toThrow(
      /Required CLI "opencode" was not found on PATH\./,
    );
  });

  it("appends the install hint to the error message when provided", () => {
    const lookup = vi.fn(() => {
      throw new Error("not found");
    });
    expect(() =>
      requireCli("opencode", "Install with: npm i -g opencode-ai", lookup),
    ).toThrow(/Install with: npm i -g opencode-ai/);
  });
});
