import { describe, it, expect, vi, beforeEach } from "vitest";
import { ExplorationAgent } from "../../../src/agents/exploration-agent.js";
import type { SessionClient, MessagePart, SessionTracker } from "../../../src/session.js";
import { promptAndWait } from "../../../src/session.js";
import type { FileGroup, FileInfo, ExplorationFindings } from "../../../src/types.js";

/** Trivial mock tracker — promptAndWait is mocked at module level so this is never called. */
const mockTracker: SessionTracker = { track: vi.fn().mockResolvedValue("done"), stop: vi.fn() };
import { AuthExpiredError } from "../../../src/auth.js";

// Mock promptAndWait so agent tests don't go through real polling
vi.mock("../../../src/session.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/session.js")>();
  return {
    ...actual,
    promptAndWait: vi.fn().mockResolvedValue([
      { type: "text", text: "{}" },
    ] as MessagePart[]),
  };
});

/*
 * Tests for src/agents/exploration-agent.ts
 *
 * Covers:
 *   - buildPrompt: prompt construction from group, sourceRoot, and allGroups
 *   - parseResponse: JSON extraction and validation
 *   - run(): full pipeline with mock client, error handling, AuthExpiredError propagation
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

function makeValidFindings(groupId = "user-feature"): ExplorationFindings {
  return {
    groupId,
    questions: [
      {
        question: "Where is user session data stored?",
        context: "Call to redis.setex() in user/service.ts:34",
        category: "operational",
        suggestedSource: "Redis documentation",
      },
      {
        question: "What validation rules apply to user registration?",
        context: "Joi schema in user/controller.ts:12",
        category: "conceptual",
      },
    ],
    integrations: [
      {
        name: "Redis",
        type: "database",
        sourceLocations: ["user/service.ts"],
        officialDocsUrl: "https://redis.io/docs/",
        operationalQuestions: [
          "How to monitor cache hit rates?",
          "How to flush user sessions?",
        ],
      },
    ],
    complexitySignals: [
      {
        type: "data-flow",
        description: "User registration involves 3 services",
        involvedFiles: ["user/controller.ts", "user/service.ts"],
        diagramType: "sequence",
      },
    ],
    crossGroupDependencies: ["auth-feature"],
    styleGuides: [],
    summary: "The user feature handles registration and session management.",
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
      { type: "text", text: JSON.stringify(makeValidFindings()) },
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
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({
        stream: (async function* () { /* empty */ })(),
      }),
    },
  };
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
    // Should NOT include the current group in the "other groups" section
    // (the current group appears in the task section, not in the other groups section)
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

  it("should include output format instructions with JSON schema", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Output format");
    expect(prompt).toContain("ExplorationFindings");
    expect(prompt).toContain("questions");
    expect(prompt).toContain("integrations");
    expect(prompt).toContain("complexitySignals");
    expect(prompt).toContain("crossGroupDependencies");
    expect(prompt).toContain("styleGuides");
    expect(prompt).toContain("summary");
  });

  it("should instruct raw JSON output (no code fences)", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Do NOT wrap in markdown code fences");
    expect(prompt).toContain("Return raw JSON only");
  });

  it("should include question category types", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("operational");
    expect(prompt).toContain("conceptual");
    expect(prompt).toContain("architectural");
    expect(prompt).toContain("troubleshooting");
  });

  it("should include quality standard #1: answer the questions code asks", () => {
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
    expect(prompt).toContain("operationalQuestions");
  });

  it("should instruct categorization of questions", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Categorize each question as `operational`, `conceptual`, `architectural`");
    expect(prompt).toContain("`category` field");
  });

  it("should instruct suggesting sources for answers", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Suggest sources where answers might be found");
    expect(prompt).toContain("suggestedSource");
    expect(prompt).toContain("Azure Application");
    expect(prompt).toContain("AWS Secrets Manager");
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

  it("should define all four question categories with descriptions", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("`operational` — accessing, querying, monitoring, rotating credentials");
    expect(prompt).toContain("`conceptual` — understanding design choices, patterns, limitations");
    expect(prompt).toContain("`architectural` — system-level fit, dependencies, failure impact");
    expect(prompt).toContain("`troubleshooting` — diagnosing failures, reading logs, recovery steps");
  });

  // ── FR-006: No Verbatim Source Code Prohibition (T019) ──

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

  it("should require context field to use file path + line number references", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("`context` field in each question MUST reference code by file path");
    expect(prompt).toContain("line number, NOT by embedding code snippets");
    // Should include correct/wrong examples
    expect(prompt).toContain("CORRECT");
    expect(prompt).toContain("WRONG");
    expect(prompt).toContain("Call to AddApplicationInsights() in startup.ts:42");
  });

  it("should require sourceLocations to contain file paths not code excerpts", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("`sourceLocations` array in each integration MUST contain file path");
    expect(prompt).toContain("NOT code excerpts");
  });

  it("should instruct describing patterns in prose instead of copying code", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("describe what the code does, use prose");
    expect(prompt).toContain("of copying a function body");
    expect(prompt).toContain("you MUST NOT");
    expect(prompt).toContain("reproduce their implementation code");
  });

  // ── Style Guide Discovery (T036 — US7, FR-012) ──

  it("should instruct systematic search for style guides in step 6", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Find style guides");
    expect(prompt).toContain("Systematically search for style guides");
    expect(prompt).toContain("StyleGuideReference");
  });

  it("should instruct looking for .editorconfig files as coding-style", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("`.editorconfig`");
    expect(prompt).toContain('type: "coding-style"');
  });

  it("should instruct looking for ESLint configuration files as linter", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("ESLint config");
    expect(prompt).toContain(".eslintrc.*");
    expect(prompt).toContain("eslint.config.*");
    expect(prompt).toContain('type: "linter"');
  });

  it("should instruct looking for Prettier configuration files as formatter", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Prettier config");
    expect(prompt).toContain(".prettierrc.*");
    expect(prompt).toContain("prettier.config.*");
    expect(prompt).toContain('type: "formatter"');
  });

  it("should instruct looking for Stylelint configuration files as linter", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Stylelint config");
    expect(prompt).toContain(".stylelintrc.*");
  });

  it("should instruct looking for brand asset directories", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Brand asset directories");
    expect(prompt).toContain("assets/brand/");
    expect(prompt).toContain("public/brand/");
    expect(prompt).toContain('type: "brand"');
  });

  it("should instruct looking for design token files", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Design token files");
    expect(prompt).toContain("tokens.json");
    expect(prompt).toContain("design-tokens.*");
    expect(prompt).toContain('type: "design-system"');
  });

  it("should instruct looking for style guide documents (STYLE_GUIDE.md, BRAND.md, CONTRIBUTING.md)", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("STYLE_GUIDE.md");
    expect(prompt).toContain("BRAND.md");
    expect(prompt).toContain("CONTRIBUTING.md");
  });

  it("should instruct returning empty styleGuides array when none found (no placeholders)", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("empty `styleGuides` array");
    expect(prompt).toContain("do NOT");
    expect(prompt).toContain("generate placeholders");
  });

  it("should require populating name, filePath, type, and description for each style guide", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("`name`");
    expect(prompt).toContain("`filePath`");
    expect(prompt).toContain("`type`");
    expect(prompt).toContain("`description`");
  });

  // ── Google Markdown Style Guide (T025 — FR-010) ──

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

  it("should require single H1 per document", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Single H1 per document");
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
    expect(prompt).toContain("<br>");
    expect(prompt).toContain("<b>");
    expect(prompt).toContain("<table>");
  });

  it("should require keeping documents short and focused", () => {
    const group = makeGroup();
    const prompt = ExplorationAgent.buildPrompt(group, "/project/src", makeAllGroups());

    expect(prompt).toContain("Keep documents short and focused");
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

// ── parseResponse ───────────────────────────────────────────────────────

describe("ExplorationAgent.parseResponse", () => {
  it("should parse valid raw JSON response", () => {
    const findings = makeValidFindings();
    const response = JSON.stringify(findings);

    const result = ExplorationAgent.parseResponse(response, "user-feature");

    expect(result).not.toBeNull();
    expect(result!.groupId).toBe("user-feature");
    expect(result!.questions).toHaveLength(2);
    expect(result!.integrations).toHaveLength(1);
    expect(result!.complexitySignals).toHaveLength(1);
    expect(result!.crossGroupDependencies).toEqual(["auth-feature"]);
    expect(result!.summary).toContain("user feature");
  });

  it("should parse JSON wrapped in code fences", () => {
    const findings = makeValidFindings();
    const response = "```json\n" + JSON.stringify(findings, null, 2) + "\n```";

    const result = ExplorationAgent.parseResponse(response, "user-feature");

    expect(result).not.toBeNull();
    expect(result!.groupId).toBe("user-feature");
    expect(result!.questions).toHaveLength(2);
  });

  it("should parse JSON wrapped in plain code fences", () => {
    const findings = makeValidFindings();
    const response = "```\n" + JSON.stringify(findings) + "\n```";

    const result = ExplorationAgent.parseResponse(response, "user-feature");

    expect(result).not.toBeNull();
    expect(result!.groupId).toBe("user-feature");
  });

  it("should use groupId from response when present", () => {
    const findings = makeValidFindings("custom-group");
    const response = JSON.stringify(findings);

    const result = ExplorationAgent.parseResponse(response, "fallback-group");

    expect(result).not.toBeNull();
    expect(result!.groupId).toBe("custom-group");
  });

  it("should use fallback groupId when not in response", () => {
    const findings = makeValidFindings();
    // Remove groupId from the response
    const obj = JSON.parse(JSON.stringify(findings));
    delete obj.groupId;
    const response = JSON.stringify(obj);

    const result = ExplorationAgent.parseResponse(response, "fallback-group");

    expect(result).not.toBeNull();
    expect(result!.groupId).toBe("fallback-group");
  });

  it("should return null for invalid JSON", () => {
    const result = ExplorationAgent.parseResponse("not valid json", "group");

    expect(result).toBeNull();
  });

  it("should return null for non-object JSON", () => {
    const result = ExplorationAgent.parseResponse("[1, 2, 3]", "group");

    expect(result).toBeNull();
  });

  it("should return null when questions is missing", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    delete obj.questions;

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when integrations is missing", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    delete obj.integrations;

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when complexitySignals is missing", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    delete obj.complexitySignals;

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when crossGroupDependencies is missing", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    delete obj.crossGroupDependencies;

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when styleGuides is missing", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    delete obj.styleGuides;

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when summary is missing", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    delete obj.summary;

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when question has invalid category", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    obj.questions[0].category = "invalid-category";

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when integration has invalid type", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    obj.integrations[0].type = "invalid-type";

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when question is missing required fields", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    obj.questions[0] = { question: "Missing context" };

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when integration is missing required fields", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    obj.integrations[0] = { name: "Missing fields" };

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when crossGroupDependencies contains non-strings", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    obj.crossGroupDependencies = [42];

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should return null when styleGuide entry is missing required fields", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    obj.styleGuides = [{ name: "ESLint" }];

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).toBeNull();
  });

  it("should accept valid findings with empty arrays", () => {
    const findings: ExplorationFindings = {
      groupId: "empty-group",
      questions: [],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "An empty group.",
    };

    const result = ExplorationAgent.parseResponse(
      JSON.stringify(findings),
      "empty-group",
    );

    expect(result).not.toBeNull();
    expect(result!.questions).toHaveLength(0);
    expect(result!.integrations).toHaveLength(0);
    expect(result!.summary).toBe("An empty group.");
  });

  it("should accept optional suggestedSource in questions", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    // Second question has no suggestedSource - that's valid
    delete obj.questions[1].suggestedSource;

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).not.toBeNull();
  });

  it("should accept optional officialDocsUrl in integrations", () => {
    const findings = makeValidFindings();
    const obj = JSON.parse(JSON.stringify(findings));
    delete obj.integrations[0].officialDocsUrl;

    const result = ExplorationAgent.parseResponse(JSON.stringify(obj), "group");

    expect(result).not.toBeNull();
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("ExplorationAgent.run", () => {
  beforeEach(() => {
    vi.mocked(promptAndWait).mockClear();
    // Restore default mock implementation
    vi.mocked(promptAndWait).mockResolvedValue([
      { type: "text", text: JSON.stringify(makeValidFindings()) },
    ] as MessagePart[]);
  });

  it("should create a session with the group label", async () => {
    const group = makeGroup({ label: "User Feature" });
    const client = makeClient();

    await new ExplorationAgent(client, mockTracker).run(group, "/project/src", makeAllGroups());

    expect(client.session.create).toHaveBeenCalledWith({
      body: { title: "hemline: explore — User Feature" },
    });
  });

  it("should send a prompt with agent: 'hemline-explore'", async () => {
    const group = makeGroup();
    const client = makeClient();

    await new ExplorationAgent(client, mockTracker).run(group, "/project/src", makeAllGroups());

    expect(promptAndWait).toHaveBeenCalledTimes(1);
    const [, sessionId, parts, options] = vi.mocked(promptAndWait).mock.calls[0]!;
    expect(sessionId).toBe("session-123");
    expect(options?.agent).toBe("hemline-explore");
    expect(parts[0].text).toContain("User Feature");
  });

  it("should return parsed ExplorationFindings on success", async () => {
    const group = makeGroup();
    const client = makeClient();

    const result = await new ExplorationAgent(client, mockTracker).run(
      group,
      "/project/src",
      makeAllGroups(),
    );

    expect(result.groupId).toBe("user-feature");
    expect(result.questions.length).toBeGreaterThan(0);
    expect(result.integrations.length).toBeGreaterThan(0);
    expect(result.summary).toBeDefined();
  });

  it("should handle response wrapped in code fences", async () => {
    const findings = makeValidFindings();
    const client = makeClient({
      responseParts: [
        {
          type: "text",
          text: "```json\n" + JSON.stringify(findings, null, 2) + "\n```",
        },
      ],
    });

    const result = await new ExplorationAgent(client, mockTracker).run(
      makeGroup(),
      "/project/src",
      makeAllGroups(),
    );

    expect(result.groupId).toBe("user-feature");
  });

  it("should throw when session creation fails with error", async () => {
    const client = makeClient({
      createResult: { data: undefined, error: "API error" },
    });

    await expect(
      new ExplorationAgent(client, mockTracker).run(makeGroup(), "/project/src", makeAllGroups()),
    ).rejects.toThrow("Failed to create session for exploration");
  });

  it("should throw when session creation throws", async () => {
    const client = makeClient({
      createError: new Error("Network failure"),
    });

    await expect(
      new ExplorationAgent(client, mockTracker).run(makeGroup(), "/project/src", makeAllGroups()),
    ).rejects.toThrow("Network failure");
  });

  it("should propagate AuthExpiredError from session creation throw", async () => {
    const client = makeClient({
      createError: new AuthExpiredError("provider", "expired"),
    });

    await expect(
      new ExplorationAgent(client, mockTracker).run(makeGroup(), "/project/src", makeAllGroups()),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw AuthExpiredError when createResult.error indicates auth failure", async () => {
    const client = makeClient({
      createResult: { data: undefined, error: { status: 401, message: "Unauthorized" } },
    });

    await expect(
      new ExplorationAgent(client, mockTracker).run(makeGroup(), "/project/src", makeAllGroups()),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw AuthExpiredError when session creation throws isAuthExpired error", async () => {
    const client: SessionClient = {
      session: {
        create: vi.fn().mockRejectedValue({ status: 403, message: "Forbidden" }),
        promptAsync: vi.fn(),
        status: vi.fn(),
        messages: vi.fn(),
      },
    };

    await expect(
      new ExplorationAgent(client, mockTracker).run(makeGroup(), "/project/src", makeAllGroups()),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw when prompt fails", async () => {
    const client = makeClient({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new ExplorationAgent(client, mockTracker).run(makeGroup(), "/project/src", makeAllGroups()),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should throw when response is not valid JSON", async () => {
    const client = makeClient({
      responseParts: [{ type: "text", text: "This is not JSON at all" }],
    });

    await expect(
      new ExplorationAgent(client, mockTracker).run(makeGroup(), "/project/src", makeAllGroups()),
    ).rejects.toThrow("Failed to parse exploration findings");
  });

  it("should throw when response is empty", async () => {
    const client = makeClient({
      responseParts: [{ type: "text", text: "" }],
    });

    await expect(
      new ExplorationAgent(client, mockTracker).run(makeGroup(), "/project/src", makeAllGroups()),
    ).rejects.toThrow("Failed to parse exploration findings");
  });

  it("should call verbose callback when provided", async () => {
    const client = makeClient();
    const verbose = vi.fn();

    await new ExplorationAgent(client, mockTracker).run(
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
    expect(calls.some((c) => c.includes("Parsed"))).toBe(true);
  });

  it("should handle response with mixed part types", async () => {
    const findings = makeValidFindings();
    const client = makeClient({
      responseParts: [
        { type: "tool_use" },
        { type: "text", text: JSON.stringify(findings) },
        { type: "image" },
      ],
    });

    const result = await new ExplorationAgent(client, mockTracker).run(
      makeGroup(),
      "/project/src",
      makeAllGroups(),
    );

    expect(result.groupId).toBe("user-feature");
    expect(result.questions).toHaveLength(2);
  });
});
