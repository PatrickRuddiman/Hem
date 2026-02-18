import { describe, it, expect, vi } from "vitest";
import {
  extractJSON,
  extractMarkdown,
  parseRelatedFiles,
  parseSections,
  parseCrossReferences,
  toSlug,
  extractConcepts,
  promptAndWait,
} from "../../src/session.js";
import type { SessionClient } from "../../src/session.js";
import { DocumentationAgent } from "../../src/agents/documentation-agent.js";
import type {
  PlannedTopic,
  GenerationContext,
  FileInfo,
  FileGroup,
} from "../../src/types.js";
import { getPageTemplate } from "../../src/templates.js";
import { AuthExpiredError } from "../../src/auth.js";

/*
 * Tests for src/session.ts
 *
 * Verifies that:
 *   - File contents are read and included in the prompt
 *   - The prompt contains the template, file contents, cross-reference
 *     context, completed pages, and generation instructions
 *   - A new OpenCode session is created with a descriptive title
 *   - The prompt is sent via `client.session.prompt()`
 *   - Markdown is correctly extracted from response text parts
 *   - Related files are parsed from the generated content
 *   - Sections are parsed for dedup analysis
 *   - Cross-references are parsed from the content
 *   - Error handling works for session creation and prompting failures
 *   - Empty responses are rejected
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

function makeGroup(
  id: string,
  label: string,
  type: "vertical" | "horizontal",
  filePaths: string[],
): FileGroup {
  return {
    id,
    label,
    type,
    files: filePaths.map(makeFile),
    directory: filePaths.length > 0 ? filePaths[0]!.split("/")[0] ?? "." : ".",
  };
}

function makeTopic(
  id: string,
  title: string,
  group: FileGroup,
): PlannedTopic {
  return {
    id,
    title,
    group,
    outputPath:
      group.type === "vertical"
        ? `features/${id}.md`
        : `layers/${id}.md`,
    level: "module",
    dependsOn: [],
  };
}

function makeContext(overrides?: Partial<GenerationContext>): GenerationContext {
  return {
    projectName: "TestProject",
    sourceRoot: "/project",
    allGroups: [
      { id: "user-feature", label: "User", files: ["user/controller.ts", "user/service.ts"] },
      { id: "controllers-layer", label: "Controllers", files: ["user.controller.ts", "order.controller.ts"] },
    ],
    completedPages: [],
    template: getPageTemplate(),
    explorationFindings: [],
    existingDocs: [],
    ...overrides,
  };
}

/** Default markdown response for mock clients. */
const DEFAULT_RESPONSE_TEXT = `# User\n\n## Overview\n\nManages users.\n\n## Source Files\n\n- \`user/controller.ts\` — HTTP handlers\n- \`user/service.ts\` — Business logic\n\n## Architecture and Design\n\nThe User module follows a controller-service pattern.\n\n## Key Concepts\n\n- **UserService**: Core user management service\n\n## Related Documentation\n\n- [Controllers](layers/controllers-layer.md) — Controller patterns\n`;

/** Creates a mock SessionClient that returns configurable responses. */
function makeMockClient(overrides?: {
  createResponse?: { data?: { id: string }; error?: unknown };
  responseParts?: Array<{ type: string; text?: string }>;
  promptError?: unknown;
}): SessionClient {
  const sessionId = overrides?.createResponse?.data?.id ?? "session-123";
  return {
    session: {
      create: vi.fn().mockResolvedValue(
        overrides?.createResponse ?? {
          data: { id: sessionId },
          error: undefined,
        },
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
                { type: "text", text: DEFAULT_RESPONSE_TEXT },
              ],
            },
            error: undefined,
          }),
      messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
    },
  };
}

