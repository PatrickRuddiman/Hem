import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  ArbiterAgent,
  type ArbiterPromptParams,
} from "../../../src/agents/arbiter-agent.js";
import type { Provider } from "../../../src/providers/types.js";
import { AuthExpiredError } from "../../../src/auth.js";

/*
 * Tests for src/agents/arbiter-agent.ts
 *
 * Covers:
 *   - ArbiterAgent.buildPrompt: arbiter prompt construction
 *   - run(): session creation + initial promptAsync (fire-and-forget)
 *   - wrapUp(): final prompt via provider.prompt, non-fatal on failure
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
    workerAssignments: overrides?.workerAssignments ?? [
      { label: "org-worker-1", files: ["auth/overview.md"] },
      { label: "org-worker-2", files: ["user/overview.md"] },
      { label: "org-worker-3", files: ["api/endpoints.md"] },
    ],
  };
}

function makeProvider(overrides?: {
  sessionId?: string;
  promptResult?: string | null;
  promptError?: unknown;
  createSessionError?: unknown;
  promptAsyncError?: unknown;
  promptAsyncResult?: { data?: unknown; error?: unknown };
}): Provider {
  const sessionId = overrides?.sessionId ?? "session-arbiter";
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
      : vi.fn().mockResolvedValue(overrides?.promptResult ?? '{ "status": "complete" }'),
    cleanup: vi.fn().mockResolvedValue(undefined),
    session: {
      promptAsync: overrides?.promptAsyncError
        ? vi.fn().mockRejectedValue(
            overrides.promptAsyncError instanceof Error
              ? overrides.promptAsyncError
              : new Error(String(overrides.promptAsyncError)),
          )
        : vi.fn().mockResolvedValue(
            overrides?.promptAsyncResult ?? { data: undefined },
          ),
      abort: vi.fn().mockResolvedValue({ data: true }),
      delete: vi.fn().mockResolvedValue({ data: true }),
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({
        stream: (async function* () { /* empty */ })(),
      }),
    },
    config: {
      model: { providerID: "test", modelID: "default" },
      destinationPath: "/docs",
    },
  } as unknown as Provider;
}

// ── Tests ────────────────────────────────────────────────────────────────

