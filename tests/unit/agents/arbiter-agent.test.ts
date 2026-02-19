import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  ArbiterAgent,
  type ArbiterPromptParams,
} from "../../../src/agents/arbiter-agent.js";
import type { SessionClient, MessagePart, SessionTracker } from "../../../src/session.js";
import { promptAndWait } from "../../../src/session.js";
import { AuthExpiredError } from "../../../src/auth.js";

/** Trivial mock tracker — promptAndWait is mocked at module level so this is never called. */
const mockTracker: SessionTracker = { track: vi.fn().mockResolvedValue("done"), stop: vi.fn() };

// Mock promptAndWait so agent tests don't go through real polling
vi.mock("../../../src/session.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/session.js")>();
  return {
    ...actual,
    promptAndWait: vi.fn().mockResolvedValue([
      { type: "text", text: '{ "status": "complete" }' },
    ] as MessagePart[]),
  };
});

/*
 * Tests for src/agents/arbiter-agent.ts
 *
 * Covers:
 *   - ArbiterAgent.buildPrompt: arbiter prompt construction
 *   - run(): session creation + initial promptAsync (fire-and-forget)
 *   - wrapUp(): final prompt via promptAndWait, non-fatal on failure
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeArbiterParams(overrides?: Partial<ArbiterPromptParams>): ArbiterPromptParams {
  return {
    projectName: overrides?.projectName ?? "My Project",
    destinationPath: overrides?.destinationPath ?? "/project/docs",
    allDocFiles: overrides?.allDocFiles ?? [
      "auth/overview.md",
      "user/overview.md",
      "api/endpoints.md",
    ],
    workerLabels: overrides?.workerLabels ?? ["org-worker-1", "org-worker-2", "org-worker-3"],
    totalWorkers: overrides?.totalWorkers ?? 3,
  };
}

function makeClient(overrides?: {
  createResult?: { data?: { id: string }; error?: unknown };
  createError?: unknown;
  promptAsyncError?: unknown;
  promptAsyncResult?: { data?: unknown; error?: unknown };
}): SessionClient {
  const sessionId = overrides?.createResult?.data?.id ?? "session-arbiter";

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
      promptAsync: overrides?.promptAsyncError
        ? vi.fn().mockRejectedValue(
            overrides.promptAsyncError instanceof Error
              ? overrides.promptAsyncError
              : new Error(String(overrides.promptAsyncError)),
          )
        : vi.fn().mockResolvedValue(
            overrides?.promptAsyncResult ?? { data: undefined },
          ),
      status: vi.fn().mockResolvedValue({ data: { [sessionId]: { type: "idle" } } }),
      messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({
        stream: (async function* () { /* empty */ })(),
      }),
    },
  };
}

// ── Tests ────────────────────────────────────────────────────────────────

