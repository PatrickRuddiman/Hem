import { describe, it, expect, vi } from "vitest";
import { runWithRetry } from "../../../src/orchestrator.js";
import { AuthExpiredError } from "../../../src/auth.js";

/*
 * Characterization tests for src/orchestrator.ts → runWithRetry().
 *
 * Pinned behavior:
 *   1. Succeeds first try → attempt called once; no logs.
 *   2. Throws AuthExpiredError → propagates immediately (no retry).
 *   3. Fails first try with non-auth error → retried once; succeeds → attempt called twice.
 *   4. Fails twice with non-auth errors → both attempted; final error rethrown.
 *   5. AuthExpiredError on retry → propagates.
 *   6. onRetry callback fires between attempts (only when there IS a retry).
 *   7. verbose() emits failure + retry-attempt-2 messages on first failure.
 *   8. verbose() emits "retry failed" message on second failure.
 *   9. label + targetId are interpolated into log messages.
 */

describe("runWithRetry", () => {
  it("returns the value when the attempt succeeds first try", async () => {
    const attempt = vi.fn().mockResolvedValue("ok");
    const onRetry = vi.fn();
    const verbose = vi.fn();

    const result = await runWithRetry(attempt, {
      label: "Exploration",
      targetId: "g1",
      verbose,
      onRetry,
    });

    expect(result).toBe("ok");
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
    expect(verbose).not.toHaveBeenCalled();
  });

  it("propagates AuthExpiredError without retrying", async () => {
    const authErr = new AuthExpiredError("github-copilot");
    const attempt = vi.fn().mockRejectedValueOnce(authErr);
    const onRetry = vi.fn();

    await expect(
      runWithRetry(attempt, {
        label: "Exploration",
        targetId: "g1",
        onRetry,
      }),
    ).rejects.toBe(authErr);

    expect(attempt).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("retries once on transient failure and returns the retried value", async () => {
    const attempt = vi
      .fn()
      .mockRejectedValueOnce(new Error("flaky"))
      .mockResolvedValueOnce("recovered");
    const onRetry = vi.fn();

    const result = await runWithRetry(attempt, {
      label: "Exploration",
      targetId: "g1",
      onRetry,
    });

    expect(result).toBe("recovered");
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("rethrows the retry error when both attempts fail with non-auth errors", async () => {
    const attempt = vi
      .fn()
      .mockRejectedValueOnce(new Error("first"))
      .mockRejectedValueOnce(new Error("second"));

    await expect(
      runWithRetry(attempt, { label: "Doc", targetId: "g2" }),
    ).rejects.toThrow("second");

    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("propagates AuthExpiredError raised during the retry attempt", async () => {
    const authErr = new AuthExpiredError("github-copilot");
    const attempt = vi
      .fn()
      .mockRejectedValueOnce(new Error("first"))
      .mockRejectedValueOnce(authErr);

    await expect(
      runWithRetry(attempt, { label: "Doc", targetId: "g2" }),
    ).rejects.toBe(authErr);

    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("calls onRetry exactly once before the second attempt", async () => {
    let callCount = 0;
    const onRetry = vi.fn(() => {
      // onRetry must fire BEFORE the retry runs
      expect(callCount).toBe(1);
    });
    const attempt = vi.fn(async () => {
      callCount++;
      if (callCount === 1) throw new Error("flaky");
      return "ok";
    });

    await runWithRetry(attempt, {
      label: "Exploration",
      targetId: "g1",
      onRetry,
    });

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(callCount).toBe(2);
  });

  it("emits failure + retry-attempt-2 verbose messages after first failure", async () => {
    const attempt = vi
      .fn()
      .mockRejectedValueOnce(new Error("flaky"))
      .mockResolvedValueOnce("ok");
    const verbose = vi.fn();

    await runWithRetry(attempt, {
      label: "Exploration",
      targetId: "auth-flow",
      verbose,
    });

    expect(verbose).toHaveBeenCalledWith(
      expect.stringContaining('Exploration failed for "auth-flow": flaky'),
    );
    expect(verbose).toHaveBeenCalledWith(
      expect.stringContaining('Retrying exploration for "auth-flow" (attempt 2)'),
    );
  });

  it("emits 'retry failed' verbose message after second failure", async () => {
    const attempt = vi
      .fn()
      .mockRejectedValueOnce(new Error("first"))
      .mockRejectedValueOnce(new Error("second"));
    const verbose = vi.fn();

    await expect(
      runWithRetry(attempt, {
        label: "Doc agent",
        targetId: "g3",
        verbose,
      }),
    ).rejects.toThrow("second");

    expect(verbose).toHaveBeenCalledWith(
      expect.stringContaining('Doc agent retry failed for "g3": second'),
    );
  });

  it("stringifies non-Error throwables in verbose messages", async () => {
    const attempt = vi
      .fn()
      .mockRejectedValueOnce("plain-string-error")
      .mockResolvedValueOnce("ok");
    const verbose = vi.fn();

    await runWithRetry(attempt, {
      label: "Exploration",
      targetId: "g1",
      verbose,
    });

    expect(verbose).toHaveBeenCalledWith(
      expect.stringContaining("plain-string-error"),
    );
  });
});
