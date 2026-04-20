import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  CrossRefArbiterAgent,
  type CrossRefArbiterPromptParams,
} from "../../../src/agents/crossref-arbiter-agent.js";
import type { Provider } from "../../../src/providers/types.js";
import { AuthExpiredError } from "../../../src/auth.js";

/*
 * Tests for src/agents/crossref-arbiter-agent.ts
 *
 * Covers:
 *   - CrossRefArbiterAgent.buildPrompt: prompt construction
 *   - run(): session creation + initial promptAsync (fire-and-forget)
 *   - wrapUp(): final prompt via provider.prompt, non-fatal on failure
 */

function makeParams(
  overrides?: Partial<CrossRefArbiterPromptParams>,
): CrossRefArbiterPromptParams {
  return {
    projectName: overrides?.projectName ?? "My Project",
    destinationPath: overrides?.destinationPath ?? "/project/docs",
    allDocFiles: overrides?.allDocFiles ?? [
      "auth/overview.md",
      "user/overview.md",
      "api/endpoints.md",
    ],
    workerAssignments: overrides?.workerAssignments ?? [
      { label: "xref-worker-1", files: ["auth/overview.md"] },
      { label: "xref-worker-2", files: ["user/overview.md"] },
      { label: "xref-worker-3", files: ["api/endpoints.md"] },
    ],
  };
}

