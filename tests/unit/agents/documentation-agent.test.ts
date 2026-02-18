import { describe, it, expect, vi, beforeEach } from "vitest";
import { DocumentationAgent } from "../../../src/agents/documentation-agent.js";
import type { SessionClient } from "../../../src/session.js";
import type {
  PlannedTopic,
  GenerationContext,
  FileGroup,
  FileInfo,
  ExplorationFindings,
  CodeQuestion,
  IntegrationDiscovery,
  ComplexitySignal,
  StyleGuideReference,
} from "../../../src/types.js";

/*
 * Tests for src/agents/documentation-agent.ts
 *
 * Covers:
 *   - buildPrompt: prompt construction from topic and context (no file contents)
 *   - formatFindings: exploration findings formatting
 *   - summarizeCrossGroupFindings: cross-group context summarization
 *   - run(): full pipeline with mock client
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

function makeGroup(files: FileInfo[]): FileGroup {
  return {
    id: "test-group",
    label: "Test Group",
    type: "vertical",
    files,
    directory: "src",
  };
}

function makeTopic(overrides?: Partial<PlannedTopic>): PlannedTopic {
  const files = overrides?.group?.files ?? [makeFile("auth.ts"), makeFile("user.ts")];
  return {
    id: overrides?.id ?? "test-topic",
    title: overrides?.title ?? "Authentication",
    group: overrides?.group ?? makeGroup(files),
    outputPath: overrides?.outputPath ?? "features/auth.md",
    level: overrides?.level ?? "module",
    dependsOn: overrides?.dependsOn ?? [],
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
    allGroups: overrides?.allGroups ?? [
      { id: "test-topic", label: "Authentication", files: ["auth.ts", "user.ts"] },
    ],
    completedPages: overrides?.completedPages ?? [],
    template: overrides?.template ?? "# {title}\n\n## Overview\n\n## Related Files\n\n## Architecture\n\n## Concepts\n\n## Cross-References",
    explorationFindings: overrides?.explorationFindings ?? [],
    groupFindings: overrides?.groupFindings,
    existingDocs: overrides?.existingDocs ?? [],
    tsgTopics: overrides?.tsgTopics,
  };
}

function makeClient(overrides?: {
  createResult?: { data?: { id: string }; error?: unknown };
  responseParts?: Array<{ type: string; text?: string }>;
  promptError?: unknown;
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
      prompt: overrides?.promptError
        ? vi.fn().mockRejectedValue(
            overrides.promptError instanceof Error
              ? overrides.promptError
              : new Error(String(overrides.promptError)),
          )
        : vi.fn().mockResolvedValue({
            data: {
              info: { role: "assistant" },
              parts: overrides?.responseParts ?? [
                {
                  type: "text",
                  text: "# Authentication\n\n## Overview\n\nAuth overview.\n\n## Related Files\n\n- `auth.ts` — Auth module\n\n## Architecture\n\nArchitecture details.\n\n## Concepts\n\nKey concepts.\n\n## Cross-References\n\n[User](./user.md) — User management",
                },
              ],
            },
            error: undefined,
          }),
      messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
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
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("documentation agent");
    expect(prompt).toContain("answers the questions the code asks");
  });

  it("should include topic title and group ID", () => {
    const topic = makeTopic({ title: "User Management" });
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("User Management");
    expect(prompt).toContain("test-group");
  });

  it("should include file paths but NOT file contents", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    // File paths should be listed
    expect(prompt).toContain("`auth.ts`");
    expect(prompt).toContain("`user.ts`");
    // No Source Files section with embedded contents
    expect(prompt).not.toContain("## Source Files");
  });

  it("should include source root", () => {
    const topic = makeTopic();
    const context = makeContext({ sourceRoot: "/home/dev/project" });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("**Source root**: /home/dev/project");
  });

  it("should include topic level", () => {
    const topic = makeTopic({ level: "overview" });
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("**Topic level**: overview");
  });

  it("should include the template", () => {
    const topic = makeTopic();
    const context = makeContext({ template: "# CUSTOM TEMPLATE\n## Section" });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("# CUSTOM TEMPLATE");
    expect(prompt).toContain("## Section");
  });

  it("should include documentation quality standards", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("## Documentation quality standards");
    expect(prompt).toContain("Answer the questions the code asks");
    expect(prompt).toContain("WHAT/WHY/HOW structure");
    expect(prompt).toContain("No verbatim source code");
    expect(prompt).toContain("Google Markdown style guide");
    expect(prompt).toContain("Mermaid diagrams");
    expect(prompt).toContain("Cross-references");
  });

  it("should include tool-based exploration instructions", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("## How to work");
    expect(prompt).toContain("Read files using tools");
    expect(prompt).toContain("Do NOT ask me to provide file contents");
    expect(prompt).toContain("webfetch");
  });

  it("should include exploration findings when present", () => {
    const topic = makeTopic();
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

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("## Exploration findings for this group");
    expect(prompt).toContain("Auth module uses JWT tokens.");
    expect(prompt).toContain("How does token refresh work?");
  });

  it("should show fallback message when no group findings available", () => {
    const topic = makeTopic();
    const context = makeContext({ groupFindings: undefined });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("No exploration findings available");
    expect(prompt).toContain("Use tools to read and analyze");
  });

  it("should include cross-group context from all findings", () => {
    const topic = makeTopic();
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

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("## Cross-group context");
    expect(prompt).toContain("db-group");
    expect(prompt).toContain("Database operations");
    expect(prompt).toContain("PostgreSQL");
  });

  it("should include other documentation pages when multiple groups exist", () => {
    const topic = makeTopic({ id: "auth-topic" });
    const context = makeContext({
      allGroups: [
        { id: "auth-topic", label: "Auth", files: ["auth.ts"] },
        { id: "user-topic", label: "User", files: ["user.ts", "profile.ts"] },
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Other documentation pages being generated");
    expect(prompt).toContain("User");
    expect(prompt).toContain("user.ts, profile.ts");
  });

  it("should omit other-pages section when only one group exists", () => {
    const topic = makeTopic();
    const context = makeContext({
      allGroups: [{ id: "test-topic", label: "Auth", files: ["auth.ts"] }],
    });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).not.toContain("Other documentation pages being generated");
  });

  it("should include completed pages when available", () => {
    const topic = makeTopic();
    const context = makeContext({
      completedPages: [
        { id: "user", title: "User Management", path: "features/user.md" },
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Already completed pages");
    expect(prompt).toContain("User Management");
    expect(prompt).toContain("features/user.md");
  });

  it("should omit completed pages section when none exist", () => {
    const topic = makeTopic();
    const context = makeContext({ completedPages: [] });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).not.toContain("Already completed pages");
  });

  it("should include output path in task section", () => {
    const topic = makeTopic({ outputPath: "modules/auth.md" });
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("modules/auth.md");
  });

  it("should include output format instructions", () => {
    const topic = makeTopic({ title: "Auth Module" });
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("## Output format");
    expect(prompt).toContain("Do NOT wrap in code fences");
    expect(prompt).toContain("# Auth Module");
  });

  it("should reference topic level in WHAT/WHY/HOW section", () => {
    const topic = makeTopic({ level: "tsg" });
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("tsg-level document");
  });

  // ── Quality Standard: Answer Every Question (T014) ──────────────────

  it("should include the 'Answer Every Question' quality standard section", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("## Quality Standard: Answer Every Question");
    expect(prompt).toContain("every question from the exploration findings");
    expect(prompt).toContain("MUST be answered in the generated documentation");
    expect(prompt).toContain("NEVER silently skip a question");
  });

  it("should instruct use of webfetch with officialDocsUrl for integration research", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Use `webfetch` to research answers");
    expect(prompt).toContain("`officialDocsUrl`");
    expect(prompt).toContain("official/authoritative sources");
  });

  it("should instruct addressing HOW not just WHAT for integrations", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Address HOW, not just WHAT");
    expect(prompt).toContain("HOW to");
    expect(prompt).toContain("access, query, monitor, and troubleshoot");
  });

  it("should instruct answering every operationalQuestions entry", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Answer operational questions");
    expect(prompt).toContain("`operationalQuestions` entry");
  });

  it("should include database integration guidance", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Database integrations");
    expect(prompt).toContain("connection strings");
    expect(prompt).toContain("Backup procedures");
    expect(prompt).toContain("Connectivity troubleshooting");
  });

  it("should include monitoring integration guidance", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Monitoring integrations");
    expect(prompt).toContain("monitoring dashboard");
    expect(prompt).toContain("Useful queries specific to this application");
    expect(prompt).toContain("Data retention");
  });

  it("should include secrets management guidance", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Secrets / credential management");
    expect(prompt).toContain("rotate secrets");
    expect(prompt).toContain("secret expires");
  });

  it("should include messaging integration guidance", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Messaging integrations");
    expect(prompt).toContain("queue depth");
    expect(prompt).toContain("replay failed messages");
    expect(prompt).toContain("Retry semantics");
  });

  it("should include cloud service integration guidance", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Cloud service integrations");
    expect(prompt).toContain("cloud console");
    expect(prompt).toContain("monitor costs");
  });

  it("should include enhanced 'How to work' step 2 with webfetch and officialDocsUrl", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Answer EVERY question — no exceptions");
    expect(prompt).toContain("`officialDocsUrl`");
    expect(prompt).toContain("NEVER silently omit a question");
  });

  // ── FR-006 / FR-007: No verbatim source code (T017) ─────────────────

  it("should include FR-006/FR-007 prohibition label in principle 3", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("No verbatim source code (FR-006 / FR-007)");
    expect(prompt).toContain("Follow these rules strictly");
  });

  it("should prohibit embedding verbatim project source code (FR-006)", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("MUST NOT embed verbatim project source code");
    expect(prompt).toContain("Do NOT copy code from");
    expect(prompt).toContain("`src/` or equivalent directories into fenced code blocks");
  });

  it("should require source file references by path link only (FR-007)", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("MUST reference source files by path link only");
    expect(prompt).toContain("See [src/orchestrator.ts](src/orchestrator.ts)");
    expect(prompt).toContain("Defined in src/orchestrator.ts:42");
  });

  it("should allow operational commands only in TSG pages", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("MAY include operational commands, queries, and diagnostic scripts");
    expect(prompt).toContain('ONLY in TSG pages (pages where the topic level is "tsg")');
    expect(prompt).toContain("Non-TSG pages");
    expect(prompt).toContain("NEVER contain executable code blocks");
  });

  it("should instruct prose-based concept illustration instead of code copying", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("describe the pattern in prose rather");
    expect(prompt).toContain("than copying code");
    expect(prompt).toContain("instead of pasting a function body");
  });

  it("should include output format key rules for answering questions", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Key rules:");
    expect(prompt).toContain("Every question from the exploration findings MUST be answered");
    expect(prompt).toContain("address HOW to access, query, monitor, and troubleshoot");
    expect(prompt).toContain("webfetch results from official docs");
  });

  // ── Google Markdown Style Guide (T026 / FR-010) ────────────────────

  it("should include Google Markdown style guide as quality standard #4", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("4. **Google Markdown style guide**: Follow these rules:");
  });

  it("should require ATX-style headings only", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("ATX-style headings");
    expect(prompt).toContain("`#` syntax");
    expect(prompt).toContain("never Setext");
  });

  it("should require single H1 per page", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Single H1 per page");
    expect(prompt).toContain("the document title");
  });

  it("should require informative link titles with example", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Informative link titles");
    expect(prompt).toContain("[Database configuration](features/database.md)");
    expect(prompt).toContain("[click here](features/database.md)");
  });

  it("should require 4-space indent for nested lists", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("4-space indent for nested lists");
  });

  it("should require Markdown over HTML", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Markdown over HTML");
    expect(prompt).toContain("no HTML tags where Markdown suffices");
  });

  it("should require document layout with TOC for 4+ sections", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Document layout: title");
    expect(prompt).toContain("introduction");
    expect(prompt).toContain("body");
    expect(prompt).toContain("table of contents");
    expect(prompt).toContain("4+ sections");
  });

  it("should require short focused documents over monolithic pages", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("short, focused documents over monolithic pages");
  });

  it("should require blank lines before and after headings, lists, and code blocks", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("blank line before and after headings, lists, and code blocks");
  });

  it("should place Google style guide section before Mermaid diagrams section", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    const styleGuideIdx = prompt.indexOf("Google Markdown style guide");
    const mermaidIdx = prompt.indexOf("Mermaid diagrams");
    expect(styleGuideIdx).toBeGreaterThan(-1);
    expect(mermaidIdx).toBeGreaterThan(-1);
    expect(styleGuideIdx).toBeLessThan(mermaidIdx);
  });

  // ── Mermaid Diagrams (T030 / US6 / FR-011) ────────────────────────────

  it("should instruct checking ComplexitySignal.diagramType before generating diagrams", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("`ComplexitySignal`");
    expect(prompt).toContain("`diagramType`");
    expect(prompt).toContain("generate a diagram ONLY when one is present");
  });

  it("should list all five diagram types with correct Mermaid syntax", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("`flowchart` → use `flowchart` or `graph` syntax");
    expect(prompt).toContain("`sequence` → use `sequenceDiagram` syntax");
    expect(prompt).toContain("`er` → use `erDiagram` syntax");
    expect(prompt).toContain("`c4` → use C4 Mermaid extension syntax");
    expect(prompt).toContain("`state` → use `stateDiagram-v2` syntax");
  });

  it("should require prose description accompanying every diagram", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Every diagram** MUST be accompanied by a prose description");
    expect(prompt).toContain("never include a bare diagram without explanation");
  });

  it("should require diagrams be placed in the Architecture and Design section", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain('Place diagrams in the "Architecture and Design" section');
  });

  it("should prohibit diagrams for simple CRUD, single-file modules, and config-only files", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Do NOT generate diagrams");
    expect(prompt).toContain("simple CRUD endpoints");
    expect(prompt).toContain("single-file modules");
    expect(prompt).toContain("configuration-only files");
  });

  it("should require fenced mermaid code blocks with correct syntax", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("fenced code blocks with the ```mermaid```");
    expect(prompt).toContain("```mermaid`` on its own line");
    expect(prompt).toContain("`````` on its own line");
  });

  it("should include diagram type mapping in the quality standards section", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    // Verify the diagram type instructions appear within quality standard #5
    const standardIdx = prompt.indexOf("5. **Mermaid diagrams**");
    const nextStandardIdx = prompt.indexOf("6. **Document style guides (FR-012)**");
    expect(standardIdx).toBeGreaterThan(-1);
    expect(nextStandardIdx).toBeGreaterThan(-1);

    const section = prompt.slice(standardIdx, nextStandardIdx);
    expect(section).toContain("Diagram types");
    expect(section).toContain("`flowchart`");
    expect(section).toContain("`sequenceDiagram`");
    expect(section).toContain("`erDiagram`");
    expect(section).toContain("`stateDiagram-v2`");
  });

  it("should include diagram instructions in 'How to work' step 4", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    const howToWorkIdx = prompt.indexOf("## How to work");
    expect(howToWorkIdx).toBeGreaterThan(-1);

    const howToWork = prompt.slice(howToWorkIdx);
    expect(howToWork).toContain("Generate diagrams");
    expect(howToWork).toContain("`diagramType`");
    expect(howToWork).toContain("`sequenceDiagram`");
    expect(howToWork).toContain("`erDiagram`");
    expect(howToWork).toContain("`stateDiagram-v2`");
    expect(howToWork).toContain('"Architecture');
    expect(howToWork).toContain('Design"');
    expect(howToWork).toContain("simple CRUD endpoints");
  });

  it("should only generate diagrams when ComplexitySignal data supports it", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Only generate diagrams when `ComplexitySignal`");
    expect(prompt).toContain("data in the exploration findings supports it");
  });

  // ── Style Guide Documentation (T037 / US7 / FR-012) ────────────────────

  it("should include FR-012 label in quality standard #6", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("6. **Document style guides (FR-012)**");
  });

  it("should instruct documenting purpose, file location, and compliance for each style guide", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("**Purpose**");
    expect(prompt).toContain("**File location**");
    expect(prompt).toContain("**Compliance instructions**");
  });

  it("should instruct creating a 'Development Standards' section for multiple style guides", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain('**"Development Standards"** section');
    expect(prompt).toContain("Multiple style guides");
  });

  it("should include linter/formatter config documentation instructions", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Linter/formatter configs");
    expect(prompt).toContain("`linter` or `formatter`");
    expect(prompt).toContain("what rules are enforced");
    expect(prompt).toContain("how to run the linting/formatting tool");
    expect(prompt).toContain("`npx eslint .`");
    expect(prompt).toContain("`npx prettier --check .`");
    expect(prompt).toContain("auto-fix issues");
    expect(prompt).toContain("IDE integration");
  });

  it("should include brand assets documentation instructions", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Brand assets");
    expect(prompt).toContain("`brand`");
    expect(prompt).toContain("logos, color palettes, typography, icons");
    expect(prompt).toContain("usage guidelines");
  });

  it("should include design system / design tokens documentation instructions", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Design system / design tokens");
    expect(prompt).toContain("`design-system`");
    expect(prompt).toContain("token structure");
    expect(prompt).toContain("how to consume the tokens");
    expect(prompt).toContain("canonical source of truth");
  });

  it("should include coding style guide documentation instructions", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("Coding style guides");
    expect(prompt).toContain("`coding-style`");
    expect(prompt).toContain("key conventions enforced");
    expect(prompt).toContain("how the style is enforced");
  });

  it("should instruct omitting style guide section when no styleGuides are in findings", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("NO `styleGuides` are in the findings");
    expect(prompt).toContain("Omit the section entirely");
    expect(prompt).toContain("Do NOT generate placeholder content");
  });

  it("should place style guide instructions between Mermaid diagrams and readable structure standards", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    const styleGuideIdx = prompt.indexOf("Document style guides (FR-012)");
    const mermaidIdx = prompt.indexOf("5. **Mermaid diagrams**");
    const readableIdx = prompt.indexOf("7. **Readable structure**");
    expect(styleGuideIdx).toBeGreaterThan(-1);
    expect(mermaidIdx).toBeGreaterThan(-1);
    expect(readableIdx).toBeGreaterThan(-1);
    expect(mermaidIdx).toBeLessThan(styleGuideIdx);
    expect(styleGuideIdx).toBeLessThan(readableIdx);
  });

  it("should reference the styleGuides array from exploration findings", () => {
    const topic = makeTopic();
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    const standard6 = prompt.slice(
      prompt.indexOf("6. **Document style guides (FR-012)**"),
      prompt.indexOf("7. **Readable structure**"),
    );
    expect(standard6).toContain("`styleGuides`");
    expect(standard6).toContain("exploration findings");
  });

  // ── Bidirectional TSG linking (T023 / FR-005) ──────────────────────

  it("should include TSG linking section for feature pages when tsgTopics exist", () => {
    const topic = makeTopic({ level: "module", outputPath: "features/auth.md" });
    const tsgTopic = makeTopic({
      id: "database-connectivity",
      title: "Database Connectivity Issues",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    tsgTopic.tsgSymptoms = ["Connection timeout", "Pool exhaustion"];
    const context = makeContext({ tsgTopics: [tsgTopic] });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("## Bidirectional linking: Feature/Layer → TSG pages");
    expect(prompt).toContain("Troubleshooting");
    expect(prompt).toContain("../tsgs/database-connectivity.md");
  });

  it("should list all available TSG pages with symptoms for feature pages", () => {
    const topic = makeTopic({ level: "module", outputPath: "features/auth.md" });
    const tsg1 = makeTopic({
      id: "db-conn",
      title: "Database Connectivity",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    tsg1.tsgSymptoms = ["Connection refused", "Timeout errors"];
    const tsg2 = makeTopic({
      id: "auth-fail",
      title: "Authentication Failures",
      outputPath: "tsgs/authentication-failures.md",
      level: "tsg",
    });
    tsg2.tsgSymptoms = ["JWT expired"];
    const context = makeContext({ tsgTopics: [tsg1, tsg2] });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("**Database Connectivity**");
    expect(prompt).toContain("tsgs/database-connectivity.md");
    expect(prompt).toContain("Connection refused; Timeout errors");
    expect(prompt).toContain("**Authentication Failures**");
    expect(prompt).toContain("tsgs/authentication-failures.md");
    expect(prompt).toContain("JWT expired");
  });

  it("should not include TSG linking section when tsgTopics is empty", () => {
    const topic = makeTopic({ level: "module" });
    const context = makeContext({ tsgTopics: [] });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).not.toContain("Bidirectional linking");
  });

  it("should not include TSG linking section when tsgTopics is undefined", () => {
    const topic = makeTopic({ level: "module" });
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).not.toContain("Bidirectional linking");
  });

  it("should include TSG → Feature/Layer linking section for TSG pages", () => {
    const topic = makeTopic({
      id: "db-conn",
      title: "Database Connectivity",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    const context = makeContext({
      allGroups: [
        { id: "db-conn", label: "Database Connectivity", files: [] },
        { id: "user-feature", label: "User Feature", files: ["user.ts"] },
        { id: "services-layer", label: "Services Layer", files: ["services.ts"] },
      ],
    });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("## Bidirectional linking: TSG → Feature/Layer pages");
    expect(prompt).toContain("Related Documentation");
    expect(prompt).toContain("../features/user.md");
    expect(prompt).toContain("../layers/services.md");
  });

  it("should list available feature/layer pages for TSG pages (excluding TSG groups)", () => {
    const topic = makeTopic({
      id: "auth-fail",
      title: "Authentication Failures",
      outputPath: "tsgs/authentication-failures.md",
      level: "tsg",
    });
    const tsgTopic = makeTopic({
      id: "auth-fail",
      title: "Authentication Failures",
      outputPath: "tsgs/authentication-failures.md",
      level: "tsg",
    });
    const context = makeContext({
      allGroups: [
        { id: "auth-fail", label: "Authentication Failures", files: [] },
        { id: "user-feature", label: "User Feature", files: ["user.ts"] },
      ],
      tsgTopics: [tsgTopic],
    });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("**Available feature/layer pages to link back to**");
    expect(prompt).toContain("**User Feature**");
    // The TSG's own group should be filtered out
    expect(prompt).not.toContain("**Authentication Failures** (auth-fail)");
  });

  it("should use relative path from features/ to tsgs/ in example", () => {
    const topic = makeTopic({ level: "module", outputPath: "features/auth.md" });
    const tsg = makeTopic({
      id: "db-conn",
      title: "DB Connectivity",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    const context = makeContext({ tsgTopics: [tsg] });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("../tsgs/database-connectivity.md");
  });

  it("should use relative path from tsgs/ to features/ in example for TSG pages", () => {
    const topic = makeTopic({
      id: "db-conn",
      title: "DB Connectivity",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("../features/user.md");
    expect(prompt).toContain("../layers/services.md");
  });

  it("should include TSG symptoms in the available TSG list", () => {
    const topic = makeTopic({ level: "module", outputPath: "features/auth.md" });
    const tsg = makeTopic({
      id: "db-conn",
      title: "DB Connectivity",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    tsg.tsgSymptoms = ["Timeout", "Connection refused"];
    const context = makeContext({ tsgTopics: [tsg] });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("symptoms: Timeout; Connection refused");
  });

  it("should not include symptoms when tsgSymptoms is empty", () => {
    const topic = makeTopic({ level: "module", outputPath: "features/auth.md" });
    const tsg = makeTopic({
      id: "db-conn",
      title: "DB Connectivity",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    tsg.tsgSymptoms = [];
    const context = makeContext({ tsgTopics: [tsg] });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).not.toContain("symptoms:");
  });

  it("should include the relative path prefix for feature pages in TSG link instruction", () => {
    const topic = makeTopic({ level: "module", outputPath: "features/auth.md" });
    const tsg = makeTopic({
      id: "db-conn",
      title: "DB Connectivity",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    const context = makeContext({ tsgTopics: [tsg] });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("`features/`");
    expect(prompt).toContain("`tsgs/`");
  });

  it("should instruct TSG pages to link back with relative paths", () => {
    const topic = makeTopic({
      id: "db-conn",
      title: "DB Connectivity",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    const context = makeContext();

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    expect(prompt).toContain("relative paths from `tsgs/`");
    expect(prompt).toContain("`features/`");
    expect(prompt).toContain("`layers/`");
  });

  it("should not show feature/layer listing for TSG when all groups are TSGs", () => {
    const topic = makeTopic({
      id: "db-conn",
      title: "DB Connectivity",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    const tsgTopic1 = makeTopic({
      id: "db-conn",
      title: "DB Connectivity",
      outputPath: "tsgs/database-connectivity.md",
      level: "tsg",
    });
    const tsgTopic2 = makeTopic({
      id: "auth-fail",
      title: "Auth Failures",
      outputPath: "tsgs/auth-failures.md",
      level: "tsg",
    });
    const context = makeContext({
      allGroups: [
        { id: "db-conn", label: "DB Connectivity", files: [] },
        { id: "auth-fail", label: "Auth Failures", files: [] },
      ],
      tsgTopics: [tsgTopic1, tsgTopic2],
    });

    const prompt = DocumentationAgent.buildPrompt(topic, context);

    // The section header should still appear (it always shows for TSG pages),
    // but no available feature/layer pages should be listed
    expect(prompt).toContain("## Bidirectional linking: TSG → Feature/Layer pages");
    expect(prompt).not.toContain("**Available feature/layer pages to link back to**");
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("DocumentationAgent.run", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("should create a session with the topic title", async () => {
    const topic = makeTopic();
    const client = makeClient();

    await new DocumentationAgent(client).run(topic, makeContext());

    expect(client.session.create).toHaveBeenCalledWith({
      body: { title: "hemline: doc — Authentication" },
    });
  });

  it("should send a prompt to the session", async () => {
    const topic = makeTopic();
    const client = makeClient();

    await new DocumentationAgent(client).run(topic, makeContext());

    expect(client.session.prompt).toHaveBeenCalledTimes(1);
    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.path.id).toBe("session-123");
    expect(call.body.parts[0].text).toContain("Authentication");
  });

  it("should pass agent: 'hemline-doc' to promptAndWait", async () => {
    const topic = makeTopic();
    const client = makeClient();

    await new DocumentationAgent(client).run(topic, makeContext());

    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.body.agent).toBe("hemline-doc");
  });

  it("should NOT read file contents from disk", async () => {
    const topic = makeTopic();
    const client = makeClient();

    // The prompt should NOT contain file content — only paths
    const prompt = DocumentationAgent.buildPrompt(topic, makeContext());
    expect(prompt).not.toContain("## Source Files");
    expect(prompt).not.toContain("```\nexport ");

    // run() should succeed without needing real files on disk
    const page = await new DocumentationAgent(client).run(topic, makeContext());
    expect(page.status).toBe("generated");
  });

  it("should return a DocumentationPage with correct fields", async () => {
    const topic = makeTopic();
    const client = makeClient();

    const page = await new DocumentationAgent(client).run(topic, makeContext());

    expect(page.topicId).toBe("test-topic");
    expect(page.title).toBe("Authentication");
    expect(page.outputPath).toBe("features/auth.md");
    expect(page.status).toBe("generated");
    expect(page.error).toBeUndefined();
    expect(page.content.length).toBeGreaterThan(0);
  });

  it("should parse sections from the response", async () => {
    const topic = makeTopic();
    const client = makeClient({
      responseParts: [
        { type: "text", text: "# Title\n\n## Overview\n\nSome overview.\n\n## Details\n\nSome details." },
      ],
    });

    const page = await new DocumentationAgent(client).run(topic, makeContext());

    expect(page.sections.length).toBeGreaterThanOrEqual(2);
    expect(page.sections[0]!.heading).toBe("Overview");
    expect(page.sections[1]!.heading).toBe("Details");
  });

  it("should parse related files from the response", async () => {
    const topic = makeTopic();
    const client = makeClient({
      responseParts: [
        { type: "text", text: "# Auth\n\n## Related Files\n\n- `auth.ts` — Auth module\n- `user.ts` — User module\n\n## Other\n\nContent." },
      ],
    });

    const page = await new DocumentationAgent(client).run(topic, makeContext());

    expect(page.relatedFiles).toContain("auth.ts");
    expect(page.relatedFiles).toContain("user.ts");
  });

  it("should parse cross-references from the response", async () => {
    const topic = makeTopic();
    const client = makeClient({
      responseParts: [
        { type: "text", text: "# Auth\n\n## Overview\n\nContent.\n\n## Cross-References\n\n[User Module](./user.md) — User management" },
      ],
    });

    const page = await new DocumentationAgent(client).run(topic, makeContext());

    expect(page.crossReferences.length).toBeGreaterThanOrEqual(1);
    expect(page.crossReferences[0]!.fromPageId).toBe("test-topic");
    expect(page.crossReferences[0]!.concept).toBe("User management");
  });

  it("should throw when session creation fails with error", async () => {
    const topic = makeTopic();
    const client = makeClient({
      createResult: { data: undefined, error: "API error" },
    });

    await expect(
      new DocumentationAgent(client).run(topic, makeContext()),
    ).rejects.toThrow("Failed to create session");
  });

  it("should throw when session creation throws", async () => {
    const topic = makeTopic();
    const client = makeClient({
      createError: new Error("Network failure"),
    });

    await expect(
      new DocumentationAgent(client).run(topic, makeContext()),
    ).rejects.toThrow("Network failure");
  });

  it("should throw when prompt fails", async () => {
    const topic = makeTopic();
    const client = makeClient({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new DocumentationAgent(client).run(topic, makeContext()),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should throw on empty response", async () => {
    const topic = makeTopic();
    const client = makeClient({
      responseParts: [{ type: "text", text: "" }],
    });

    await expect(
      new DocumentationAgent(client).run(topic, makeContext()),
    ).rejects.toThrow("Empty response");
  });

  it("should call verbose callback when provided", async () => {
    const topic = makeTopic();
    const client = makeClient();
    const verbose = vi.fn();

    await new DocumentationAgent(client).run(topic, makeContext(), verbose);

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
  });

  it("should handle response with non-text parts gracefully", async () => {
    const topic = makeTopic();
    const client = makeClient({
      responseParts: [
        { type: "image", text: undefined },
        { type: "text", text: "# Auth\n\n## Overview\n\nReal content here." },
      ],
    });

    const page = await new DocumentationAgent(client).run(topic, makeContext());

    expect(page.content).toContain("Real content here.");
  });

  it("should include exploration findings in the prompt when present in context", async () => {
    const topic = makeTopic();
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

    await new DocumentationAgent(client).run(topic, context);

    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    const promptText = call.body.parts[0].text;
    expect(promptText).toContain("Handles JWT-based auth.");
    expect(promptText).toContain("How are tokens refreshed?");
  });
});
