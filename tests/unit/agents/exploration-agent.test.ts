import { describe, it, expect, vi } from "vitest";
import { ExplorationAgent } from "../../../src/agents/exploration-agent.js";
import type { Provider } from "../../../src/providers/types.js";
import type { FileGroup, FileInfo } from "../../../src/types.js";

/*
 * Tests for src/agents/exploration-agent.ts
 *
 * Covers:
 *   - buildPrompt: prompt construction from group, sourceRoot, and allGroups
 *   - run(): full pipeline with mock provider
 *
 * Note: The exploration agent no longer parses JSON — it returns the LLM's
 * natural-language response directly as ExplorationFindings.text.
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeFile(path: string): FileInfo {
  return {
    path,
    absolutePath: `/project/src/${path}`,
    extension: path.includes(".") ? "." + path.split(".").pop()! : "",
    size: 100,
    isBinary: false,
  };
}

function makeGroup(overrides?: Partial<FileGroup>): FileGroup {
  return {
    id: overrides?.id ?? "user-feature",
    label: overrides?.label ?? "User Feature",
    type: overrides?.type ?? "vertical",
    files: overrides?.files ?? [makeFile("user/controller.ts"), makeFile("user/service.ts")],
    directory: overrides?.directory ?? "src/user",
  };
}

function makeAllGroups(): Array<{ id: string; label: string; files: string[] }> {
  return [
    { id: "user-feature", label: "User Feature", files: ["user/controller.ts", "user/service.ts"] },
    { id: "auth-feature", label: "Auth Feature", files: ["auth/login.ts", "auth/token.ts"] },
    { id: "notification-feature", label: "Notifications", files: ["notification/service.ts"] },
  ];
}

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
      ? vi.fn().mockRejectedValue(overrides.createSessionError)
      : vi.fn().mockResolvedValue(sessionId),
    prompt: overrides?.promptError
      ? vi.fn().mockRejectedValue(
          overrides.promptError instanceof Error
            ? overrides.promptError
            : new Error(String(overrides.promptError)),
        )
      : vi.fn().mockResolvedValue(
          overrides?.promptResult !== undefined
            ? overrides.promptResult
            : "This group handles user registration and session management using Redis for sessions.",
        ),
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

// ── buildPrompt ─────────────────────────────────────────────────────────

describe("ExplorationAgent.buildPrompt", () => {
  it("should include the group label and ID", () => {
    const group = makeGroup({ id: "user-feature", label: "User Feature" });
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("User Feature");
    expect(prompt).toContain("user-feature");
  });

  it("should include file paths from the group", () => {
    const group = makeGroup({
      files: [makeFile("user/controller.ts"), makeFile("user/service.ts")],
    });
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("user/controller.ts");
    expect(prompt).toContain("user/service.ts");
  });

  it("should include the source root", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/my/project/src", makeAllGroups());

    expect(prompt).toContain("/my/project/src");
  });

  it("should include other groups for cross-reference awareness", () => {
    const group = makeGroup({ id: "user-feature" });
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Auth Feature");
    expect(prompt).toContain("auth-feature");
    expect(prompt).toContain("Notifications");
  });

  it("should omit other groups section when only one group exists", () => {
    const group = makeGroup({ id: "user-feature" });
    const allGroups = [{ id: "user-feature", label: "User Feature", files: ["user/controller.ts"] }];
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", allGroups);

    expect(prompt).not.toContain("Other groups in this project");
  });

  it("should include tool-based exploration instructions", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Use your tools to read and analyze");
    expect(prompt).toContain("Do NOT ask me to provide");
    expect(prompt).toContain("file contents");
  });

  it("should include webfetch policy", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Webfetch policy");
    expect(prompt).toContain("official/authoritative sources");
  });

  it("should include output format instructions for natural-language report", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Output format");
    expect(prompt).toContain("natural-language exploration report");
    expect(prompt).toContain("### Summary");
    expect(prompt).toContain("### Questions to Answer");
    expect(prompt).toContain("### Integrations Discovered");
    expect(prompt).toContain("### Complexity Signals");
    expect(prompt).toContain("### Style Guides Found");
    expect(prompt).toContain("### Cross-Group Dependencies");
  });

  it("should instruct prose output (not JSON)", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Do not use JSON");
    expect(prompt).not.toContain("Return raw JSON only");
  });

  it("should include question category types", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("operational");
    expect(prompt).toContain("conceptual");
    expect(prompt).toContain("architectural");
  });

  it("should include quality standard: answer the questions code asks", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Quality Standard: Answer the Questions Code Asks");
    expect(prompt).toContain("documentation must go beyond surface-level");
    expect(prompt).toContain("Simply noting that an integration exists");
  });

  it("should require at least 2 operational questions per integration", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("at least 2 operational questions");
  });

  it("should include integration-specific operational question examples", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    // Database examples
    expect(prompt).toContain("How do I access the database?");
    expect(prompt).toContain("How do backups work?");
    // Monitoring examples
    expect(prompt).toContain("How do I access the dashboard?");
    // Secrets examples
    expect(prompt).toContain("How do I rotate secrets?");
  });

  // ── FR-006: No Verbatim Source Code Prohibition ──

  it("should include FR-006 label in source code prohibition section", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("FR-006");
    expect(prompt).toContain("No verbatim source code (FR-006)");
  });

  it("should prohibit verbatim source code in exploration findings", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("MUST NOT contain verbatim project source code");
  });

  it("should require file path + line number references instead of code snippets", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("file path and line number");
    expect(prompt).toContain("NOT by embedding code snippets");
    expect(prompt).toContain("CORRECT");
    expect(prompt).toContain("WRONG");
    expect(prompt).toContain("Call to AddApplicationInsights() in startup.ts:42");
  });

  it("should instruct describing patterns in prose instead of copying code", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("use prose");
    expect(prompt).toContain("you MUST NOT");
    expect(prompt).toContain("reproduce their implementation code");
  });

  // ── Style Guide Discovery ──

  it("should instruct systematic search for style guides", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Find style guides");
    expect(prompt).toContain("Systematically search for style guides");
  });

  it("should mention .editorconfig files in style guide discovery", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain(".editorconfig");
  });

  // ── Google Markdown Style Guide (FR-010) ──

  it("should include a Style Guide Reference section", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("## Style Guide Reference");
  });

  it("should require ATX-style headings only", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("ATX-style headings only");
    expect(prompt).toContain("never Setext");
  });

  it("should require informative link titles", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Informative link titles");
    expect(prompt).toContain("click here");
  });

  it("should require 4-space indent for nested lists", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("4-space indent for nested lists");
  });

  it("should prefer Markdown over HTML", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Prefer Markdown over HTML");
  });

  it("should place style guide section before the output format section", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    const styleGuideIdx = prompt.indexOf("## Style Guide Reference");
    const outputFormatIdx = prompt.indexOf("## Output format");
    expect(styleGuideIdx).toBeGreaterThan(-1);
    expect(outputFormatIdx).toBeGreaterThan(-1);
    expect(styleGuideIdx).toBeLessThan(outputFormatIdx);
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("ExplorationAgent.run", () => {
  it("should create a session with the group label", async () => {
    const group = makeGroup({ label: "User Feature" });
    const provider = makeProvider();

    await new ExplorationAgent(provider).run(group, "/project/src", makeAllGroups());

    expect(provider.createSession).toHaveBeenCalled();
  });

  it("should send a prompt with agent: 'hem-explore'", async () => {
    const group = makeGroup();
    const provider = makeProvider();

    await new ExplorationAgent(provider).run(group, "/project/src", makeAllGroups());

    expect(provider.prompt).toHaveBeenCalledTimes(1);
    const [sessionId, text, options] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(sessionId).toBe("session-123");
    expect(options?.agent).toBe("hem-explore");
    expect(text).toContain("User Feature");
  });

  it("should return ExplorationFindings with groupId and text", async () => {
    const group = makeGroup();
    const provider = makeProvider();

    const result = await new ExplorationAgent(provider).run(
      group,
      "/project/src",
      makeAllGroups(),
    );

    expect(result.groupId).toBe("user-feature");
    expect(typeof result.text).toBe("string");
    expect(result.text.length).toBeGreaterThan(0);
  });

  it("should return the LLM response text verbatim", async () => {
    const responseText = "This is the exploration report.\n\n### Summary\nHandles users.";
    const provider = makeProvider({ promptResult: responseText });

    const result = await new ExplorationAgent(provider).run(
      makeGroup(),
      "/project/src",
      makeAllGroups(),
    );

    expect(result.text).toBe(responseText);
  });

  it("should return empty text when prompt returns null", async () => {
    const provider = makeProvider({ promptResult: null });

    const result = await new ExplorationAgent(provider).run(
      makeGroup(),
      "/project/src",
      makeAllGroups(),
    );

    expect(result.text).toBe("");
  });

  it("should throw when prompt fails", async () => {
    const provider = makeProvider({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new ExplorationAgent(provider).run(makeGroup(), "/project/src", makeAllGroups()),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should throw when session creation fails", async () => {
    const provider = makeProvider({
      createSessionError: new Error("Session failed"),
    });

    await expect(
      new ExplorationAgent(provider).run(makeGroup(), "/project/src", makeAllGroups()),
    ).rejects.toThrow("Session failed");
  });

  it("should call verbose callback when provided", async () => {
    const provider = makeProvider();
    const verbose = vi.fn();

    await new ExplorationAgent(provider).run(
      makeGroup(),
      "/project/src",
      makeAllGroups(),
      verbose,
    );

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
    expect(calls.some((c) => c.includes("Response"))).toBe(true);
  });
});
