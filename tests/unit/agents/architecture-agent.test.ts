import { describe, it, expect, vi } from "vitest";
import {
  ArchitectureAgent,
  type ArchPromptParams,
  type ArchGroupSummary,
} from "../../../src/agents/architecture-agent.js";
import type { SessionClient } from "../../../src/session.js";
import type {
  DocumentationPage,
  HierarchyNode,
  ExplorationFindings,
} from "../../../src/types.js";
import { AuthExpiredError } from "../../../src/auth.js";

/*
 * Tests for src/agents/architecture-agent.ts
 *
 * Covers:
 *   - renderHierarchy: plain-text tree rendering from HierarchyNode
 *   - extractMarkdown: markdown extraction from response parts
 *   - formatAllFindings: formatting exploration findings for the prompt
 *   - formatGroupSummaries: formatting group summaries for the prompt
 *   - buildPrompt: prompt construction from ArchPromptParams
 *   - run(): full pipeline with mock client, error handling, AuthExpiredError propagation
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeFindings(overrides?: Partial<ExplorationFindings>): ExplorationFindings {
  return {
    groupId: overrides?.groupId ?? "auth-group",
    summary: overrides?.summary ?? "Authentication module with OAuth2 and JWT support.",
    questions: overrides?.questions ?? [
      {
        question: "How are JWT tokens refreshed?",
        context: "Token refresh logic in auth.ts",
        category: "operational",
      },
    ],
    integrations: overrides?.integrations ?? [
      {
        name: "Auth0",
        type: "auth",
        sourceLocations: ["src/auth/provider.ts"],
        officialDocsUrl: "https://auth0.com/docs",
        operationalQuestions: ["How to rotate client secrets?"],
      },
    ],
    complexitySignals: overrides?.complexitySignals ?? [
      {
        type: "data-flow",
        description: "OAuth2 authorization code flow with PKCE",
        involvedFiles: ["src/auth/oauth.ts", "src/auth/callback.ts"],
        diagramType: "sequence",
      },
    ],
    crossGroupDependencies: overrides?.crossGroupDependencies ?? ["user-group"],
    styleGuides: overrides?.styleGuides ?? [],
  };
}

function makeEmptyFindings(groupId: string): ExplorationFindings {
  return {
    groupId,
    summary: `Group ${groupId} summary.`,
    questions: [],
    integrations: [],
    complexitySignals: [],
    crossGroupDependencies: [],
    styleGuides: [],
  };
}

function makeGroupSummary(overrides?: Partial<ArchGroupSummary>): ArchGroupSummary {
  return {
    id: overrides?.id ?? "auth-group",
    label: overrides?.label ?? "Authentication",
    outputPath: overrides?.outputPath ?? "features/auth.md",
    files: overrides?.files ?? ["src/auth.ts", "src/auth/provider.ts"],
  };
}

function makePage(
  topicId: string,
  content: string,
  outputPath: string,
  status: "generated" | "deduped" | "failed" = "generated",
): DocumentationPage {
  return {
    topicId,
    title: `Page ${topicId}`,
    content,
    outputPath,
    sections: [],
    relatedFiles: [],
    crossReferences: [],
    status,
    error: undefined,
  };
}

function makeHierarchy(overrides?: Partial<HierarchyNode>): HierarchyNode {
  return {
    id: overrides?.id ?? "root",
    label: overrides?.label ?? "Project",
    children: overrides?.children ?? [],
    outputPath: overrides?.outputPath ?? null,
  };
}

function makeParams(overrides?: Partial<ArchPromptParams>): ArchPromptParams {
  return {
    projectName: overrides?.projectName ?? "My Project",
    sourceRoot: overrides?.sourceRoot ?? "/home/user/project/src",
    destinationRoot: overrides?.destinationRoot ?? "/home/user/project/docs",
    allFindings: overrides?.allFindings ?? [makeFindings()],
    allGroupSummaries: overrides?.allGroupSummaries ?? [
      makeGroupSummary(),
      makeGroupSummary({
        id: "user-group",
        label: "User Management",
        outputPath: "features/user.md",
        files: ["src/user.ts"],
      }),
    ],
    pages: overrides?.pages ?? [],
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
                  text: "# My Project — Architecture Overview\n\n## What is My Project?\n\nOverview content.\n\n## System Architecture\n\nComponents here.",
                },
              ],
            },
            error: undefined,
          }),
      messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
    },
  };
}

// ── renderHierarchy ─────────────────────────────────────────────────────

describe("ArchitectureAgent.renderHierarchy", () => {
  it("should render a leaf node with outputPath", () => {
    const node = makeHierarchy({
      label: "Auth",
      outputPath: "features/auth.md",
    });

    const result = ArchitectureAgent.renderHierarchy(node, 0);

    expect(result).toBe("- Auth → `features/auth.md`");
  });

  it("should render a leaf node without outputPath", () => {
    const node = makeHierarchy({ label: "Root", outputPath: null });

    const result = ArchitectureAgent.renderHierarchy(node, 0);

    expect(result).toBe("- Root");
  });

  it("should indent based on level", () => {
    const node = makeHierarchy({ label: "Child", outputPath: null });

    const result = ArchitectureAgent.renderHierarchy(node, 2);

    expect(result).toBe("    - Child");
  });

  it("should render nested children recursively", () => {
    const node = makeHierarchy({
      label: "Project",
      outputPath: null,
      children: [
        makeHierarchy({
          label: "Features",
          outputPath: null,
          children: [
            makeHierarchy({ label: "Auth", outputPath: "features/auth.md" }),
            makeHierarchy({ label: "User", outputPath: "features/user.md" }),
          ],
        }),
      ],
    });

    const result = ArchitectureAgent.renderHierarchy(node, 0);
    const lines = result.split("\n");

    expect(lines[0]).toBe("- Project");
    expect(lines[1]).toBe("  - Features");
    expect(lines[2]).toBe("    - Auth → `features/auth.md`");
    expect(lines[3]).toBe("    - User → `features/user.md`");
  });

  it("should handle empty children", () => {
    const node = makeHierarchy({ label: "Leaf", children: [] });

    const result = ArchitectureAgent.renderHierarchy(node, 0);

    expect(result).toBe("- Leaf");
  });
});

// ── extractMarkdown ─────────────────────────────────────────────────────

describe("ArchitectureAgent.extractMarkdown", () => {
  it("should extract text from text parts", () => {
    const parts = [
      { type: "text", text: "# Title\n\nContent here." },
    ];

    const result = ArchitectureAgent.extractMarkdown(parts);

    expect(result).toBe("# Title\n\nContent here.");
  });

  it("should concatenate multiple text parts", () => {
    const parts = [
      { type: "text", text: "Part one." },
      { type: "text", text: "Part two." },
    ];

    const result = ArchitectureAgent.extractMarkdown(parts);

    expect(result).toBe("Part one.\nPart two.");
  });

  it("should ignore non-text parts", () => {
    const parts = [
      { type: "image", text: undefined },
      { type: "text", text: "Real content." },
      { type: "tool_use", text: undefined },
    ];

    const result = ArchitectureAgent.extractMarkdown(parts);

    expect(result).toBe("Real content.");
  });

  it("should strip wrapping markdown fences", () => {
    const parts = [
      { type: "text", text: "```markdown\n# Title\n\nContent.\n```" },
    ];

    const result = ArchitectureAgent.extractMarkdown(parts);

    expect(result).toBe("# Title\n\nContent.");
  });

  it("should strip wrapping md fences", () => {
    const parts = [
      { type: "text", text: "```md\n# Title\n\nContent.\n```" },
    ];

    const result = ArchitectureAgent.extractMarkdown(parts);

    expect(result).toBe("# Title\n\nContent.");
  });

  it("should return empty string for empty parts", () => {
    const result = ArchitectureAgent.extractMarkdown([]);

    expect(result).toBe("");
  });

  it("should return empty string when all parts are non-text", () => {
    const parts = [
      { type: "image" },
      { type: "tool_use" },
    ];

    const result = ArchitectureAgent.extractMarkdown(parts);

    expect(result).toBe("");
  });

  it("should trim whitespace from result", () => {
    const parts = [
      { type: "text", text: "  \n  Content.  \n  " },
    ];

    const result = ArchitectureAgent.extractMarkdown(parts);

    expect(result).toBe("Content.");
  });
});

// ── sanitiseResponse ──────────────────────────────────────────────────

describe("ArchitectureAgent.sanitiseResponse", () => {
  it("should return content as-is when it starts with an H1 heading", () => {
    const input = "# hemline — Architecture Overview\n\n## Overview\n\nContent.";

    const result = ArchitectureAgent.sanitiseResponse(input);

    expect(result).toBe(input);
  });

  it("should strip preamble text before the first H1 heading", () => {
    const input =
      "Let me analyze the codebase.\n\n# hemline — Architecture Overview\n\n## Overview\n\nContent.";

    const result = ArchitectureAgent.sanitiseResponse(input);

    expect(result).toBe(
      "# hemline — Architecture Overview\n\n## Overview\n\nContent.",
    );
  });

  it("should return empty string for working notes with multiple markers", () => {
    const input = [
      "## Goal",
      "Generate architecture docs.",
      "## Instructions",
      "Follow the template.",
      "## Accomplished",
      "- Read all files",
      "- NOT YET DONE: write the document",
    ].join("\n");

    const result = ArchitectureAgent.sanitiseResponse(input);

    expect(result).toBe("");
  });

  it("should return empty string for partial working notes (2+ markers)", () => {
    const input = [
      "## Goal",
      "Generate docs.",
      "## Instructions",
      "Use the template.",
    ].join("\n");

    const result = ArchitectureAgent.sanitiseResponse(input);

    expect(result).toBe("");
  });

  it("should return content with only H2 headings if not working notes", () => {
    const input = "## Architecture\n\nSome architecture description.";

    const result = ArchitectureAgent.sanitiseResponse(input);

    expect(result).toBe(input);
  });

  it("should return content with single working note marker (not enough to classify)", () => {
    const input =
      "## Goal\n\nThis is a legitimate section about project goals.";

    const result = ArchitectureAgent.sanitiseResponse(input);

    expect(result).toBe(input);
  });

  it("should handle empty string", () => {
    const result = ArchitectureAgent.sanitiseResponse("");

    expect(result).toBe("");
  });

  it("should handle whitespace-only string", () => {
    const result = ArchitectureAgent.sanitiseResponse("   \n\n  ");

    expect(result).toBe("");
  });

  it("should return empty string for meta-summary with no headings", () => {
    const input =
      "The architecture overview is complete. Here's a summary of the project structure and key design decisions that were identified during the analysis.";

    const result = ArchitectureAgent.sanitiseResponse(input);

    expect(result).toBe("");
  });

  it("should return empty string for multi-line response with no headings", () => {
    const input = [
      "I've analyzed the codebase and found the following patterns:",
      "",
      "- The project uses TypeScript with ESM modules",
      "- Authentication is handled by OAuth2",
      "- The CLI entry point is in src/index.ts",
      "",
      "Let me know if you'd like more detail on any of these areas.",
    ].join("\n");

    const result = ArchitectureAgent.sanitiseResponse(input);

    expect(result).toBe("");
  });
});

// ── formatAllFindings ───────────────────────────────────────────────────

describe("ArchitectureAgent.formatAllFindings", () => {
  it("should format a single group's findings with summary", () => {
    const findings = [makeFindings({ groupId: "auth-group" })];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("### Group: auth-group");
    expect(result).toContain("**Summary**: Authentication module");
  });

  it("should format integrations with name, type, and files", () => {
    const findings = [makeFindings()];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("**Auth0** (auth)");
    expect(result).toContain("Files: src/auth/provider.ts");
  });

  it("should include official docs URL for integrations", () => {
    const findings = [makeFindings()];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("Official docs: https://auth0.com/docs");
  });

  it("should include operational questions for integrations", () => {
    const findings = [makeFindings()];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("How to rotate client secrets?");
  });

  it("should format complexity signals with type and diagram suggestion", () => {
    const findings = [makeFindings()];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("[data-flow]");
    expect(result).toContain("OAuth2 authorization code flow");
    expect(result).toContain("Suggested diagram: sequence");
  });

  it("should include cross-group dependencies", () => {
    const findings = [makeFindings({ crossGroupDependencies: ["user-group", "db-group"] })];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("**Cross-group dependencies**: user-group, db-group");
  });

  it("should format multiple groups' findings", () => {
    const findings = [
      makeFindings({ groupId: "auth-group" }),
      makeEmptyFindings("user-group"),
    ];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("### Group: auth-group");
    expect(result).toContain("### Group: user-group");
  });

  it("should include architectural and operational questions", () => {
    const findings = [makeFindings({
      questions: [
        { question: "Arch question?", context: "ctx1", category: "architectural" },
        { question: "Ops question?", context: "ctx2", category: "operational" },
        { question: "Conceptual q?", context: "ctx3", category: "conceptual" },
      ],
    })];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("Arch question?");
    expect(result).toContain("Ops question?");
    // Conceptual questions are filtered out for the architecture view
    expect(result).not.toContain("Conceptual q?");
  });

  it("should include style guides when present", () => {
    const findings = [makeFindings({
      styleGuides: [
        {
          name: "ESLint Config",
          type: "linter",
          filePath: ".eslintrc.json",
          description: "Project linting rules",
        },
      ],
    })];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("**ESLint Config** (linter) — .eslintrc.json");
  });

  it("should skip empty sections for groups with no findings", () => {
    const findings = [makeEmptyFindings("empty-group")];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("### Group: empty-group");
    expect(result).toContain("**Summary**:");
    expect(result).not.toContain("**Integrations**");
    expect(result).not.toContain("**Complexity signals**");
    expect(result).not.toContain("**Cross-group dependencies**");
    expect(result).not.toContain("**Architectural questions**");
  });
});

// ── formatGroupSummaries ────────────────────────────────────────────────

describe("ArchitectureAgent.formatGroupSummaries", () => {
  it("should format a single group with label, id, outputPath, and files", () => {
    const groups = [makeGroupSummary()];

    const result = ArchitectureAgent.formatGroupSummaries(groups);

    expect(result).toContain("**Authentication** (auth-group)");
    expect(result).toContain("`features/auth.md`");
    expect(result).toContain("Files: src/auth.ts, src/auth/provider.ts");
  });

  it("should format multiple groups", () => {
    const groups = [
      makeGroupSummary({ id: "auth-group", label: "Auth" }),
      makeGroupSummary({ id: "user-group", label: "User", outputPath: "features/user.md", files: ["src/user.ts"] }),
    ];

    const result = ArchitectureAgent.formatGroupSummaries(groups);

    expect(result).toContain("**Auth** (auth-group)");
    expect(result).toContain("**User** (user-group)");
    expect(result).toContain("`features/user.md`");
  });

  it("should return 'No file groups defined.' for empty groups", () => {
    const result = ArchitectureAgent.formatGroupSummaries([]);

    expect(result).toBe("No file groups defined.");
  });
});

// ── buildPrompt ─────────────────────────────────────────────────────────

describe("ArchitectureAgent.buildPrompt", () => {
  it("should include the project name", () => {
    const params = makeParams({ projectName: "hemline" });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("hemline");
  });

  it("should include sourceRoot", () => {
    const params = makeParams({ sourceRoot: "/home/user/project/src" });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("**Source root**: /home/user/project/src");
  });

  it("should include documentation quality standards", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## Documentation quality standards");
    expect(prompt).toContain("WHAT and WHY first");
    expect(prompt).toContain("System-level diagrams");
    expect(prompt).toContain("No verbatim source code (FR-006)");
    expect(prompt).toContain("Google Markdown style guide");
  });

  // ── FR-006: No Verbatim Source Code Prohibition ──

  it("should include FR-006 label in source code prohibition rule", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("FR-006");
    expect(prompt).toContain("No verbatim source code (FR-006)");
  });

  it("should prohibit embedding verbatim project source code", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("MUST NOT embed verbatim project source code");
    expect(prompt).toContain("Do NOT copy code from `src/`");
  });

  it("should require source references as file path links only", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("MUST be file path links only");
    expect(prompt).toContain("See [src/orchestrator.ts](src/orchestrator.ts)");
    expect(prompt).toContain("Defined in src/orchestrator.ts:42");
  });

  it("should explicitly permit Mermaid diagrams as generated artifacts", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Mermaid diagrams ARE permitted");
    expect(prompt).toContain("not copied source code");
  });

  it("should instruct describing patterns in prose instead of copying code", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("describe the pattern in prose");
    expect(prompt).toContain("instead of pasting a function body");
  });

  // ── Google Markdown Style Guide (T027 / FR-010) ────────────────────

  it("should include Google Markdown style guide as quality standard #5", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("5. **Google Markdown style guide**: Follow these rules:");
  });

  it("should require ATX-style headings only", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("ATX-style headings");
    expect(prompt).toContain("`#` syntax");
    expect(prompt).toContain("never Setext");
  });

  it("should require single H1 per page", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Single H1 per page");
    expect(prompt).toContain("the document title");
  });

  it("should require informative link titles with example", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Informative link titles");
    expect(prompt).toContain("[Database configuration](features/database.md)");
    expect(prompt).toContain("[click here](features/database.md)");
  });

  it("should require 4-space indent for nested lists", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("4-space indent for nested lists");
  });

  it("should require Markdown over HTML", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Markdown over HTML");
    expect(prompt).toContain("no HTML tags where Markdown suffices");
  });

  it("should require document layout with TOC for 4+ sections", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Document layout: title");
    expect(prompt).toContain("introduction");
    expect(prompt).toContain("body");
    expect(prompt).toContain("table of contents");
    expect(prompt).toContain("4+ sections");
  });

  it("should require short focused documents over monolithic pages", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("short, focused documents over monolithic pages");
  });

  it("should require blank lines before and after headings, lists, and code blocks", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("blank line before and after headings, lists, and code blocks");
  });

  it("should place Google style guide before readable structure standard", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    const styleGuideIdx = prompt.indexOf("Google Markdown style guide");
    const readableIdx = prompt.indexOf("Readable structure");
    expect(styleGuideIdx).toBeGreaterThan(-1);
    expect(readableIdx).toBeGreaterThan(-1);
    expect(styleGuideIdx).toBeLessThan(readableIdx);
  });

  it("should include exploration findings section", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## Exploration findings");
    expect(prompt).toContain("Auth0");
    expect(prompt).toContain("data-flow");
  });

  it("should show no-findings message when allFindings is empty", () => {
    const params = makeParams({ allFindings: [] });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("No exploration findings available");
  });

  it("should include file group summaries", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## File groups in this project");
    expect(prompt).toContain("Authentication");
    expect(prompt).toContain("User Management");
  });

  it("should include how-to-work section with tool instructions", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## How to work");
    expect(prompt).toContain("Read key files");
    expect(prompt).toContain("Synthesize questions across groups");
    expect(prompt).toContain("Generate diagrams");
    expect(prompt).toContain("Link to detail pages");
  });

  it("should include document structure template", () => {
    const params = makeParams({ projectName: "hemline" });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## Document structure");
    expect(prompt).toContain("# hemline — Architecture Overview");
    expect(prompt).toContain("## What is hemline?");
    expect(prompt).toContain("## Why does it exist?");
    expect(prompt).toContain("## System Architecture");
    expect(prompt).toContain("## Data Flow");
    expect(prompt).toContain("## Infrastructure");
    expect(prompt).toContain("## Key Design Decisions");
    expect(prompt).toContain("## Component Index");
  });

  it("should include output format instructions", () => {
    const params = makeParams({ projectName: "hemline" });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## Output format");
    expect(prompt).toContain("Do NOT wrap in code fences");
    expect(prompt).toContain("# hemline — Architecture Overview");
  });

  it("should include generated page summaries for successful pages", () => {
    const params = makeParams({
      pages: [
        makePage("auth", "Authentication handles login flows.", "features/auth.md"),
      ],
    });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## Generated documentation pages");
    expect(prompt).toContain("Authentication handles login flows.");
  });

  it("should truncate page summaries to 200 chars", () => {
    const longContent = "A".repeat(300);
    const params = makeParams({
      pages: [makePage("auth", longContent, "features/auth.md")],
    });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("A".repeat(200) + "...");
    expect(prompt).not.toContain("A".repeat(201));
  });

  it("should exclude failed pages from summaries", () => {
    const params = makeParams({
      pages: [
        makePage("auth", "Good content.", "features/auth.md", "generated"),
        makePage("user", "Failed content.", "features/user.md", "failed"),
      ],
    });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Good content.");
    expect(prompt).not.toContain("Failed content.");
  });

  it("should exclude empty pages from summaries", () => {
    const params = makeParams({
      pages: [
        makePage("auth", "Good content.", "features/auth.md"),
        makePage("user", "", "features/user.md"),
      ],
    });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Good content.");
  });

  it("should omit page summaries section when no successful pages", () => {
    const params = makeParams({ pages: [] });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).not.toContain("## Generated documentation pages");
  });

  it("should include the architecture agent system role", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("architecture documentation agent");
    expect(prompt).toContain("mental model");
  });

  it("should include Mermaid diagram instructions in quality standards", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("System-level diagrams (Mermaid)");
    expect(prompt).toContain("system topology diagram");
    expect(prompt).toContain("prose description");
  });

  // ── T029: Rich Mermaid Diagram Generation Instructions ──

  it("should always require a system topology diagram with flowchart/graph syntax", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("**Always generate** a system topology diagram");
    expect(prompt).toContain("`flowchart` or `graph` syntax");
  });

  it("should specify ER diagrams for 5+ database tables using erDiagram syntax", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("**ER diagrams** for database schemas with 5+ tables");
    expect(prompt).toContain("`erDiagram` syntax");
  });

  it("should specify sequence diagrams for 3+ interacting services", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("**Sequence diagrams** for interactions involving 3+ services");
    expect(prompt).toContain("`sequenceDiagram` syntax");
  });

  it("should specify flowcharts for data flows using flowchart syntax", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("**Flowcharts** for data flows");
    expect(prompt).toContain("`flowchart` syntax");
  });

  it("should require every diagram to have a prose description", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("**Every diagram** MUST be accompanied by a prose description");
    expect(prompt).toContain("never include a bare diagram");
  });

  it("should require Mermaid syntax inside fenced code blocks with mermaid language tag", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("fenced code blocks with the ```mermaid```");
    expect(prompt).toContain("language tag");
  });

  it("should prohibit forced or empty diagrams without ComplexitySignal support", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("**Never generate** forced or empty diagrams");
    expect(prompt).toContain("`ComplexitySignal` data");
    expect(prompt).toContain("mandatory system topology diagram is the sole exception");
  });

  it("should reference ComplexitySignal for additional diagram generation", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("**Generate additional diagrams** based on `ComplexitySignal` data");
  });

  it("should include diagram instructions in how-to-work section with Mermaid syntax types", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    // How-to-work step 3 should mention specific Mermaid syntax types
    expect(prompt).toContain("use `erDiagram` for database");
    expect(prompt).toContain("`sequenceDiagram` for multi-service interactions");
    expect(prompt).toContain("Do NOT generate forced or empty");
  });

  // ── Quality Standard #1: Synthesize Questions Across the System ──

  it("should include quality standard heading for synthesizing questions", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## Quality Standard: Synthesize Questions Across the System");
  });

  it("should include primary quality standard principle about synthesizing operational questions", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("the architecture overview must synthesize");
    expect(prompt).toContain("operational questions from ALL exploration groups");
    expect(prompt).toContain("system-wide view");
    expect(prompt).toContain("cross-cutting patterns");
    expect(prompt).toContain("link to feature pages for detailed");
  });

  it("should instruct agent to synthesize operational questions across groups", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("### Synthesize operational questions across groups");
    expect(prompt).toContain("operationalQuestions");
    expect(prompt).toContain("system-wide patterns");
    expect(prompt).toContain("Do NOT duplicate detailed answers");
  });

  it("should include cross-cutting concerns section with specific examples", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("### Address cross-cutting concerns");
    expect(prompt).toContain("Secrets rotation");
    expect(prompt).toContain("Monitoring and observability");
    expect(prompt).toContain("Database access");
    expect(prompt).toContain("Error handling and resilience");
    expect(prompt).toContain("Authentication and authorization");
  });

  it("should include link-to-detail-pages instructions with relative path examples", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("### Link to detail pages, don't duplicate");
    expect(prompt).toContain("feature page that");
    expect(prompt).toContain("OVERVIEW");
    expect(prompt).toContain("DEPTH");
    expect(prompt).toContain("relative paths");
  });

  it("should include 'Answer the questions the code asks' as rule #1 in documentation quality standards", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("1. **Answer the questions the code asks**");
    expect(prompt).toContain("Synthesize operational, conceptual");
    expect(prompt).toContain("cross-cutting");
    expect(prompt).toContain("Link to feature pages for detailed answers");
  });

  it("should include how-to-work step for synthesizing questions across groups", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Synthesize questions across groups");
    expect(prompt).toContain("Review ALL operational and architectural");
    expect(prompt).toContain("system-wide patterns");
  });

  it("should include how-to-work step for addressing cross-cutting concerns", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Address cross-cutting concerns");
    expect(prompt).toContain("secrets rotation, monitoring strategy, shared databases, authentication");
  });

  it("should include Cross-Cutting Concerns section in document structure template", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## Cross-Cutting Concerns");
    expect(prompt).toContain("monitoring strategy, secrets management, shared databases");
  });

  it("should include output format key rules about synthesis and cross-cutting concerns", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Synthesize operational questions from ALL groups");
    expect(prompt).toContain("Address cross-cutting concerns");
    expect(prompt).toContain("do NOT duplicate content");
  });

  it("should instruct linking to feature pages rather than duplicating in how-to-work", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    // Step 4: Link to detail pages
    expect(prompt).toContain("Do NOT duplicate detailed");
    expect(prompt).toContain("system-level context");
    expect(prompt).toContain("feature page for the full answer");
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("ArchitectureAgent.run", () => {
  it("should create a session with the correct title", async () => {
    const params = makeParams();
    const client = makeClient();

    await new ArchitectureAgent(client).run(params);

    expect(client.session.create).toHaveBeenCalledWith({
      body: { title: "hemline: architecture overview" },
    });
  });

  it("should send a prompt to the session with agent: hemline-arch", async () => {
    const params = makeParams();
    const client = makeClient();

    await new ArchitectureAgent(client).run(params);

    expect(client.session.prompt).toHaveBeenCalledTimes(1);
    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.path.id).toBe("session-123");
    expect(call.body.parts[0].text).toContain("My Project");
    expect(call.body.agent).toBe("hemline-arch");
  });

  it("should return the generated markdown content", async () => {
    const params = makeParams();
    const client = makeClient({
      responseParts: [
        { type: "text", text: "# Architecture\n\n## System Overview\n\nOverview." },
      ],
    });

    const result = await new ArchitectureAgent(client).run(params);

    expect(result).toContain("# Architecture");
    expect(result).toContain("System Overview");
  });

  it("should strip markdown fences from response", async () => {
    const params = makeParams();
    const client = makeClient({
      responseParts: [
        { type: "text", text: "```markdown\n# Architecture\n\nContent.\n```" },
      ],
    });

    const result = await new ArchitectureAgent(client).run(params);

    expect(result).toBe("# Architecture\n\nContent.");
    expect(result).not.toContain("```");
  });

  it("should throw when session creation fails with error", async () => {
    const params = makeParams();
    const client = makeClient({
      createResult: { data: undefined, error: "API error" },
    });

    await expect(
      new ArchitectureAgent(client).run(params),
    ).rejects.toThrow("Failed to create session for architecture overview");
  });

  it("should throw when session creation throws", async () => {
    const params = makeParams();
    const client = makeClient({
      createError: new Error("Network failure"),
    });

    await expect(
      new ArchitectureAgent(client).run(params),
    ).rejects.toThrow("Network failure");
  });

  it("should propagate AuthExpiredError from session creation throw", async () => {
    const params = makeParams();
    const client = makeClient({
      createError: new AuthExpiredError("provider", "expired"),
    });

    await expect(
      new ArchitectureAgent(client).run(params),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw when prompt fails", async () => {
    const params = makeParams();
    const client = makeClient({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new ArchitectureAgent(client).run(params),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should throw on empty response", async () => {
    const params = makeParams();
    const client = makeClient({
      responseParts: [{ type: "text", text: "" }],
    });

    await expect(
      new ArchitectureAgent(client).run(params),
    ).rejects.toThrow("Empty response");
  });

  it("should call verbose callback when provided", async () => {
    const params = makeParams();
    const client = makeClient();
    const verbose = vi.fn();

    await new ArchitectureAgent(client).run(params, verbose);

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
    expect(calls.some((c) => c.includes("Response"))).toBe(true);
  });

  it("should handle response with mixed part types", async () => {
    const params = makeParams();
    const client = makeClient({
      responseParts: [
        { type: "image" },
        { type: "text", text: "# Real Architecture" },
        { type: "tool_use" },
      ],
    });

    const result = await new ArchitectureAgent(client).run(params);

    expect(result).toBe("# Real Architecture");
  });

  it("should throw AuthExpiredError when createResult.error indicates auth failure", async () => {
    const params = makeParams();
    const client = makeClient({
      createResult: { data: undefined, error: { status: 401, message: "Unauthorized" } },
    });

    await expect(
      new ArchitectureAgent(client).run(params),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw AuthExpiredError when session creation throws isAuthExpired error", async () => {
    const params = makeParams();
    const client: SessionClient = {
      session: {
        create: vi.fn().mockRejectedValue({ status: 403, message: "Forbidden" }),
        prompt: vi.fn(),
        messages: vi.fn(),
      },
    };

    await expect(
      new ArchitectureAgent(client).run(params),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should include exploration findings in the prompt sent to the LLM", async () => {
    const params = makeParams({
      allFindings: [makeFindings({ groupId: "test-group" })],
    });
    const client = makeClient();

    await new ArchitectureAgent(client).run(params);

    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    const promptText = call.body.parts[0].text;
    expect(promptText).toContain("test-group");
    expect(promptText).toContain("Auth0");
  });

  it("should include group summaries in the prompt sent to the LLM", async () => {
    const params = makeParams({
      allGroupSummaries: [
        makeGroupSummary({ id: "g1", label: "Controllers", outputPath: "layers/controllers.md" }),
      ],
    });
    const client = makeClient();

    await new ArchitectureAgent(client).run(params);

    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    const promptText = call.body.parts[0].text;
    expect(promptText).toContain("Controllers");
    expect(promptText).toContain("layers/controllers.md");
  });
});