function makeProvider(overrides?: {
  sessionId?: string;
  promptResult?: string | null;
  promptError?: unknown;
  createSessionError?: unknown;
  promptAsyncError?: unknown;
}): Provider {
  const sessionId = overrides?.sessionId ?? "session-xref-arbiter";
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
        : vi.fn().mockResolvedValue({ data: undefined }),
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

describe("CrossRefArbiterAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("CrossRefArbiterAgent.buildPrompt", () => {
    it("includes the project name", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(
        makeParams({ projectName: "Hem" }),
      );
      expect(prompt).toContain("Hem");
    });

    it("identifies itself as the arbiter", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(makeParams());
      expect(prompt).toContain("arbiter");
    });

    it("states it does NOT edit files", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(makeParams());
      expect(prompt).toContain("do NOT edit files");
    });

    it("lists all worker labels", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(
        makeParams({
          workerAssignments: [
            { label: "xref-worker-1", files: ["a.md"] },
            { label: "xref-worker-2", files: ["b.md"] },
          ],
        }),
      );
      expect(prompt).toContain("xref-worker-1");
      expect(prompt).toContain("xref-worker-2");
      expect(prompt).toContain("2 workers");
    });

    it("includes the destination path", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(
        makeParams({ destinationPath: "/my/docs" }),
      );
      expect(prompt).toContain("/my/docs");
    });

    it("renders per-worker file assignments under section headers", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(
        makeParams({
          workerAssignments: [
            { label: "xref-worker-1", files: ["auth/overview.md", "auth/api-keys.md"] },
            { label: "xref-worker-2", files: ["user/overview.md"] },
          ],
        }),
      );
      expect(prompt).toContain("Worker file assignments");
      expect(prompt).toContain("### xref-worker-1");
      expect(prompt).toContain("### xref-worker-2");
      expect(prompt).toContain("auth/api-keys.md");
    });

    it("lists all documentation files in a flat section", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(
        makeParams({
          allDocFiles: ["auth/overview.md", "user/profile.md"],
        }),
      );
      expect(prompt).toContain("All documentation files");
      expect(prompt).toContain("auth/overview.md");
      expect(prompt).toContain("user/profile.md");
    });

    it("describes message types received from workers", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(makeParams());
      expect(prompt).toContain("LINK-ADDED");
      expect(prompt).toContain("SUGGESTION");
      expect(prompt).toContain("ACK");
    });

    it("describes ADD-LINK and UPDATE-LINK DECISION formats", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(makeParams());
      expect(prompt).toContain("ADD-LINK");
      expect(prompt).toContain("UPDATE-LINK");
      expect(prompt).toContain("DECISION:");
      expect(prompt).toContain("@xref-worker-");
    });

    it("documents the RECALL mechanism", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(makeParams());
      expect(prompt).toContain("RECALL");
      expect(prompt).toContain("RECALL: @xref-worker-");
    });

    it("instructs the arbiter never to edit files", () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(makeParams());
      expect(prompt).toContain("Never edit files");
    });

    it('ends with the { "status": "complete" } output format', () => {
      const prompt = CrossRefArbiterAgent.buildPrompt(makeParams());
      expect(prompt).toContain('"status": "complete"');
      expect(prompt).toContain("```json");
    });
  });

  describe("CrossRefArbiterAgent.run", () => {
    it("creates a session and fires the initial prompt", async () => {
      const provider = makeProvider({ sessionId: "sess-1" });
      const agent = new CrossRefArbiterAgent(provider);

      const result = await agent.run(makeParams());

      expect(result.sessionId).toBe("sess-1");
      expect(provider.createSession).toHaveBeenCalledTimes(1);
      expect(provider.session.promptAsync).toHaveBeenCalledTimes(1);

      const call = (provider.session.promptAsync as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(call.path.id).toBe("sess-1");
      expect(call.body.agent).toBe("hem-xref");
      expect(call.body.parts[0].type).toBe("text");
      expect(call.body.parts[0].text).toContain("arbiter");
    });

    it("invokes verbose logger when supplied", async () => {
      const provider = makeProvider();
      const agent = new CrossRefArbiterAgent(provider);
      const verbose = vi.fn();

      await agent.run(makeParams(), verbose);

      expect(verbose).toHaveBeenCalled();
      const messages = verbose.mock.calls.map((c) => c[0] as string);
      expect(messages.some((m) => m.includes("[xref-arbiter]"))).toBe(true);
    });

    it("re-throws AuthExpiredError when promptAsync indicates auth expiry", async () => {
      const authErr = Object.assign(new Error("401 Unauthorized"), {
        status: 401,
      });
      const provider = makeProvider({ promptAsyncError: authErr });
      const agent = new CrossRefArbiterAgent(provider);

      await expect(agent.run(makeParams())).rejects.toBeInstanceOf(
        AuthExpiredError,
      );
    });

    it("re-throws non-auth errors as-is from promptAsync", async () => {
      const provider = makeProvider({
        promptAsyncError: new Error("network down"),
      });
      const agent = new CrossRefArbiterAgent(provider);

      await expect(agent.run(makeParams())).rejects.toThrow("network down");
    });

    it("propagates errors from createSession", async () => {
      const provider = makeProvider({
        createSessionError: new Error("session create failed"),
      });
      const agent = new CrossRefArbiterAgent(provider);

      await expect(agent.run(makeParams())).rejects.toThrow(
        "session create failed",
      );
    });
  });

  describe("CrossRefArbiterAgent.wrapUp", () => {
    it("sends a wrap-up prompt via provider.prompt", async () => {
      const provider = makeProvider();
      const agent = new CrossRefArbiterAgent(provider);

      await agent.wrapUp("sess-1");

      expect(provider.prompt).toHaveBeenCalledTimes(1);
      const call = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(call[0]).toBe("sess-1");
      expect(typeof call[1]).toBe("string");
      expect(call[1]).toContain("All workers have completed");
      expect(call[2]).toEqual({ agent: "hem-xref" });
    });

    it("does not throw when provider.prompt rejects", async () => {
      const provider = makeProvider({
        promptError: new Error("network failure"),
      });
      const agent = new CrossRefArbiterAgent(provider);

      await expect(agent.wrapUp("sess-1")).resolves.toBeUndefined();
    });

    it("logs the failure via verbose when provider.prompt rejects", async () => {
      const provider = makeProvider({
        promptError: new Error("boom"),
      });
      const agent = new CrossRefArbiterAgent(provider);
      const verbose = vi.fn();

      await agent.wrapUp("sess-1", verbose);

      const messages = verbose.mock.calls.map((c) => c[0] as string);
      expect(messages.some((m) => m.includes("wrap-up failed"))).toBe(true);
      expect(messages.some((m) => m.includes("boom"))).toBe(true);
    });

    it("logs response length when prompt resolves", async () => {
      const provider = makeProvider({ promptResult: "ok done" });
      const agent = new CrossRefArbiterAgent(provider);
      const verbose = vi.fn();

      await agent.wrapUp("sess-1", verbose);

      const messages = verbose.mock.calls.map((c) => c[0] as string);
      expect(messages.some((m) => m.includes("wrap-up response"))).toBe(true);
    });
  });
});
