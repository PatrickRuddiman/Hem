import { describe, it, expect, vi, beforeEach } from "vitest";
import { createServer } from "node:net";
import { findFreePort, trackServer, untrackServer } from "../../src/server-utils.js";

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
});