const SAMPLE_MARKDOWN = `# User

## Overview

Manages users.

## Source Files

- \`user/controller.ts\` — HTTP handlers
- \`user/service.ts\` — Business logic

## Architecture and Design

The User module handles user management with \`UserService\` and \`UserController\`.

## Key Concepts

- **UserService**: Core user management service

## Related Documentation

- [Controllers](layers/controllers-layer.md) — Controller patterns
- [Services](layers/services-layer.md) — Service architecture
`;

// ── Tests ────────────────────────────────────────────────────────────────

describe("session", () => {
  // ── buildPrompt ─────────────────────────────────────────────────────

  describe("buildPrompt", () => {
    it("should include the documentation agent role in the prompt", () => {
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      const prompt = DocumentationAgent.buildPrompt(topic, context);

      expect(prompt).toContain("documentation agent");
    });

    it("should include the topic title in the prompt", () => {
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      const prompt = DocumentationAgent.buildPrompt(topic, context);

      expect(prompt).toContain("User");
    });

    it("should include the documentation template", () => {
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      const prompt = DocumentationAgent.buildPrompt(topic, context);

      expect(prompt).toContain("## Overview");
      expect(prompt).toContain("{title}");
      expect(prompt).toContain("{overview}");
    });

    it("should include file paths but not file contents", () => {
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
        "user/service.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      const prompt = DocumentationAgent.buildPrompt(topic, context);

      expect(prompt).toContain("`user/controller.ts`");
      expect(prompt).toContain("`user/service.ts`");
      // Should use tools to read files, not embed file contents
      expect(prompt).toContain("Read files using tools");
    });

    it("should include other documentation pages when multiple groups exist", () => {
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      const prompt = DocumentationAgent.buildPrompt(topic, context);

      expect(prompt).toContain("Other documentation pages being generated");
      expect(prompt).toContain("**Controllers**");
    });

    it("should exclude the current group from cross-reference context", () => {
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext({
        allGroups: [
          { id: "user-feature", label: "User", files: ["user/controller.ts"] },
          { id: "order-feature", label: "Order", files: ["order/controller.ts"] },
        ],
      });

      const prompt = DocumentationAgent.buildPrompt(topic, context);

      // Should include Order but not User in other pages section
      expect(prompt).toContain("**Order**");
    });

    it("should not include other-pages section when only one group", () => {
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext({
        allGroups: [
          { id: "user-feature", label: "User", files: ["user/controller.ts"] },
        ],
      });

      const prompt = DocumentationAgent.buildPrompt(topic, context);

      expect(prompt).not.toContain("Other documentation pages being generated");
    });

    it("should include already-completed pages", () => {
      const group = makeGroup("order-feature", "Order", "vertical", [
        "order/controller.ts",
      ]);
      const topic = makeTopic("order-feature", "Order", group);
      const context = makeContext({
        completedPages: [
          { id: "user-feature", title: "User", path: "features/user-feature.md" },
        ],
      });

      const prompt = DocumentationAgent.buildPrompt(topic, context);

      expect(prompt).toContain("Already completed pages");
      expect(prompt).toContain("**User**");
      expect(prompt).toContain("features/user-feature.md");
    });

    it("should not include completed pages section when empty", () => {
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext({ completedPages: [] });

      const prompt = DocumentationAgent.buildPrompt(topic, context);

      expect(prompt).not.toContain("Already completed pages");
    });

    it("should include the output path in task section", () => {
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      const prompt = DocumentationAgent.buildPrompt(topic, context);

      expect(prompt).toContain("features/user-feature.md");
    });
  });

  // ── extractMarkdown ─────────────────────────────────────────────────

  describe("extractMarkdown", () => {
    it("should concatenate text parts", () => {
      const parts = [
        { type: "text", text: "# Title\n" },
        { type: "text", text: "## Overview\nContent." },
      ];

      const result = extractMarkdown(parts);

      expect(result).toContain("# Title");
      expect(result).toContain("## Overview");
    });

    it("should ignore non-text parts", () => {
      const parts = [
        { type: "text", text: "# Title" },
        { type: "tool", text: undefined },
        { type: "reasoning" },
        { type: "text", text: "## Overview" },
      ];

      const result = extractMarkdown(parts);

      expect(result).toBe("# Title\n## Overview");
    });

    it("should strip wrapping markdown fences", () => {
      const parts = [
        {
          type: "text",
          text: "```markdown\n# Title\n\n## Overview\nContent.\n```",
        },
      ];

      const result = extractMarkdown(parts);

      expect(result).toBe("# Title\n\n## Overview\nContent.");
    });

    it("should strip wrapping md fences", () => {
      const parts = [
        {
          type: "text",
          text: "```md\n# Title\n\nBody.\n```",
        },
      ];

      const result = extractMarkdown(parts);

      expect(result).toBe("# Title\n\nBody.");
    });

    it("should strip wrapping bare code fences", () => {
      const parts = [
        {
          type: "text",
          text: "```\n# Title\n\nBody.\n```",
        },
      ];

      const result = extractMarkdown(parts);

      expect(result).toBe("# Title\n\nBody.");
    });

    it("should handle empty parts array", () => {
      const result = extractMarkdown([]);

      expect(result).toBe("");
    });

    it("should handle parts with no text", () => {
      const parts = [
        { type: "tool" },
        { type: "reasoning" },
      ];

      const result = extractMarkdown(parts);

      expect(result).toBe("");
    });

    it("should not strip internal code fences", () => {
      const parts = [
        {
          type: "text",
          text: "# Title\n\n```typescript\nconst x = 1;\n```\n\nMore content.",
        },
      ];

      const result = extractMarkdown(parts);

      expect(result).toContain("```typescript");
      expect(result).toContain("const x = 1;");
    });

    it("should strip preamble text before the first H1 heading", () => {
      const parts = [
        {
          type: "text",
          text: "Now I have a thorough understanding of the codebase. Let me generate the documentation.\n\n# My Documentation\n\n## Overview\nContent.",
        },
      ];

      const result = extractMarkdown(parts);

      expect(result).toBe("# My Documentation\n\n## Overview\nContent.");
    });

    it("should not strip content when H1 is at the start", () => {
      const parts = [
        {
          type: "text",
          text: "# My Documentation\n\n## Overview\nContent.",
        },
      ];

      const result = extractMarkdown(parts);

      expect(result).toBe("# My Documentation\n\n## Overview\nContent.");
    });

    it("should preserve content when there is no H1 heading", () => {
      const parts = [
        {
          type: "text",
          text: "## Overview\n\nSome content without an H1.",
        },
      ];

      const result = extractMarkdown(parts);

      expect(result).toBe("## Overview\n\nSome content without an H1.");
    });
  });

  // ── extractJSON ─────────────────────────────────────────────────────

  describe("extractJSON", () => {
    it("should extract JSON from a fenced code block", () => {
      const input = '```json\n{"key": "value"}\n```';
      const result = extractJSON(input);
      expect(result).toBe('{"key": "value"}');
    });

    it("should extract JSON object preceded by preamble text", () => {
      const input =
        'Now I have all the info.\n\n{"groupId": "test", "items": [1]}';
      const result = extractJSON(input);
      expect(JSON.parse(result)).toEqual({ groupId: "test", items: [1] });
    });

    it("should extract JSON array preceded by preamble text", () => {
      const input =
        'Let me produce the structured findings.\n\n[{"id": "a"}, {"id": "b"}]';
      const result = extractJSON(input);
      expect(JSON.parse(result)).toEqual([{ id: "a" }, { id: "b" }]);
    });

    it("should handle pure JSON object with no preamble", () => {
      const input = '{"key": "value"}';
      const result = extractJSON(input);
      expect(result).toBe('{"key": "value"}');
    });

    it("should handle pure JSON array with no preamble", () => {
      const input = '[1, 2, 3]';
      const result = extractJSON(input);
      expect(result).toBe('[1, 2, 3]');
    });

    it("should strip trailing text after JSON object", () => {
      const input = '{"key": "value"}\n\nHope this helps!';
      const result = extractJSON(input);
      expect(JSON.parse(result)).toEqual({ key: "value" });
    });

    it("should prefer fenced block over raw JSON", () => {
      const input =
        '{"outer": true}\n\n```json\n{"inner": true}\n```\n\nMore text.';
      const result = extractJSON(input);
      expect(JSON.parse(result)).toEqual({ inner: true });
    });

    it("should return full string when no JSON structure found", () => {
      const input = "No JSON here at all.";
      const result = extractJSON(input);
      expect(result).toBe("No JSON here at all.");
    });

    it("should handle JSON with preamble and trailing commentary", () => {
      const input =
        'Here are the results:\n\n{"groupId": "auth", "summary": "Auth module"}\n\nLet me know if you need more.';
      const result = extractJSON(input);
      expect(JSON.parse(result)).toEqual({
        groupId: "auth",
        summary: "Auth module",
      });
    });
  });

  // ── parseRelatedFiles ───────────────────────────────────────────────

  describe("parseRelatedFiles", () => {
    it("should extract file paths from Source Files section", () => {
      const result = parseRelatedFiles(SAMPLE_MARKDOWN);

      expect(result).toContain("user/controller.ts");
      expect(result).toContain("user/service.ts");
    });

    it("should return empty array when no Source Files section", () => {
      const content = "# Title\n\n## Overview\nNo source files section.";

      const result = parseRelatedFiles(content);

      expect(result).toEqual([]);
    });

    it("should stop at the next heading", () => {
      const content =
        "## Source Files\n- `a.ts` — desc\n\n## Architecture and Design\n- `b.ts` — not a file\n";

      const result = parseRelatedFiles(content);

      expect(result).toEqual(["a.ts"]);
    });

    it("should handle empty Source Files section", () => {
      const content = "## Source Files\n*No source files.*\n\n## Overview\n";

      const result = parseRelatedFiles(content);

      expect(result).toEqual([]);
    });

    it("should also match legacy Related Files heading", () => {
      const content =
        "## Related Files\n- `legacy.ts` — legacy file\n\n## Overview\n";

      const result = parseRelatedFiles(content);

      expect(result).toEqual(["legacy.ts"]);
    });
  });

  // ── parseSections ───────────────────────────────────────────────────

  describe("parseSections", () => {
    it("should parse H2 sections from Markdown", () => {
      const sections = parseSections(SAMPLE_MARKDOWN);

      expect(sections.length).toBeGreaterThanOrEqual(4);
      expect(sections[0]!.heading).toBe("Overview");
      expect(sections[0]!.id).toBe("overview");
    });

    it("should include content between headings", () => {
      const sections = parseSections(SAMPLE_MARKDOWN);

      const overview = sections.find((s) => s.heading === "Overview");
      expect(overview).toBeDefined();
      expect(overview!.content).toContain("Manages users");
    });

    it("should extract concepts from backtick-quoted terms", () => {
      const sections = parseSections(SAMPLE_MARKDOWN);

      const archDesign = sections.find(
        (s) => s.heading === "Architecture and Design",
      );
      expect(archDesign).toBeDefined();
      expect(archDesign!.concepts).toContain("UserService");
      expect(archDesign!.concepts).toContain("UserController");
    });

    it("should set vectorId to undefined", () => {
      const sections = parseSections(SAMPLE_MARKDOWN);

      for (const section of sections) {
        expect(section.vectorId).toBeUndefined();
      }
    });

    it("should return empty array for content with no H2 headings", () => {
      const content = "# Title\nJust a title and body.";

      const sections = parseSections(content);

      expect(sections).toEqual([]);
    });
  });

  // ── toSlug ──────────────────────────────────────────────────────────

  describe("toSlug", () => {
    it("should convert heading to kebab-case", () => {
      expect(toSlug("Related Files")).toBe("related-files");
    });

    it("should remove special characters", () => {
      expect(toSlug("Usage Examples!")).toBe("usage-examples");
    });

    it("should handle single word", () => {
      expect(toSlug("Overview")).toBe("overview");
    });

    it("should collapse multiple spaces", () => {
      expect(toSlug("Detailed  Explanation")).toBe("detailed-explanation");
    });

    it("should handle empty string", () => {
      expect(toSlug("")).toBe("");
    });
  });

  // ── extractConcepts ─────────────────────────────────────────────────

  describe("extractConcepts", () => {
    it("should extract backtick-quoted terms", () => {
      const content = "Uses `UserService` and `UserController` for management.";

      const concepts = extractConcepts(content);

      expect(concepts).toContain("UserService");
      expect(concepts).toContain("UserController");
    });

    it("should return unique concepts", () => {
      const content = "Uses `UserService` and then `UserService` again.";

      const concepts = extractConcepts(content);

      expect(concepts).toEqual(["UserService"]);
    });

    it("should return empty array when no backtick terms", () => {
      const content = "No code references here.";

      const concepts = extractConcepts(content);

      expect(concepts).toEqual([]);
    });

    it("should filter out whitespace-only backtick content", () => {
      const content = "Uses ` ` spaces and `RealConcept` identifiers.";

      const concepts = extractConcepts(content);

      expect(concepts).toEqual(["RealConcept"]);
    });
  });

  // ── parseCrossReferences ────────────────────────────────────────────

  describe("parseCrossReferences", () => {
    it("should parse markdown links from Related Documentation section", () => {
      const refs = parseCrossReferences(SAMPLE_MARKDOWN, "user-feature");

      expect(refs).toHaveLength(2);
      expect(refs[0]!.fromPageId).toBe("user-feature");
      expect(refs[0]!.toPageId).toBe("controllers-layer");
      expect(refs[0]!.concept).toBe("Controller patterns");
    });

    it("should return empty array when no Related Documentation section", () => {
      const content = "# Title\n\n## Overview\nNo refs.";

      const refs = parseCrossReferences(content, "user-feature");

      expect(refs).toEqual([]);
    });

    it("should extract anchors from paths", () => {
      const content =
        "## Related Documentation\n- [User Model](features/user.md#user-model) — Data modeling\n";

      const refs = parseCrossReferences(content, "order-feature");

      expect(refs).toHaveLength(1);
      expect(refs[0]!.anchor).toBe("#user-model");
      expect(refs[0]!.toPageId).toBe("user");
    });

    it("should handle em-dash separator", () => {
      const content =
        "## Related Documentation\n- [Auth](features/auth.md) — Authentication flow\n";

      const refs = parseCrossReferences(content, "user-feature");

      expect(refs).toHaveLength(1);
      expect(refs[0]!.concept).toBe("Authentication flow");
    });

    it("should handle hyphen separator", () => {
      const content =
        "## Related Documentation\n- [Auth](features/auth.md) - Authentication flow\n";

      const refs = parseCrossReferences(content, "user-feature");

      expect(refs).toHaveLength(1);
      expect(refs[0]!.concept).toBe("Authentication flow");
    });

    it("should stop at next heading", () => {
      const content =
        "## Related Documentation\n- [Auth](features/auth.md) — Auth flow\n\n## Footer\n- [Ignore](x.md) — skip\n";

      const refs = parseCrossReferences(content, "test");

      expect(refs).toHaveLength(1);
    });

    it("should also match legacy Cross-References heading", () => {
      const content =
        "## Cross-References\n- [Auth](features/auth.md) — Auth flow\n";

      const refs = parseCrossReferences(content, "test");

      expect(refs).toHaveLength(1);
      expect(refs[0]!.concept).toBe("Auth flow");
    });
  });

  // ── generateDocForGroup (integration with mock client) ──────────────

  describe("generateDocForGroup", () => {
    it("should create a session with a descriptive title", async () => {
      const client = makeMockClient();
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      // Since run() no longer reads files from disk (agent reads via tools),
      // it should proceed directly to session creation and prompting.
      await new DocumentationAgent(client).run(topic, context);

      expect(client.session.create).toHaveBeenCalledWith({
        body: { title: "hemline: doc — User" },
      });

      vi.restoreAllMocks();
    });

    it("should throw on session creation failure", async () => {
      const client = makeMockClient({
        createResponse: { data: undefined, error: "Connection refused" },
      });
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow(/Failed to create session/);
    });

    it("should throw on prompt failure", async () => {
      const client = makeMockClient({
        promptError: new Error("Model overloaded"),
      });
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow(/Model overloaded/);
    });

    it("should throw on empty response", async () => {
      const client = makeMockClient({
        responseParts: [{ type: "text", text: "" }],
      });
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow(/Empty response/);
    });

    it("should return a DocumentationPage with status 'generated' on success", async () => {
      const client = makeMockClient();
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      const page = await new DocumentationAgent(client).run(topic, context);

      expect(page.status).toBe("generated");
      expect(page.topicId).toBe("user-feature");
      expect(page.title).toBe("User");
      expect(page.outputPath).toBe("features/user-feature.md");
      expect(page.error).toBeUndefined();
    });

    it("should extract related files from generated content", async () => {
      const client = makeMockClient();
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      const page = await new DocumentationAgent(client).run(topic, context);

      expect(page.relatedFiles).toContain("user/controller.ts");
      expect(page.relatedFiles).toContain("user/service.ts");
    });

    it("should parse sections from generated content", async () => {
      const client = makeMockClient();
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      const page = await new DocumentationAgent(client).run(topic, context);

      expect(page.sections.length).toBeGreaterThan(0);
      expect(page.sections[0]!.heading).toBe("Overview");
    });

    it("should parse cross-references from generated content", async () => {
      const client = makeMockClient();
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      const page = await new DocumentationAgent(client).run(topic, context);

      expect(page.crossReferences.length).toBeGreaterThan(0);
      expect(page.crossReferences[0]!.fromPageId).toBe("user-feature");
    });

    it("should send prompt with text parts to the session", async () => {
      const client = makeMockClient();
      const group = makeGroup("user-feature", "User", "vertical", [
        "user/controller.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      await new DocumentationAgent(client).run(topic, context);

      expect(client.session.prompt).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { id: "session-123" },
          body: expect.objectContaining({
            parts: expect.arrayContaining([
              expect.objectContaining({ type: "text" }),
            ]),
          }),
        }),
      );
    });

    it("should include file read errors in prompt instead of failing", async () => {
      const client = makeMockClient();
      const group = makeGroup("user-feature", "User", "vertical", [
        "nonexistent/file.ts",
      ]);
      const topic = makeTopic("user-feature", "User", group);
      const context = makeContext();

      // Should not throw — unreadable files get error placeholder
      const page = await new DocumentationAgent(client).run(topic, context);

      expect(page.status).toBe("generated");
    });
  });

  // ── T046: Auth error detection in generateDocForGroup ──────────────

  describe("auth error detection (T046)", () => {
    it("should throw AuthExpiredError when session.create throws a 401 error", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn().mockRejectedValue({ status: 401, message: "Unauthorized" }),
          prompt: vi.fn(),
          messages: vi.fn(),
        },
      };
      const group = makeGroup("test", "Test", "vertical", ["test/file.ts"]);
      const topic = makeTopic("test", "Test", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw AuthExpiredError when session.create throws a 403 error", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn().mockRejectedValue({ status: 403, message: "Forbidden" }),
          prompt: vi.fn(),
          messages: vi.fn(),
        },
      };
      const group = makeGroup("test", "Test", "vertical", ["test/file.ts"]);
      const topic = makeTopic("test", "Test", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw AuthExpiredError when session.create returns error with status 401", async () => {
      const client = makeMockClient({
        createResponse: { data: undefined, error: { status: 401, message: "Unauthorized" } },
      });
      const group = makeGroup("test", "Test", "vertical", ["test/file.ts"]);
      const topic = makeTopic("test", "Test", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw AuthExpiredError when prompt throws a 401 error", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn().mockResolvedValue({
            data: { id: "session-123" },
            error: undefined,
          }),
          prompt: vi.fn().mockRejectedValue({ status: 401, message: "Token expired" }),
          messages: vi.fn(),
        },
      };
      const group = makeGroup("test", "Test", "vertical", ["test/file.ts"]);
      const topic = makeTopic("test", "Test", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw AuthExpiredError when prompt throws with 'unauthorized'", async () => {
      const client = makeMockClient({
        promptError: new Error("Request unauthorized"),
      });
      const group = makeGroup("test", "Test", "vertical", ["test/file.ts"]);
      const topic = makeTopic("test", "Test", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should NOT throw AuthExpiredError for non-auth errors from session.create", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn().mockRejectedValue(new Error("Connection timed out")),
          prompt: vi.fn(),
          messages: vi.fn(),
        },
      };
      const group = makeGroup("test", "Test", "vertical", ["test/file.ts"]);
      const topic = makeTopic("test", "Test", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow("Connection timed out");
      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.not.toThrow(AuthExpiredError);
    });

    it("should NOT throw AuthExpiredError for non-auth errors from prompt", async () => {
      const client = makeMockClient({
        promptError: new Error("Model overloaded"),
      });
      const group = makeGroup("test", "Test", "vertical", ["test/file.ts"]);
      const topic = makeTopic("test", "Test", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow(/Model overloaded/);
    });

    it("should include 'npx hemline auth login' in AuthExpiredError message", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn().mockRejectedValue({ status: 401, message: "Unauthorized" }),
          prompt: vi.fn(),
          messages: vi.fn(),
        },
      };
      const group = makeGroup("test", "Test", "vertical", ["test/file.ts"]);
      const topic = makeTopic("test", "Test", group);
      const context = makeContext();

      await expect(
        new DocumentationAgent(client).run(topic, context),
      ).rejects.toThrow(/npx hemline auth login/);
    });
  });

  // ── promptAndWait ─────────────────────────────────────────────────────

  describe("promptAndWait", () => {
    it("should return response parts on success", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn(),
          prompt: vi.fn().mockResolvedValue({
            data: {
              info: { role: "assistant" },
              parts: [{ type: "text", text: "Hello world" }],
            },
            error: undefined,
          }),
          messages: vi.fn(),
        },
      };

      const parts = await promptAndWait(client, "session-1", [
        { type: "text", text: "Hi" },
      ]);

      expect(parts).toEqual([{ type: "text", text: "Hello world" }]);
    });

    it("should throw when result.error is set (non-auth)", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn(),
          prompt: vi.fn().mockResolvedValue({
            data: undefined,
            error: "Something went wrong",
          }),
          messages: vi.fn(),
        },
      };

      await expect(
        promptAndWait(client, "session-1", [{ type: "text", text: "Hi" }]),
      ).rejects.toThrow("Prompt failed: Something went wrong");
    });

    it("should throw AuthExpiredError when result.error indicates auth failure", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn(),
          prompt: vi.fn().mockResolvedValue({
            data: undefined,
            error: { status: 401, message: "Unauthorized" },
          }),
          messages: vi.fn(),
        },
      };

      await expect(
        promptAndWait(client, "session-1", [{ type: "text", text: "Hi" }]),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw AuthExpiredError when prompt throws an auth error", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn(),
          prompt: vi.fn().mockRejectedValue({ status: 403, message: "Forbidden" }),
          messages: vi.fn(),
        },
      };

      await expect(
        promptAndWait(client, "session-1", [{ type: "text", text: "Hi" }]),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should re-throw non-auth errors from prompt", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn(),
          prompt: vi.fn().mockRejectedValue(new Error("Network timeout")),
          messages: vi.fn(),
        },
      };

      await expect(
        promptAndWait(client, "session-1", [{ type: "text", text: "Hi" }]),
      ).rejects.toThrow("Network timeout");
    });

    it("should return empty array when data.parts is missing", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn(),
          prompt: vi.fn().mockResolvedValue({
            data: undefined,
            error: undefined,
          }),
          messages: vi.fn(),
        },
      };

      const parts = await promptAndWait(client, "session-1", [
        { type: "text", text: "Hi" },
      ]);

      expect(parts).toEqual([]);
    });

    it("should call verbose callback when provided", async () => {
      const client: SessionClient = {
        session: {
          create: vi.fn(),
          prompt: vi.fn().mockResolvedValue({
            data: {
              info: { role: "assistant" },
              parts: [{ type: "text", text: "Response" }],
            },
            error: undefined,
          }),
          messages: vi.fn(),
        },
      };
      const verbose = vi.fn();

      await promptAndWait(
        client,
        "session-1",
        [{ type: "text", text: "Hi" }],
        { verbose },
      );

      expect(verbose).toHaveBeenCalled();
      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("Sending prompt"))).toBe(true);
      expect(calls.some((c) => c.includes("Response received"))).toBe(true);
    });

    it("should pass agent option to session.prompt body when provided", async () => {
      const promptMock = vi.fn().mockResolvedValue({
        data: {
          info: { role: "assistant" },
          parts: [{ type: "text", text: "Agent response" }],
        },
        error: undefined,
      });
      const client: SessionClient = {
        session: {
          create: vi.fn(),
          prompt: promptMock,
          messages: vi.fn(),
        },
      };

      await promptAndWait(
        client,
        "session-1",
        [{ type: "text", text: "Hi" }],
        { agent: "hemline-explore" },
      );

      expect(promptMock).toHaveBeenCalledWith({
        path: { id: "session-1" },
        body: {
          parts: [{ type: "text", text: "Hi" }],
          agent: "hemline-explore",
        },
      });
    });

    it("should not include agent in body when agent option is omitted", async () => {
      const promptMock = vi.fn().mockResolvedValue({
        data: {
          info: { role: "assistant" },
          parts: [{ type: "text", text: "Response" }],
        },
        error: undefined,
      });
      const client: SessionClient = {
        session: {
          create: vi.fn(),
          prompt: promptMock,
          messages: vi.fn(),
        },
      };

      await promptAndWait(client, "session-1", [
        { type: "text", text: "Hi" },
      ]);

      expect(promptMock).toHaveBeenCalledWith({
        path: { id: "session-1" },
        body: {
          parts: [{ type: "text", text: "Hi" }],
          agent: undefined,
        },
      });
    });

    it("should pass agent option alongside verbose option", async () => {
      const promptMock = vi.fn().mockResolvedValue({
        data: {
          info: { role: "assistant" },
          parts: [{ type: "text", text: "Agent response" }],
        },
        error: undefined,
      });
      const client: SessionClient = {
        session: {
          create: vi.fn(),
          prompt: promptMock,
          messages: vi.fn(),
        },
      };
      const verbose = vi.fn();

      const parts = await promptAndWait(
        client,
        "session-1",
        [{ type: "text", text: "Hi" }],
        { verbose, agent: "hemline-doc" },
      );

      expect(promptMock).toHaveBeenCalledWith({
        path: { id: "session-1" },
        body: {
          parts: [{ type: "text", text: "Hi" }],
          agent: "hemline-doc",
        },
      });
      expect(parts).toEqual([{ type: "text", text: "Agent response" }]);
      expect(verbose).toHaveBeenCalled();
    });
  });
});
