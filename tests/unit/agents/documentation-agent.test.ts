import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  DocumentationAgent,
  MAX_PROMPT_CHARS,
  MAX_FINDINGS_CHARS,
  MAX_EXISTING_DOC_CHARS,
  MAX_EXISTING_DOCS_SECTION_CHARS,
  MAX_CROSS_GROUP_CHARS,
  truncateForPrompt,
} from "../../../src/agents/documentation-agent.js";
import type { Provider } from "../../../src/providers/types.js";
import type {
  GenerationContext,
  FileGroup,
  FileInfo,
  ExplorationFindings,
} from "../../../src/types.js";

/*
 * Tests for src/agents/documentation-agent.ts
 *
 * Covers:
 *   - buildPrompt: prompt construction from FileGroup and GenerationContext
 *   - formatFindings: exploration findings formatting
 *   - summarizeCrossGroupFindings: cross-group context summarization
 *   - run(): full pipeline with mock provider (returns void)
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeFile(path: string, absolutePath?: string): FileInfo {
  return {
    path,
    absolutePath: absolutePath ?? `/project/src/${path}`,
    extension: path.includes(".") ? "." + path.split(".").pop()! : "",
    size: 100,
    isBinary: false,
  };
}

function makeGroup(overrides?: Partial<FileGroup>): FileGroup {
  const files = overrides?.files ?? [makeFile("auth.ts"), makeFile("user.ts")];
  return {
    id: overrides?.id ?? "test-group",
    label: overrides?.label ?? "Test Group",
    type: overrides?.type ?? "vertical",
    files,
    directory: overrides?.directory ?? "src",
  };
}

function makeFindings(overrides?: Partial<ExplorationFindings>): ExplorationFindings {
  return {
    groupId: overrides?.groupId ?? "test-group",
    text: overrides?.text ?? "Test group handles authentication and user management.",
  };
}

function makeContext(overrides?: Partial<GenerationContext>): GenerationContext {
  return {
    projectName: overrides?.projectName ?? "my-project",
    sourceRoot: overrides?.sourceRoot ?? "/project/src",
    destinationPath: overrides?.destinationPath ?? "/project/docs",
    allGroups: overrides?.allGroups ?? [
      { id: "test-group", label: "Test Group", files: ["auth.ts", "user.ts"] },
    ],
    explorationFindings: overrides?.explorationFindings ?? [],
    groupFindings: overrides?.groupFindings,
    existingDocs: overrides?.existingDocs ?? [],
    mentionedDocPaths: overrides?.mentionedDocPaths,
  };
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

// ── formatFindings ──────────────────────────────────────────────────────

describe("DocumentationAgent.formatFindings", () => {
  it("should return the findings text verbatim", () => {
    const findings = makeFindings({ text: "Manages user authentication flows." });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toBe("Manages user authentication flows.");
  });

  it("should return the full exploration report text unchanged", () => {
    const text = "### Summary\nHandles JWT auth.\n\n### Integrations Discovered\nRedis for sessions.";
    const findings = makeFindings({ text });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toBe(text);
  });

  it("should return empty string when text is empty", () => {
    const findings = makeFindings({ text: "" });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toBe("");
  });
});

// ── summarizeCrossGroupFindings ─────────────────────────────────────────

describe("DocumentationAgent.summarizeCrossGroupFindings", () => {
  it("should return message when no other groups exist", () => {
    const result = DocumentationAgent.summarizeCrossGroupFindings([], "test-group");

    expect(result).toBe("No other groups explored.");
  });

  it("should exclude the current group from the summary", () => {
    const findings = [
      makeFindings({ groupId: "test-group", text: "Current group text" }),
      makeFindings({ groupId: "other-group", text: "Other group report" }),
    ];

    const result = DocumentationAgent.summarizeCrossGroupFindings(findings, "test-group");

    expect(result).not.toContain("Current group text");
    expect(result).toContain("other-group");
    expect(result).toContain("Other group report");
  });

  it("should format each other group as a heading + text", () => {
    const findings = [
      makeFindings({ groupId: "db-group", text: "Database layer report." }),
    ];

    const result = DocumentationAgent.summarizeCrossGroupFindings(findings, "test-group");

    expect(result).toContain("### db-group");
    expect(result).toContain("Database layer report.");
  });

  it("should handle multiple other groups", () => {
    const findings = [
      makeFindings({ groupId: "test-group", text: "Skip me" }),
      makeFindings({ groupId: "group-a", text: "Group A does X" }),
      makeFindings({ groupId: "group-b", text: "Group B does Y" }),
    ];

    const result = DocumentationAgent.summarizeCrossGroupFindings(findings, "test-group");

    expect(result).toContain("### group-a");
    expect(result).toContain("Group A does X");
    expect(result).toContain("### group-b");
    expect(result).toContain("Group B does Y");
  });

  it("should return no-groups message when only the current group exists", () => {
    const findings = [
      makeFindings({ groupId: "test-group", text: "Only me" }),
    ];

    const result = DocumentationAgent.summarizeCrossGroupFindings(findings, "test-group");

    expect(result).toBe("No other groups explored.");
  });
});

// ── buildPrompt ─────────────────────────────────────────────────────────

describe("DocumentationAgent.buildPrompt", () => {
  it("should include task description in the prompt", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Generate documentation files");
    expect(prompt).toContain("answer the questions the code asks");
  });

  it("should include group label and group ID", () => {
    const group = makeGroup({ label: "User Management" });
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("User Management");
    expect(prompt).toContain("test-group");
  });

  it("should include file paths but NOT file contents", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    // File paths should be listed
    expect(prompt).toContain("`auth.ts`");
    expect(prompt).toContain("`user.ts`");
    // No Source Files section with embedded contents
    expect(prompt).not.toContain("## Source Files");
  });

  it("should include source root", () => {
    const group = makeGroup();
    const context = makeContext({ sourceRoot: "/home/dev/project" });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("**Source root**: /home/dev/project");
  });

  it("should include group type", () => {
    const group = makeGroup({ type: "vertical" });
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("**Group type**: vertical");
    expect(prompt).toContain("feature slice");
  });

  it("should include destination path", () => {
    const group = makeGroup();
    const context = makeContext({ destinationPath: "/project/output/docs" });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("/project/output/docs");
  });

  it("instructs the agent to write under the group's own subfolder", () => {
    const group = makeGroup({ id: "auth-feature" });
    const context = makeContext({ destinationPath: "/project/docs" });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("/project/docs/auth-feature/");
    expect(prompt).toContain("Do NOT");
    expect(prompt).toContain("one-subfolder-per-group");
  });

  it("should include documentation quality standards", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("## Documentation quality standards");
    expect(prompt).toContain("Answer the questions the code asks");
    expect(prompt).toContain("WHAT/WHY/HOW structure");
    expect(prompt).toContain("No verbatim source code");
    expect(prompt).toContain("Google Markdown style guide");
    expect(prompt).toContain("Mermaid diagrams");
    expect(prompt).toContain("Cross-references");
  });

  it("should include tool-based exploration instructions", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("## How to work");
    expect(prompt).toContain("Read files using tools");
    expect(prompt).toContain("Do NOT ask me to provide file contents");
    expect(prompt).toContain("webfetch");
  });

  it("should include exploration findings when present", () => {
    const group = makeGroup();
    const findings = makeFindings({
      text: "Auth module uses JWT tokens.\n\nHow does token refresh work? (auth.ts:42)",
    });
    const context = makeContext({ groupFindings: findings });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("## Exploration findings for this group");
    expect(prompt).toContain("Auth module uses JWT tokens.");
    expect(prompt).toContain("How does token refresh work?");
  });

  it("should show fallback message when no group findings available", () => {
    const group = makeGroup();
    const context = makeContext({ groupFindings: undefined });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("No exploration findings available");
    expect(prompt).toContain("Use tools to read and analyze");
  });

  it("should include cross-group context from all findings", () => {
    const group = makeGroup();
    const context = makeContext({
      explorationFindings: [
        makeFindings({ groupId: "test-group", text: "Current group findings" }),
        makeFindings({
          groupId: "db-group",
          text: "Database operations\n\nPostgreSQL integration via db.ts",
        }),
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("## Cross-group context");
    expect(prompt).toContain("db-group");
    expect(prompt).toContain("Database operations");
    expect(prompt).toContain("PostgreSQL");
  });

  it("should include other documentation groups when multiple groups exist", () => {
    const group = makeGroup({ id: "auth-group" });
    const context = makeContext({
      allGroups: [
        { id: "auth-group", label: "Auth", files: ["auth.ts"] },
        { id: "user-group", label: "User", files: ["user.ts", "profile.ts"] },
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Other documentation groups being generated");
    expect(prompt).toContain("User");
    expect(prompt).toContain("user.ts, profile.ts");
  });

  it("should omit other-groups section when only one group exists", () => {
    const group = makeGroup();
    const context = makeContext({
      allGroups: [{ id: "test-group", label: "Test Group", files: ["auth.ts"] }],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).not.toContain("Other documentation groups being generated");
  });

  it("should include existing docs when available", () => {
    const group = makeGroup();
    const context = makeContext({
      existingDocs: [
        { path: "features/user.md", content: "# User Management\n\nExisting content." },
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Existing documentation in destination");
    expect(prompt).toContain("features/user.md");
    expect(prompt).toContain("# User Management");
    expect(prompt).toContain("SKIP");
    expect(prompt).toContain("UPDATE");
    expect(prompt).toContain("CREATE");
  });

  it("should omit existing docs section when none exist", () => {
    const group = makeGroup();
    const context = makeContext({ existingDocs: [] });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).not.toContain("Existing documentation in destination");
  });

  it("should include full content for existing docs (no truncation)", () => {
    const group = makeGroup();
    const longContent = "# User Management\n\n" + "A".repeat(1000);
    const context = makeContext({
      existingDocs: [
        { path: "features/user.md", content: longContent },
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    // Full content should be present, not truncated at 500 chars
    expect(prompt).toContain("A".repeat(1000));
    expect(prompt).not.toContain("(truncated)");
  });

  it("should include search-before-write instructions when existing docs present", () => {
    const group = makeGroup();
    const context = makeContext({
      existingDocs: [
        { path: "overview.md", content: "# Overview" },
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Before writing ANY file, you MUST search");
    expect(prompt).toContain("How to search before writing");
    expect(prompt).toContain("find");
    expect(prompt).toContain("xargs grep");
  });

  it("should include skip/update/create decision criteria", () => {
    const group = makeGroup();
    const context = makeContext({
      existingDocs: [
        { path: "overview.md", content: "# Overview" },
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("**SKIP**");
    expect(prompt).toContain("**UPDATE**");
    expect(prompt).toContain("**CREATE**");
    expect(prompt).toContain("Content-only changes");
    expect(prompt).toContain("Do NOT rename, move, or delete");
  });

  it("should include subagent search delegation suggestion", () => {
    const group = makeGroup();
    const context = makeContext({
      existingDocs: [
        { path: "overview.md", content: "# Overview" },
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("subagent");
    expect(prompt).toContain("delegate this search");
  });

  it("should include mentionedDocPaths as path-only section", () => {
    const group = makeGroup();
    const context = makeContext({
      existingDocs: [
        { path: "relevant.md", content: "# Relevant Content" },
      ],
      mentionedDocPaths: [
        "other/unrelated-a.md",
        "other/unrelated-b.md",
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Other existing docs (2 files, paths only)");
    expect(prompt).toContain("other/unrelated-a.md");
    expect(prompt).toContain("other/unrelated-b.md");
    // Should NOT contain content from these files
    expect(prompt).toContain("Use `cat` or `grep`");
  });

  it("should omit mentioned paths section when mentionedDocPaths is empty", () => {
    const group = makeGroup();
    const context = makeContext({
      existingDocs: [
        { path: "relevant.md", content: "# Relevant Content" },
      ],
      mentionedDocPaths: [],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).not.toContain("Other existing docs");
  });

  it("should show existing docs section when only mentionedDocPaths are present", () => {
    const group = makeGroup();
    const context = makeContext({
      existingDocs: [],
      mentionedDocPaths: ["some-doc.md"],
    });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Existing documentation in destination");
    expect(prompt).toContain("some-doc.md");
  });

  it("should include step 0 (search before writing) in How to work section", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("0. **Search before writing**");
    expect(prompt).toContain("SKIP / UPDATE / CREATE");
  });

  it("should include destination directory instructions", () => {
    const group = makeGroup();
    const context = makeContext({ destinationPath: "/project/docs" });

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("## Destination directory");
    expect(prompt).toContain("/project/docs");
  });

  it("should include stop instructions instead of JSON manifest", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("## When you are done");
    expect(prompt).toContain("simply stop");
    expect(prompt).toContain("Do NOT return a JSON manifest");
  });

  // ── Quality Standard: Answer Every Question (T014) ──────────────────

  it("should include the 'Answer Every Question' quality standard section", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("## Quality Standard: Answer Every Question");
    expect(prompt).toContain("every question from the exploration findings");
    expect(prompt).toContain("MUST be answered in the generated documentation");
    expect(prompt).toContain("NEVER silently skip a question");
  });

  it("should instruct use of webfetch with officialDocsUrl for integration research", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Use `webfetch` to research answers");
    expect(prompt).toContain("`officialDocsUrl`");
  });

  it("should instruct addressing HOW not just WHAT for integrations", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Address HOW, not just WHAT");
    expect(prompt).toContain("access, query, monitor,");
  });

  it("should instruct answering every operationalQuestions entry", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Answer operational questions");
    expect(prompt).toContain("`operationalQuestions` entry");
  });

  // ── FR-006 / FR-007: No verbatim source code (T017) ─────────────────

  it("should include FR-006/FR-007 prohibition label in principle 3", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("No verbatim source code (FR-006 / FR-007)");
  });

  it("should include Google Markdown style guide in quality standards", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Google Markdown style guide");
    expect(prompt).toContain("ATX-style headings");
  });

  it("should place Google style guide section before Mermaid diagrams section", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    const styleGuideIdx = prompt.indexOf("Google Markdown style guide");
    const mermaidIdx = prompt.indexOf("Mermaid diagrams");
    expect(styleGuideIdx).toBeGreaterThan(-1);
    expect(mermaidIdx).toBeGreaterThan(-1);
    expect(styleGuideIdx).toBeLessThan(mermaidIdx);
  });

  it("should include Mermaid diagram instructions", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Mermaid diagrams");
    expect(prompt).toContain("ComplexitySignal");
  });

  it("should include diagram instructions in 'How to work'", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    const howToWorkIdx = prompt.indexOf("## How to work");
    expect(howToWorkIdx).toBeGreaterThan(-1);

    const howToWork = prompt.slice(howToWorkIdx);
    expect(howToWork).toContain("Generate diagrams");
  });

  it("should include instructions to write files directly via edit tool", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("write files directly using the edit tool");
    expect(prompt).toContain("Write files directly");
  });

  it("should include file autonomy instructions", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    // Autonomy is scoped to "inside the group's subfolder" post-regression.
    expect(prompt).toContain("full autonomy");
    expect(prompt).toContain("File naming");
    expect(prompt).toContain("Nested subdirectories");
    expect(prompt).toContain("Number of files");
  });

  describe("prompt-size budget", () => {
    it("truncates oversized exploration findings with a recovery note", () => {
      const group = makeGroup();
      const huge = "a".repeat(MAX_FINDINGS_CHARS * 2);
      const context = makeContext({
        groupFindings: makeFindings({ text: huge }),
      });

      const prompt = DocumentationAgent.buildPrompt(group, context);

      // The full huge blob must not appear verbatim.
      expect(prompt).not.toContain(huge);
      // A truncation note points the agent at the recovery action.
      expect(prompt).toContain("truncated");
      expect(prompt).toContain("re-run hem exploration");
    });

    it("caps the existing-docs section when many large docs are provided", () => {
      const group = makeGroup();
      const bigDoc = "x".repeat(MAX_EXISTING_DOC_CHARS * 3);
      const existingDocs = Array.from({ length: 20 }, (_, i) => ({
        path: `existing/doc-${i}.md`,
        content: bigDoc,
      }));
      const context = makeContext({ existingDocs });

      const prompt = DocumentationAgent.buildPrompt(group, context);

      // Section heading reports a dropped-docs note.
      expect(prompt).toMatch(/\d+ of 20 files?, full content; \d+ omitted/);
      // No single embedded doc is anywhere near the raw size.
      expect(prompt).not.toContain(bigDoc);
    });

    it("keeps prompt under MAX_PROMPT_CHARS with extreme inputs", () => {
      const group = makeGroup();
      const huge = "z".repeat(MAX_FINDINGS_CHARS * 4);
      const bigDoc = "q".repeat(MAX_EXISTING_DOC_CHARS * 5);
      const context = makeContext({
        groupFindings: makeFindings({ text: huge }),
        existingDocs: Array.from({ length: 30 }, (_, i) => ({
          path: `existing/doc-${i}.md`,
          content: bigDoc,
        })),
        mentionedDocPaths: Array.from(
          { length: 50 },
          (_, i) => `existing/other-${i}.md`,
        ),
      });

      const prompt = DocumentationAgent.buildPrompt(group, context);

      expect(prompt.length).toBeLessThanOrEqual(MAX_PROMPT_CHARS);
    });
  });
});

describe("truncateForPrompt", () => {
  it("returns input unchanged when within budget", () => {
    expect(truncateForPrompt("hello", 100, "note")).toBe("hello");
  });

  it("truncates long input and appends a note", () => {
    const result = truncateForPrompt("a".repeat(50), 10, "run cat file");
    expect(result.length).toBeGreaterThanOrEqual(10);
    expect(result).toContain("truncated");
    expect(result).toContain("run cat file");
  });

  it("reports the number of chars dropped", () => {
    const result = truncateForPrompt("a".repeat(100), 20, "note");
    expect(result).toContain("80 chars");
  });
});

// Keep the cross-group cap export reachable via the test suite so future
// callers don't accidentally remove it when refactoring.
describe("prompt-size constants", () => {
  it("cross-group cap is below the overall prompt cap", () => {
    expect(MAX_CROSS_GROUP_CHARS).toBeLessThan(MAX_PROMPT_CHARS);
  });

  it("existing-docs section cap is below the overall prompt cap", () => {
    expect(MAX_EXISTING_DOCS_SECTION_CHARS).toBeLessThan(MAX_PROMPT_CHARS);
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("DocumentationAgent.run", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("should create a session with the group label", async () => {
    const group = makeGroup({ label: "Authentication" });
    const provider = makeProvider();

    await new DocumentationAgent(provider).run(group, makeContext());

    expect(provider.createSession).toHaveBeenCalled();
  });

  it("should send a prompt to the session", async () => {
    const group = makeGroup({ label: "Authentication" });
    const provider = makeProvider();

    await new DocumentationAgent(provider).run(group, makeContext());

    expect(provider.prompt).toHaveBeenCalledTimes(1);
    const [sessionId, text] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(sessionId).toBe("session-123");
    expect(text).toContain("Authentication");
  });

  it("should pass agent: 'hem-doc' to prompt", async () => {
    const group = makeGroup();
    const provider = makeProvider();

    await new DocumentationAgent(provider).run(group, makeContext());

    const [, , options] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(options?.agent).toBe("hem-doc");
  });

  it("should NOT embed file contents in the prompt", async () => {
    const group = makeGroup();
    const provider = makeProvider();

    // The prompt should NOT contain file content — only paths
    const prompt = DocumentationAgent.buildPrompt(group, makeContext());
    expect(prompt).not.toContain("## Source Files");
    expect(prompt).not.toContain("```\nexport ");

    // run() should succeed without needing real files on disk
    const result = await new DocumentationAgent(provider).run(group, makeContext());
    expect(result).toBeUndefined();
  });

  it("should resolve successfully with void return", async () => {
    const group = makeGroup();
    const provider = makeProvider({
      promptResult: "All documentation files have been written.",
    });

    const result = await new DocumentationAgent(provider).run(group, makeContext());

    expect(result).toBeUndefined();
  });

  it("should resolve successfully even with null response", async () => {
    const group = makeGroup();
    const provider = makeProvider({
      promptResult: null,
    });

    const result = await new DocumentationAgent(provider).run(group, makeContext());

    expect(result).toBeUndefined();
  });

  it("should throw when prompt fails", async () => {
    const group = makeGroup();
    const provider = makeProvider({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new DocumentationAgent(provider).run(group, makeContext()),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should call verbose callback when provided", async () => {
    const group = makeGroup();
    const provider = makeProvider();
    const verbose = vi.fn();

    await new DocumentationAgent(provider).run(group, makeContext(), verbose);

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
  });

  it("should resolve successfully regardless of response content", async () => {
    const group = makeGroup();
    const provider = makeProvider({
      promptResult: "Here are the files I wrote:\n- infra/services.md\n\nAll done.",
    });

    const result = await new DocumentationAgent(provider).run(group, makeContext());

    expect(result).toBeUndefined();
  });

  it("should include exploration findings in the prompt when present in context", async () => {
    const group = makeGroup();
    const provider = makeProvider();
    const findings = makeFindings({
      text: "Handles JWT-based auth.\n\nHow are tokens refreshed? (auth.ts:42)",
    });
    const context = makeContext({ groupFindings: findings });

    await new DocumentationAgent(provider).run(group, context);

    const [, text] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(text).toContain("Handles JWT-based auth.");
    expect(text).toContain("How are tokens refreshed?");
  });
});