describe("ArbiterAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── buildPrompt ─────────────────────────────────────────────────────

  describe("ArbiterAgent.buildPrompt", () => {
    it("should contain project name", () => {
      const params = makeArbiterParams({ projectName: "Hem" });

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("Hem");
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
        workerAssignments: [
          { label: "org-worker-1", files: ["auth/overview.md"] },
          { label: "org-worker-2", files: ["user/overview.md"] },
        ],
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

    it("should render per-worker file assignments", () => {
      const params = makeArbiterParams({
        workerAssignments: [
          { label: "org-worker-1", files: ["auth/overview.md", "auth/api-keys.md"] },
          { label: "org-worker-2", files: ["user/overview.md"] },
        ],
      });

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("Worker file assignments");
      expect(prompt).toContain("### org-worker-1");
      expect(prompt).toContain("### org-worker-2");
      // Worker 1's files should be listed under worker 1
      expect(prompt).toContain("auth/overview.md");
      expect(prompt).toContain("auth/api-keys.md");
      expect(prompt).toContain("user/overview.md");
    });

    it("per-worker section instructs targeting the file owner", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("target the worker that owns the affected file");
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
      expect(prompt).toContain("coordination task, not editing");
    });

    it('should contain output format with { "status": "complete" }', () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain('"status": "complete"');
      expect(prompt).toContain("```json");
    });

    // ── Structured DECISION grammar (Phase 3) ──────────────────────────

    it("should contain MERGE decision format with source INTO target syntax", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("MERGE");
      expect(prompt).toContain("INTO");
      // The example should show the full pattern
      expect(prompt).toContain("DECISION: @org-worker-2 MERGE");
      expect(prompt).toContain("INTO auth/authentication-overview.md");
    });

    it("should contain DELETE decision format", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("DECISION: @org-worker-2 DELETE");
      expect(prompt).toContain("DELETE auth/api-keys.md");
    });

    it("should contain UPDATE-LINKS decision format", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("UPDATE-LINKS");
      expect(prompt).toContain("DECISION: @org-worker-3 UPDATE-LINKS");
    });

    it("should contain free-form decision format", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("Free-form");
      expect(prompt).toContain("doesn't fit the above patterns");
    });

    it("should state that orchestrator parses DECISIONs for sequencing", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("orchestrator parses these to sequence operations");
    });

    it("should instruct issuing MERGE before DELETE with orchestrator sequencing", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("issue the MERGE first, then the DELETE");
      expect(prompt).toContain("orchestrator will automatically hold the DELETE until the MERGE");
    });

    it("should contain decision guidelines about two separate DECISION messages for duplicates", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("two separate");
      expect(prompt).toContain("DECISION messages");
      expect(prompt).toContain("CANONICAL file to merge content from the duplicate");
    });

    it("should mention UPDATE-LINKS in decision guidelines for rename/deletion link updates", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("UPDATE-LINKS DECISION to each affected worker");
    });

    it("should NOT contain stale 'manifest' references", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).not.toContain("manifest");
      expect(prompt).not.toContain("filesWritten");
    });

    it("should describe RECALL mechanism", () => {
      const params = makeArbiterParams();

      const prompt = ArbiterAgent.buildPrompt(params);

      expect(prompt).toContain("RECALL:");
      expect(prompt).toContain("RECALL: @org-worker-2");
      expect(prompt).toContain("spawn a **new** session");
    });
  });

  // ── run() ─────────────────────────────────────────────────────────────

  describe("run()", () => {
    it("should create a session", async () => {
      const params = makeArbiterParams();
      const provider = makeProvider();

      await new ArbiterAgent(provider).run(params);

      expect(provider.createSession).toHaveBeenCalled();
    });

    it("should send initial prompt via promptAsync with agent 'hem-org'", async () => {
      const params = makeArbiterParams();
      const provider = makeProvider({ sessionId: "session-abc" });

      await new ArbiterAgent(provider).run(params);

      expect(provider.session.promptAsync).toHaveBeenCalledTimes(1);
      const call = vi.mocked(provider.session.promptAsync).mock.calls[0]!;
      expect(call[0]?.path?.id).toBe("session-abc");
      expect(call[0]?.body?.agent).toBe("hem-org");
      // The prompt text should include the arbiter role
      const promptText = (call[0]?.body?.parts as Array<{ text: string }>)?.[0]?.text;
      expect(promptText).toContain("arbiter");
    });

    it("should return the session ID", async () => {
      const params = makeArbiterParams();
      const provider = makeProvider({ sessionId: "session-xyz" });

      const result = await new ArbiterAgent(provider).run(params);

      expect(result).toEqual({ sessionId: "session-xyz" });
    });

    it("should throw AuthExpiredError when promptAsync throws auth error", async () => {
      const params = makeArbiterParams();
      const provider = makeProvider({
        promptAsyncError: new AuthExpiredError("provider", "expired"),
      });

      await expect(
        new ArbiterAgent(provider).run(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should call verbose callback with progress messages", async () => {
      const params = makeArbiterParams();
      const provider = makeProvider();
      const verbose = vi.fn();

      await new ArbiterAgent(provider).run(params, verbose);

      expect(verbose).toHaveBeenCalled();
      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("prompt"))).toBe(true);
      expect(calls.some((c) => c.includes("session"))).toBe(true);
      expect(calls.some((c) => c.includes("initial prompt sent"))).toBe(true);
    });
  });

  // ── wrapUp() ──────────────────────────────────────────────────────────

  describe("wrapUp()", () => {
    it("should call provider.prompt with the arbiter session ID", async () => {
      const provider = makeProvider();

      await new ArbiterAgent(provider).wrapUp("session-arbiter");

      expect(provider.prompt).toHaveBeenCalledTimes(1);
      const [sessionId, text, options] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(sessionId).toBe("session-arbiter");
      expect(text).toContain("All workers have completed");
      expect(options?.agent).toBe("hem-org");
    });

    it("should not throw when provider.prompt fails (non-fatal)", async () => {
      const provider = makeProvider({
        promptError: new Error("Arbiter timed out"),
      });

      // Should NOT throw
      await expect(
        new ArbiterAgent(provider).wrapUp("session-arbiter"),
      ).resolves.toBeUndefined();
    });

    it("should call verbose callback on success", async () => {
      const provider = makeProvider({
        promptResult: '{ "status": "complete" }',
      });
      const verbose = vi.fn();

      await new ArbiterAgent(provider).wrapUp("session-arbiter", verbose);

      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("all workers done"))).toBe(true);
      expect(calls.some((c) => c.includes("wrap-up response"))).toBe(true);
    });

    it("should call verbose callback on failure", async () => {
      const provider = makeProvider({
        promptError: new Error("Network failure"),
      });
      const verbose = vi.fn();

      await new ArbiterAgent(provider).wrapUp("session-arbiter", verbose);

      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("wrap-up failed"))).toBe(true);
      expect(calls.some((c) => c.includes("Network failure"))).toBe(true);
    });
  });
});
