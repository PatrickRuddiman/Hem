import { describe, it, expect, vi, beforeEach } from "vitest";
import { DocumentationAgent } from "../../../src/agents/documentation-agent.js";
import type { SessionClient, MessagePart, SessionTracker } from "../../../src/session.js";
import { promptAndWait } from "../../../src/session.js";

/** Trivial mock tracker — promptAndWait is mocked at module level so this is never called. */
const mockTracker: SessionTracker = { track: vi.fn().mockResolvedValue("done"), stop: vi.fn() };
import type {
  GenerationContext,
  FileGroup,
  FileInfo,
  ExplorationFindings,
  CodeQuestion,
  IntegrationDiscovery,
  ComplexitySignal,
  StyleGuideReference,
} from "../../../src/types.js";

// Mock promptAndWait so agent tests don't go through real polling
vi.mock("../../../src/session.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/session.js")>();
  return {
    ...actual,
    promptAndWait: vi.fn().mockResolvedValue([
      { type: "text", text: "Documentation complete." },
    ] as MessagePart[]),
  };
});

/*
 * Tests for src/agents/documentation-agent.ts
 *
 * Covers:
 *   - buildPrompt: prompt construction from FileGroup and GenerationContext
 *   - formatFindings: exploration findings formatting
 *   - summarizeCrossGroupFindings: cross-group context summarization
 *   - run(): full pipeline with mock client (returns void)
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
    questions: overrides?.questions ?? [],
    integrations: overrides?.integrations ?? [],
    complexitySignals: overrides?.complexitySignals ?? [],
    crossGroupDependencies: overrides?.crossGroupDependencies ?? [],
    styleGuides: overrides?.styleGuides ?? [],
    summary: overrides?.summary ?? "Test group handles authentication and user management.",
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

function makeClient(overrides?: {
  createResult?: { data?: { id: string }; error?: unknown };
  responseParts?: Array<{ type: string; text?: string }>;
  promptError?: unknown;
  createError?: unknown;
}): SessionClient {
  const sessionId = overrides?.createResult?.data?.id ?? "session-123";

  // Configure the promptAndWait mock for this test's response
  if (overrides?.promptError) {
    vi.mocked(promptAndWait).mockRejectedValue(
      overrides.promptError instanceof Error
        ? overrides.promptError
        : new Error(String(overrides.promptError)),
    );
  } else if (overrides?.responseParts) {
    vi.mocked(promptAndWait).mockResolvedValue(
      overrides.responseParts as MessagePart[],
    );
  } else {
    vi.mocked(promptAndWait).mockResolvedValue([
      { type: "text", text: "Documentation complete." },
    ] as MessagePart[]);
  }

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
      status: vi.fn().mockResolvedValue({ data: { [sessionId]: { type: "idle" } } }),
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

// ── formatFindings ──────────────────────────────────────────────────────

describe("DocumentationAgent.formatFindings", () => {
  it("should include the summary", () => {
    const findings = makeFindings({ summary: "Manages user authentication flows." });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toContain("**Summary**: Manages user authentication flows.");
  });

  it("should format questions with category and context", () => {
    const question: CodeQuestion = {
      question: "How does the JWT token refresh work?",
      context: "Token refresh logic in auth.ts:42",
      category: "operational",
      suggestedSource: "RFC 7519",
    };
    const findings = makeFindings({ questions: [question] });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toContain("**Questions to answer**:");
    expect(result).toContain("[operational] How does the JWT token refresh work?");
    expect(result).toContain("Context: Token refresh logic in auth.ts:42");
    expect(result).toContain("Suggested source: RFC 7519");
  });

  it("should format integrations with type and operational questions", () => {
    const integration: IntegrationDiscovery = {
      name: "PostgreSQL",
      type: "database",
      sourceLocations: ["db/connection.ts", "db/migrations.ts"],
      officialDocsUrl: "https://www.postgresql.org/docs/",
      operationalQuestions: ["How to monitor connection pool?"],
    };
    const findings = makeFindings({ integrations: [integration] });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toContain("**Integrations discovered**:");
    expect(result).toContain("**PostgreSQL** (database)");
    expect(result).toContain("Files: db/connection.ts, db/migrations.ts");
    expect(result).toContain("Official docs: https://www.postgresql.org/docs/");
    expect(result).toContain("How to monitor connection pool?");
  });

  it("should format complexity signals with diagram type", () => {
    const signal: ComplexitySignal = {
      type: "multi-service",
      description: "Auth flow involves 3 microservices",
      involvedFiles: ["auth.ts", "gateway.ts", "token-service.ts"],
      diagramType: "sequence",
    };
    const findings = makeFindings({ complexitySignals: [signal] });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toContain("**Complexity signals** (diagrams needed):");
    expect(result).toContain("[multi-service] Auth flow involves 3 microservices");
    expect(result).toContain("Suggested diagram: sequence");
    expect(result).toContain("Files: auth.ts, gateway.ts, token-service.ts");
  });

  it("should format style guides", () => {
    const guide: StyleGuideReference = {
      name: "ESLint config",
      filePath: ".eslintrc.json",
      type: "linter",
      description: "Enforces strict TypeScript rules",
    };
    const findings = makeFindings({ styleGuides: [guide] });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toContain("**Style guides found**:");
    expect(result).toContain("**ESLint config** (linter) — .eslintrc.json");
    expect(result).toContain("Enforces strict TypeScript rules");
  });

  it("should format cross-group dependencies", () => {
    const findings = makeFindings({
      crossGroupDependencies: ["user-group", "order-group"],
    });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toContain("**Cross-group dependencies**: user-group, order-group");
  });

  it("should omit empty sections", () => {
    const findings = makeFindings();

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).not.toContain("Questions to answer");
    expect(result).not.toContain("Integrations discovered");
    expect(result).not.toContain("Complexity signals");
    expect(result).not.toContain("Style guides found");
    expect(result).not.toContain("Cross-group dependencies");
  });

  it("should handle integration without official docs URL", () => {
    const integration: IntegrationDiscovery = {
      name: "Redis",
      type: "database",
      sourceLocations: ["cache.ts"],
      operationalQuestions: [],
    };
    const findings = makeFindings({ integrations: [integration] });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toContain("**Redis** (database)");
    expect(result).not.toContain("Official docs:");
  });

  it("should handle question without suggested source", () => {
    const question: CodeQuestion = {
      question: "Why is retry logic needed?",
      context: "Retry wrapper in client.ts",
      category: "conceptual",
    };
    const findings = makeFindings({ questions: [question] });

    const result = DocumentationAgent.formatFindings(findings);

    expect(result).toContain("[conceptual] Why is retry logic needed?");
    expect(result).not.toContain("Suggested source:");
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
      makeFindings({ groupId: "test-group", summary: "Current group" }),
      makeFindings({ groupId: "other-group", summary: "Other group summary" }),
    ];

    const result = DocumentationAgent.summarizeCrossGroupFindings(findings, "test-group");

    expect(result).not.toContain("Current group");
    expect(result).toContain("other-group");
    expect(result).toContain("Other group summary");
  });

  it("should include integration names from other groups", () => {
    const findings = [
      makeFindings({
        groupId: "db-group",
        summary: "Database layer",
        integrations: [
          {
            name: "PostgreSQL",
            type: "database",
            sourceLocations: ["db.ts"],
            operationalQuestions: [],
          },
          {
            name: "Redis",
            type: "database",
            sourceLocations: ["cache.ts"],
            operationalQuestions: [],
          },
        ],
      }),
    ];

    const result = DocumentationAgent.summarizeCrossGroupFindings(findings, "test-group");

    expect(result).toContain("Integrations: PostgreSQL, Redis");
  });

  it("should include cross-group dependencies from other groups", () => {
    const findings = [
      makeFindings({
        groupId: "api-group",
        summary: "API layer",
        crossGroupDependencies: ["auth-group", "db-group"],
      }),
    ];

    const result = DocumentationAgent.summarizeCrossGroupFindings(findings, "test-group");

    expect(result).toContain("Dependencies: auth-group, db-group");
  });

  it("should handle multiple other groups", () => {
    const findings = [
      makeFindings({ groupId: "test-group", summary: "Skip me" }),
      makeFindings({ groupId: "group-a", summary: "Group A does X" }),
      makeFindings({ groupId: "group-b", summary: "Group B does Y" }),
    ];

    const result = DocumentationAgent.summarizeCrossGroupFindings(findings, "test-group");

    expect(result).toContain("group-a");
    expect(result).toContain("Group A does X");
    expect(result).toContain("group-b");
    expect(result).toContain("Group B does Y");
  });

  it("should return no-groups message when only the current group exists", () => {
    const findings = [
      makeFindings({ groupId: "test-group", summary: "Only me" }),
    ];

    const result = DocumentationAgent.summarizeCrossGroupFindings(findings, "test-group");

    expect(result).toBe("No other groups explored.");
  });
});

// ── buildPrompt ─────────────────────────────────────────────────────────

describe("DocumentationAgent.buildPrompt", () => {
  it("should include documentation agent role in the prompt", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("documentation agent");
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
      summary: "Auth module uses JWT tokens.",
      questions: [
        {
          question: "How does token refresh work?",
          context: "auth.ts:42",
          category: "operational",
        },
      ],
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
        makeFindings({ groupId: "test-group", summary: "Current group" }),
        makeFindings({
          groupId: "db-group",
          summary: "Database operations",
          integrations: [
            {
              name: "PostgreSQL",
              type: "database",
              sourceLocations: ["db.ts"],
              operationalQuestions: [],
            },
          ],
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

    expect(prompt).toContain("full autonomy");
    expect(prompt).toContain("File naming");
    expect(prompt).toContain("Directory structure");
    expect(prompt).toContain("Number of files");
  });

  it("should include TSG inline writing instructions", () => {
    const group = makeGroup();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(group, context);

    expect(prompt).toContain("Write TSGs inline");
    expect(prompt).toContain("tsgs/");
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("DocumentationAgent.run", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(promptAndWait).mockClear();
    // Restore default mock implementation after restoreAllMocks
    vi.mocked(promptAndWait).mockResolvedValue([
      { type: "text", text: "Documentation complete." },
    ] as MessagePart[]);
  });

  it("should create a session with the group label", async () => {
    const group = makeGroup({ label: "Authentication" });
    const client = makeClient();

    await new DocumentationAgent(client, mockTracker).run(group, makeContext());

    expect(client.session.create).toHaveBeenCalledWith({
      body: { title: "Hem: doc — Authentication" },
    });
  });

  it("should send a prompt to the session", async () => {
    const group = makeGroup({ label: "Authentication" });
    const client = makeClient();

    await new DocumentationAgent(client, mockTracker).run(group, makeContext());

    expect(promptAndWait).toHaveBeenCalledTimes(1);
    const [, sessionId, parts] = vi.mocked(promptAndWait).mock.calls[0]!;
    expect(sessionId).toBe("session-123");
    expect(parts[0].text).toContain("Authentication");
  });

  it("should pass agent: 'hem-doc' to promptAndWait", async () => {
    const group = makeGroup();
    const client = makeClient();

    await new DocumentationAgent(client, mockTracker).run(group, makeContext());

    const [, , , options] = vi.mocked(promptAndWait).mock.calls[0]!;
    expect(options?.agent).toBe("hem-doc");
  });

  it("should NOT embed file contents in the prompt", async () => {
    const group = makeGroup();
    const client = makeClient();

    // The prompt should NOT contain file content — only paths
    const prompt = DocumentationAgent.buildPrompt(group, makeContext());
    expect(prompt).not.toContain("## Source Files");
    expect(prompt).not.toContain("```\nexport ");

    // run() should succeed without needing real files on disk
    const result = await new DocumentationAgent(client, mockTracker).run(group, makeContext());
    expect(result).toBeUndefined();
  });

  it("should resolve successfully with void return", async () => {
    const group = makeGroup();
    const client = makeClient({
      responseParts: [
        {
          type: "text",
          text: "All documentation files have been written.",
        },
      ],
    });

    const result = await new DocumentationAgent(client, mockTracker).run(group, makeContext());

    expect(result).toBeUndefined();
  });

  it("should resolve successfully even with empty response", async () => {
    const group = makeGroup();
    const client = makeClient({
      responseParts: [{ type: "text", text: "" }],
    });

    const result = await new DocumentationAgent(client, mockTracker).run(group, makeContext());

    expect(result).toBeUndefined();
  });

  it("should throw when session creation fails with error", async () => {
    const group = makeGroup();
    const client = makeClient({
      createResult: { data: undefined, error: "API error" },
    });

    await expect(
      new DocumentationAgent(client, mockTracker).run(group, makeContext()),
    ).rejects.toThrow("Failed to create session");
  });

  it("should throw when session creation throws", async () => {
    const group = makeGroup();
    const client = makeClient({
      createError: new Error("Network failure"),
    });

    await expect(
      new DocumentationAgent(client, mockTracker).run(group, makeContext()),
    ).rejects.toThrow("Network failure");
  });

  it("should throw when prompt fails", async () => {
    const group = makeGroup();
    const client = makeClient({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new DocumentationAgent(client, mockTracker).run(group, makeContext()),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should call verbose callback when provided", async () => {
    const group = makeGroup();
    const client = makeClient();
    const verbose = vi.fn();

    await new DocumentationAgent(client, mockTracker).run(group, makeContext(), verbose);

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
  });

  it("should handle response with non-text parts gracefully", async () => {
    const group = makeGroup();
    const client = makeClient({
      responseParts: [
        { type: "image", text: undefined },
        { type: "text", text: "Done writing documentation." },
      ],
    });

    const result = await new DocumentationAgent(client, mockTracker).run(group, makeContext());

    expect(result).toBeUndefined();
  });

  it("should include exploration findings in the prompt when present in context", async () => {
    const group = makeGroup();
    const client = makeClient();
    const findings = makeFindings({
      summary: "Handles JWT-based auth.",
      questions: [
        {
          question: "How are tokens refreshed?",
          context: "auth.ts:42",
          category: "operational",
        },
      ],
    });
    const context = makeContext({ groupFindings: findings });

    await new DocumentationAgent(client, mockTracker).run(group, context);

    const [, , parts] = vi.mocked(promptAndWait).mock.calls[0]!;
    const promptText = parts[0].text;
    expect(promptText).toContain("Handles JWT-based auth.");
    expect(promptText).toContain("How are tokens refreshed?");
  });

  it("should resolve successfully regardless of response content", async () => {
    const group = makeGroup();
    const client = makeClient({
      responseParts: [
        {
          type: "text",
          text: "Here are the files I wrote:\n- infra/services.md\n\nAll done.",
        },
      ],
    });

    const result = await new DocumentationAgent(client, mockTracker).run(group, makeContext());

    expect(result).toBeUndefined();
  });
});