describe("ArbiterAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── buildPrompt ─────────────────────────────────────────────────────

  describe("ArbiterAgent.buildPrompt", () => {
    it("should contain project name", () => {
      const params = makeArbiterParams({ projectName: "hemline" });

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("hemline");
    });

    it("should identify itself as arbiter", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("arbiter");
    });

    it("should state it does NOT edit files", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("do NOT edit files");
    });

    it("should list all worker labels", () => {
      const params = makeArbiterParams({
        workerLabels: ["org-worker-1", "org-worker-2"],
        totalWorkers: 2,
      });

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("org-worker-1");
      expect(prompt).toContain("org-worker-2");
      expect(prompt).toContain("2 workers");
    });

    it("should contain destination path", () => {
      const params = makeArbiterParams({ destinationPath: "/my/docs" });

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("/my/docs");
    });

    it("should list all documentation files", () => {
      const params = makeArbiterParams({
        allDocFiles: ["auth/overview.md", "user/profile.md"],
      });

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("auth/overview.md");
      expect(prompt).toContain("user/profile.md");
    });

    it("should describe message types (RENAMED, DELETED, CONVENTION, SUGGESTION, ACK)", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("RENAMED");
      expect(prompt).toContain("DELETED");
      expect(prompt).toContain("CONVENTION");
      expect(prompt).toContain("SUGGESTION");
      expect(prompt).toContain("ACK");
    });

    it("should describe DECISION message format with @org-worker-N targeting", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("DECISION:");
      expect(prompt).toContain("@org-worker-");
    });

    it("should contain no-redirect-stub guideline", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("redirect stubs");
      expect(prompt).toContain("fully removed");
    });

    it("should instruct arbiter to never edit files", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("Never edit files");
      expect(prompt).toContain("coordinator, not an editor");
    });

    it('should contain output format with { "status": "complete" }', () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain('"status": "complete"');
      expect(prompt).toContain("```json");
    });
  });

  // ── run() ─────────────────────────────────────────────────────────────

  describe("run()", () => {
    it("should create a session with title 'hemline: arbiter'", async () => {
      const params = makeArbiterParams();
      const client = makeClient();

      await new ArbiterAgent(client, mockTracker).run(params);

      expect(client.session.create).toHaveBeenCalledWith({
        body: { title: "hemline: arbiter" },
      });
    });

    it("should send initial prompt via promptAsync with agent 'hemline-org'", async () => {
      const params = makeArbiterParams();
      const client = makeClient({ createResult: { data: { id: "session-abc" } } });

      await new ArbiterAgent(client, mockTracker).run(params);

      expect(client.session.promptAsync).toHaveBeenCalledTimes(1);
      const call = vi.mocked(client.session.promptAsync).mock.calls[0]!;
      expect(call[0]?.path?.id).toBe("session-abc");
      expect(call[0]?.body?.agent).toBe("hemline-org");
      // The prompt text should include the arbiter role
      const promptText = (call[0]?.body?.parts as Array<{ text: string }>)?.[0]?.text;
      expect(promptText).toContain("arbiter");
    });

    it("should return the session ID", async () => {
      const params = makeArbiterParams();
      const client = makeClient({ createResult: { data: { id: "session-xyz" } } });

      const result = await new ArbiterAgent(client, mockTracker).run(params);

      expect(result).toEqual({ sessionId: "session-xyz" });
    });

    it("should throw AuthExpiredError when session.create throws auth error", async () => {
      const params = makeArbiterParams();
      const client = makeClient({
        createError: new AuthExpiredError("provider", "expired"),
      });

      await expect(
        new ArbiterAgent(client, mockTracker).run(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw AuthExpiredError when session.create returns auth error result", async () => {
      const params = makeArbiterParams();
      const client = makeClient({
        createResult: { data: undefined, error: { status: 401, message: "Unauthorized" } },
      });

      await expect(
        new ArbiterAgent(client, mockTracker).run(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw when session.create returns generic error", async () => {
      const params = makeArbiterParams();
      const client = makeClient({
        createResult: { data: undefined, error: "API error" },
      });

      await expect(
        new ArbiterAgent(client, mockTracker).run(params),
      ).rejects.toThrow("Failed to create arbiter session");
    });

    it("should throw AuthExpiredError when promptAsync throws auth error", async () => {
      const params = makeArbiterParams();
      const client = makeClient({
        promptAsyncError: new AuthExpiredError("provider", "expired"),
      });

      await expect(
        new ArbiterAgent(client, mockTracker).run(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should call verbose callback with progress messages", async () => {
      const params = makeArbiterParams();
      const client = makeClient();
      const verbose = vi.fn();

      await new ArbiterAgent(client, mockTracker).run(params, verbose);

      expect(verbose).toHaveBeenCalled();
      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("prompt"))).toBe(true);
      expect(calls.some((c) => c.includes("session"))).toBe(true);
      expect(calls.some((c) => c.includes("initial prompt sent"))).toBe(true);
    });
  });

  // ── wrapUp() ──────────────────────────────────────────────────────────

  describe("wrapUp()", () => {
    it("should call promptAndWait with the arbiter session ID", async () => {
      const client = makeClient();

      await new ArbiterAgent(client, mockTracker).wrapUp("session-arbiter");

      expect(promptAndWait).toHaveBeenCalledTimes(1);
      const [, sessionId, parts, options] = vi.mocked(promptAndWait).mock.calls[0]!;
      expect(sessionId).toBe("session-arbiter");
      expect(parts[0].text).toContain("All workers have completed");
      expect(options?.agent).toBe("hemline-org");
      expect(options?.label).toBe("arbiter-wrapup");
    });

    it("should not throw when promptAndWait fails (non-fatal)", async () => {
      const client = makeClient();
      vi.mocked(promptAndWait).mockRejectedValueOnce(new Error("Arbiter timed out"));

      // Should NOT throw
      await expect(
        new ArbiterAgent(client, mockTracker).wrapUp("session-arbiter"),
      ).resolves.toBeUndefined();
    });

    it("should call verbose callback on success", async () => {
      const client = makeClient();
      vi.mocked(promptAndWait).mockResolvedValueOnce([
        { type: "text", text: '{ "status": "complete" }' },
      ] as MessagePart[]);
      const verbose = vi.fn();

      await new ArbiterAgent(client, mockTracker).wrapUp("session-arbiter", verbose);

      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("all workers done"))).toBe(true);
      expect(calls.some((c) => c.includes("wrap-up response"))).toBe(true);
    });

    it("should call verbose callback on failure", async () => {
      const client = makeClient();
      vi.mocked(promptAndWait).mockRejectedValueOnce(new Error("Network failure"));
      const verbose = vi.fn();

      await new ArbiterAgent(client, mockTracker).wrapUp("session-arbiter", verbose);

      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("wrap-up failed"))).toBe(true);
      expect(calls.some((c) => c.includes("Network failure"))).toBe(true);
    });
  });
});
