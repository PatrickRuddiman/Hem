import { describe, it, expect, vi } from "vitest";
import { BaseAgent } from "../../../src/agents/base-agent.js";
import type { SessionClient, SessionTracker } from "../../../src/session.js";
import { AuthExpiredError } from "../../../src/auth.js";

/** Trivial mock tracker — BaseAgent.createSession does not use the tracker. */
const mockTracker: SessionTracker = {
  track: vi.fn().mockResolvedValue("done"),
  stop: vi.fn(),
};

/** Minimal concrete subclass to test the protected `createSession()` method. */
class TestAgent extends BaseAgent {
  async testCreateSession(title: string): Promise<string> {
    return this.createSession(title);
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────

function makeClient(overrides?: {
  createResult?: { data?: { id: string }; error?: unknown };
  createError?: unknown;
}): SessionClient {
  const sessionId = overrides?.createResult?.data?.id ?? "session-123";

  return {
    session: {
      create: overrides?.createError
        ? vi.fn().mockRejectedValue(
            overrides.createError instanceof Error
              ? overrides.createError
              : new Error(String(overrides.createError)),
          )
        : vi.fn().mockResolvedValue(
            overrides?.createResult ?? { data: { id: sessionId } },
          ),
      promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
      status: vi.fn().mockResolvedValue({ data: {} }),
      messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
      abort: vi.fn().mockResolvedValue({ data: true }),
      delete: vi.fn().mockResolvedValue({ data: true }),
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({
        stream: (async function* () { /* empty */ })(),
      }),
    },
  };
}

// ── Tests ───────────────────────────────────────────────────────────────

describe("BaseAgent.createSession", () => {
  /*
   * Tests for src/agents/base-agent.ts
   *
   * Covers:
   *   - createSession(): returns session ID on success
   *   - createSession(): throws AuthExpiredError when session.create() throws auth error
   *   - createSession(): throws AuthExpiredError when createResult.error indicates auth expiry
   *   - createSession(): throws generic error when createResult.data is null
   */

  it("should return a session ID on success", async () => {
    const client = makeClient();
    const agent = new TestAgent(client, mockTracker);

    const sessionId = await agent.testCreateSession("Hem: test session");

    expect(sessionId).toBe("session-123");
    expect(client.session.create).toHaveBeenCalledWith({
      body: { title: "Hem: test session" },
    });
  });

  it("should throw AuthExpiredError when session.create() throws an auth error", async () => {
    const client: SessionClient = {
      session: {
        create: vi.fn().mockRejectedValue({ status: 401, message: "Unauthorized" }),
        promptAsync: vi.fn(),
        status: vi.fn(),
        messages: vi.fn(),
        abort: vi.fn(),
        delete: vi.fn(),
      },
      event: {
        subscribe: vi.fn().mockResolvedValue({
          stream: (async function* () { /* empty */ })(),
        }),
      },
    };
    const agent = new TestAgent(client, mockTracker);

    await expect(agent.testCreateSession("Hem: test")).rejects.toThrow(AuthExpiredError);
  });

  it("should throw AuthExpiredError when createResult.error indicates auth expiry", async () => {
    const client = makeClient({
      createResult: { data: undefined, error: { status: 401, message: "Unauthorized" } },
    });
    const agent = new TestAgent(client, mockTracker);

    await expect(agent.testCreateSession("Hem: test")).rejects.toThrow(AuthExpiredError);
  });

  it("should throw a generic error when createResult.data is null", async () => {
    const client = makeClient({
      createResult: { data: undefined, error: "Some API error" },
    });
    const agent = new TestAgent(client, mockTracker);

    await expect(agent.testCreateSession("Hem: test")).rejects.toThrow(
      "Failed to create session:",
    );
  });
});
