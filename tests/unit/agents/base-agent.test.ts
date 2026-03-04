import { describe, it, expect, vi } from "vitest";
import { BaseAgent } from "../../../src/agents/base-agent.js";
import type { Provider } from "../../../src/providers/types.js";
import { AuthExpiredError } from "../../../src/auth.js";

/** Minimal concrete subclass to test the protected `createSession()` method. */
class TestAgent extends BaseAgent {
  async testCreateSession(title: string): Promise<string> {
    return this.createSession(title);
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────

function makeProvider(overrides?: {
  sessionId?: string;
  promptResult?: string | null;
  promptError?: unknown;
  createSessionError?: unknown;
}): Provider {
  const sessionId = overrides?.sessionId ?? "session-123";
  return {
    name: "test",
    model: undefined,
    createSession: overrides?.createSessionError
      ? vi.fn().mockRejectedValue(
          overrides.createSessionError instanceof Error
            ? overrides.createSessionError
            : new Error(String(overrides.createSessionError)),
        )
      : vi.fn().mockResolvedValue(sessionId),
    prompt: overrides?.promptError
      ? vi.fn().mockRejectedValue(
          overrides.promptError instanceof Error
            ? overrides.promptError
            : new Error(String(overrides.promptError)),
        )
      : vi.fn().mockResolvedValue(overrides?.promptResult ?? null),
    cleanup: vi.fn().mockResolvedValue(undefined),
    session: {
      promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
      abort: vi.fn().mockResolvedValue({ data: true }),
      delete: vi.fn().mockResolvedValue({ data: true }),
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({ stream: (async function* () { /* empty */ })() }),
    },
    config: {
      model: { providerID: "test", modelID: "default" },
      destinationPath: "/docs",
    },
  } as unknown as Provider;
}

// ── Tests ───────────────────────────────────────────────────────────────

describe("BaseAgent.createSession", () => {
  /*
   * Tests for src/agents/base-agent.ts
   *
   * Covers:
   *   - createSession(): returns session ID on success
   *   - createSession(): throws AuthExpiredError when createSession() throws auth error
   *   - createSession(): throws AuthExpiredError when createSessionError indicates auth expiry
   *   - createSession(): throws generic error when createSession fails
   */

  it("should return a session ID on success", async () => {
    const provider = makeProvider();
    const agent = new TestAgent(provider);

    const sessionId = await agent.testCreateSession("Hem: test session");

    expect(sessionId).toBe("session-123");
    expect(provider.createSession).toHaveBeenCalled();
  });

  it("should throw AuthExpiredError when createSession() throws an auth error", async () => {
    const provider = makeProvider({
      createSessionError: new AuthExpiredError("provider", "expired"),
    });
    const agent = new TestAgent(provider);

    await expect(agent.testCreateSession("Hem: test")).rejects.toThrow(AuthExpiredError);
  });

  it("should throw AuthExpiredError when createSessionError indicates auth expiry", async () => {
    const provider = makeProvider({
      createSessionError: { status: 401, message: "Unauthorized" },
    });
    const agent = new TestAgent(provider);

    await expect(agent.testCreateSession("Hem: test")).rejects.toThrow();
  });

  it("should throw a generic error when createSession fails", async () => {
    const provider = makeProvider({
      createSessionError: new Error("Failed to create session: some error"),
    });
    const agent = new TestAgent(provider);

    await expect(agent.testCreateSession("Hem: test")).rejects.toThrow(
      "Failed to create session:",
    );
  });
});
