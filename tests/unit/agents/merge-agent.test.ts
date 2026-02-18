import { describe, it, expect, vi } from "vitest";
import {
  MergeAgent,
  type MergePromptParams,
} from "../../../src/agents/merge-agent.js";
import type { SessionClient } from "../../../src/session.js";
import type { MergeDecision } from "../../../src/types.js";
import { AuthExpiredError } from "../../../src/auth.js";

/*
 * Tests for src/agents/merge-agent.ts
 *
 * Covers:
 *   - buildPrompt: prompt construction with merge principles and Google style guide
 *   - extractDecision: JSON extraction and validation from response parts
 *   - run(): full pipeline with mock client, error handling, AuthExpiredError propagation
 *   - Google Markdown style guide reformatting rules (T028 / FR-010)
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeParams(overrides?: Partial<MergePromptParams>): MergePromptParams {
  return {
    existingDocPath: overrides?.existingDocPath ?? "/home/user/project/docs/features/auth.md",
    existingContent: overrides?.existingContent ?? "# Auth\n\nExisting content about authentication.",
    generatedContent: overrides?.generatedContent ?? "# Authentication\n\nNewly generated content about authentication.",
    outputPath: overrides?.outputPath ?? "features/auth.md",
    sourceRoot: overrides?.sourceRoot ?? "/home/user/project/src",
  };
}

function makeDecision(overrides?: Partial<MergeDecision>): MergeDecision {
  return {
    outputPath: overrides?.outputPath ?? "features/auth.md",
    action: overrides?.action ?? "merge",
    existingContent: overrides?.existingContent ?? "# Auth\n\nExisting.",
    mergedContent: overrides?.mergedContent ?? "# Authentication\n\nMerged content.",
    rationale: overrides?.rationale ?? "Both documents have valuable content.",
    preservedSections: overrides?.preservedSections ?? ["Overview"],
    updatedSections: overrides?.updatedSections ?? ["API"],
    addedSections: overrides?.addedSections ?? ["Troubleshooting"],
  };
}

function makeClient(overrides?: {
  createResult?: { data?: { id: string }; error?: unknown };
  responseParts?: Array<{ type: string; text?: string }>;
  promptError?: unknown;
  createError?: unknown;
}): SessionClient {
  const sessionId = overrides?.createResult?.data?.id ?? "session-456";
  const defaultDecision = makeDecision();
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
                  text: JSON.stringify(defaultDecision),
                },
              ],
            },
            error: undefined,
          }),
      messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
    },
  };
}

// ── buildPrompt ─────────────────────────────────────────────────────────

describe("MergeAgent.buildPrompt", () => {
  it("should include the merge agent system role", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("documentation merge agent");
    expect(prompt).toContain("compare existing");
    expect(prompt).toContain("decide how to merge");
  });

  it("should include the output path", () => {
    const params = makeParams({ outputPath: "features/user.md" });

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("**Output path**: features/user.md");
  });

  it("should include the source root", () => {
    const params = makeParams({ sourceRoot: "/home/user/project/src" });

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("**Source root**: /home/user/project/src");
  });

  it("should include existing documentation content", () => {
    const params = makeParams({
      existingContent: "# Old Auth\n\nLegacy authentication docs.",
    });

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("### Existing documentation");
    expect(prompt).toContain("# Old Auth");
    expect(prompt).toContain("Legacy authentication docs.");
  });

  it("should include generated documentation content", () => {
    const params = makeParams({
      generatedContent: "# New Auth\n\nFresh authentication docs.",
    });

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("### Newly generated documentation");
    expect(prompt).toContain("# New Auth");
    expect(prompt).toContain("Fresh authentication docs.");
  });

  // ── Merge Principles ──────────────────────────────────────────────

  it("should include merge principles section", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("## Merge principles");
  });

  it("should include principle 1: Preserve institutional knowledge", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("1. **Preserve institutional knowledge**");
    expect(prompt).toContain("human-written insights");
  });

  it("should include principle 2: Codebase is source of truth", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("2. **Codebase is source of truth**");
    expect(prompt).toContain("favor the codebase");
  });

  it("should include principle 3: Additive merging", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("3. **Additive merging**");
    expect(prompt).toContain("enhancement, not replacement");
  });

  it("should include principle 5: Deprecation handling", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("5. **Deprecation handling**");
    expect(prompt).toContain("deprecated");
  });

  // ── Google Markdown Style Guide (T028 / FR-010 / Merge Principle #4) ──

  it("should include Google style guide as merge principle #4", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("4. **Style consistency (Google Markdown style guide)**");
  });

  it("should require converting Setext headings to ATX", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("Convert any Setext headings to ATX-style");
    expect(prompt).toContain("`#` syntax");
  });

  it("should require single H1 per document", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("Ensure single H1 per document");
    expect(prompt).toContain("the document title");
  });

  it("should require replacing click here links with informative titles", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("Replace \"click here\" links with informative titles");
    expect(prompt).toContain("[Database configuration](features/database.md)");
    expect(prompt).toContain("[click here](features/database.md)");
  });

  it("should require normalizing list indentation to 4-space", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("Normalize list indentation to 4-space");
  });

  it("should require replacing HTML with Markdown equivalents", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("Replace HTML with Markdown equivalents");
    expect(prompt).toContain("<br>");
    expect(prompt).toContain("<b>");
    expect(prompt).toContain("<table>");
  });

  it("should require document layout with TOC for 4+ sections", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("Document layout: title");
    expect(prompt).toContain("introduction");
    expect(prompt).toContain("body");
    expect(prompt).toContain("table of contents");
    expect(prompt).toContain("4+ sections");
  });

  it("should require short focused documents over monolithic pages", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("short, focused documents over monolithic pages");
  });

  it("should require blank lines before and after headings, lists, and code blocks", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("blank line before and after headings, lists, and code blocks");
  });

  it("should place style guide rules under the reformatting context", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    // Style guide should explain that existing content needs reformatting
    expect(prompt).toContain("formatted differently from the Google Markdown style guide");
    expect(prompt).toContain("reformat it to match");
  });

  it("should place Google style guide before deprecation handling principle", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    const styleGuideIdx = prompt.indexOf("Style consistency (Google Markdown style guide)");
    const deprecationIdx = prompt.indexOf("Deprecation handling");
    expect(styleGuideIdx).toBeGreaterThan(-1);
    expect(deprecationIdx).toBeGreaterThan(-1);
    expect(styleGuideIdx).toBeLessThan(deprecationIdx);
  });

  // ── Decision Matrix ──────────────────────────────────────────────

  it("should include decision matrix with all actions", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("**Decision matrix**");
    expect(prompt).toContain("**use-generated**");
    expect(prompt).toContain("**preserve-existing**");
    expect(prompt).toContain("**merge**");
    expect(prompt).toContain("**mark-deprecated**");
    expect(prompt).toContain("**remove**");
  });

  // ── Output Format ────────────────────────────────────────────────

  it("should include output format instructions", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("## Output format");
    expect(prompt).toContain("MergeDecision schema");
    expect(prompt).toContain("Do NOT wrap in markdown code fences");
    expect(prompt).toContain("raw JSON only");
  });

  it("should include mergedContent rules for merge action", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("mergedContent");
    expect(prompt).toContain("complete");
    expect(prompt).toContain("ready to write to disk");
  });

  it("should require rationale and section lists in output", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    expect(prompt).toContain("rationale");
    expect(prompt).toContain("preservedSections");
    expect(prompt).toContain("updatedSections");
    expect(prompt).toContain("addedSections");
  });

  // ── Section Ordering ─────────────────────────────────────────────

  it("should place merge principles before the task section", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    const principlesIdx = prompt.indexOf("## Merge principles");
    const taskIdx = prompt.indexOf("## Your task");
    expect(principlesIdx).toBeGreaterThan(-1);
    expect(taskIdx).toBeGreaterThan(-1);
    expect(principlesIdx).toBeLessThan(taskIdx);
  });

  it("should place task section before how to decide section", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    const taskIdx = prompt.indexOf("## Your task");
    const decideIdx = prompt.indexOf("## How to decide");
    expect(taskIdx).toBeGreaterThan(-1);
    expect(decideIdx).toBeGreaterThan(-1);
    expect(taskIdx).toBeLessThan(decideIdx);
  });

  it("should place how to decide before output format", () => {
    const params = makeParams();

    const prompt = MergeAgent.buildPrompt(params);

    const decideIdx = prompt.indexOf("## How to decide");
    const outputIdx = prompt.indexOf("## Output format");
    expect(decideIdx).toBeGreaterThan(-1);
    expect(outputIdx).toBeGreaterThan(-1);
    expect(decideIdx).toBeLessThan(outputIdx);
  });
});

// ── extractDecision ─────────────────────────────────────────────────────

describe("MergeAgent.extractDecision", () => {
  it("should extract a valid merge decision from text parts", () => {
    const decision = makeDecision();
    const parts = [
      { type: "text", text: JSON.stringify(decision) },
    ];

    const result = MergeAgent.extractDecision(parts);

    expect(result.action).toBe("merge");
    expect(result.outputPath).toBe("features/auth.md");
    expect(result.rationale).toBe("Both documents have valuable content.");
  });

  it("should strip wrapping json fences", () => {
    const decision = makeDecision();
    const parts = [
      { type: "text", text: "```json\n" + JSON.stringify(decision) + "\n```" },
    ];

    const result = MergeAgent.extractDecision(parts);

    expect(result.action).toBe("merge");
    expect(result.outputPath).toBe("features/auth.md");
  });

  it("should strip wrapping fences without language tag", () => {
    const decision = makeDecision();
    const parts = [
      { type: "text", text: "```\n" + JSON.stringify(decision) + "\n```" },
    ];

    const result = MergeAgent.extractDecision(parts);

    expect(result.action).toBe("merge");
  });

  it("should ignore non-text parts", () => {
    const decision = makeDecision();
    const parts = [
      { type: "image" },
      { type: "text", text: JSON.stringify(decision) },
      { type: "tool_use" },
    ];

    const result = MergeAgent.extractDecision(parts);

    expect(result.action).toBe("merge");
  });

  it("should throw on empty response", () => {
    const parts = [{ type: "text", text: "" }];

    expect(() => MergeAgent.extractDecision(parts)).toThrow(
      "Empty response received from merge agent",
    );
  });

  it("should throw on empty parts array", () => {
    expect(() => MergeAgent.extractDecision([])).toThrow(
      "Empty response received from merge agent",
    );
  });

  it("should throw on invalid JSON", () => {
    const parts = [
      { type: "text", text: "not valid json {{{" },
    ];

    expect(() => MergeAgent.extractDecision(parts)).toThrow(
      "Failed to parse merge decision as JSON",
    );
  });

  it("should throw when outputPath is missing", () => {
    const parts = [
      {
        type: "text",
        text: JSON.stringify({
          action: "merge",
          rationale: "test",
          preservedSections: [],
          updatedSections: [],
          addedSections: [],
        }),
      },
    ];

    expect(() => MergeAgent.extractDecision(parts)).toThrow(
      "Missing required field: outputPath",
    );
  });

  it("should throw when action is missing", () => {
    const parts = [
      {
        type: "text",
        text: JSON.stringify({
          outputPath: "features/auth.md",
          rationale: "test",
          preservedSections: [],
          updatedSections: [],
          addedSections: [],
        }),
      },
    ];

    expect(() => MergeAgent.extractDecision(parts)).toThrow(
      "Missing required field: action",
    );
  });

  it("should throw when rationale is missing", () => {
    const parts = [
      {
        type: "text",
        text: JSON.stringify({
          outputPath: "features/auth.md",
          action: "merge",
          preservedSections: [],
          updatedSections: [],
          addedSections: [],
        }),
      },
    ];

    expect(() => MergeAgent.extractDecision(parts)).toThrow(
      "Missing required field: rationale",
    );
  });

  it("should parse use-generated action", () => {
    const decision = makeDecision({ action: "use-generated" });
    const parts = [{ type: "text", text: JSON.stringify(decision) }];

    const result = MergeAgent.extractDecision(parts);

    expect(result.action).toBe("use-generated");
  });

  it("should parse preserve-existing action", () => {
    const decision = makeDecision({ action: "preserve-existing" });
    const parts = [{ type: "text", text: JSON.stringify(decision) }];

    const result = MergeAgent.extractDecision(parts);

    expect(result.action).toBe("preserve-existing");
  });

  it("should parse mark-deprecated action", () => {
    const decision = makeDecision({ action: "mark-deprecated" });
    const parts = [{ type: "text", text: JSON.stringify(decision) }];

    const result = MergeAgent.extractDecision(parts);

    expect(result.action).toBe("mark-deprecated");
  });

  it("should parse remove action", () => {
    const decision = makeDecision({ action: "remove" });
    const parts = [{ type: "text", text: JSON.stringify(decision) }];

    const result = MergeAgent.extractDecision(parts);

    expect(result.action).toBe("remove");
  });

  it("should preserve section lists from response", () => {
    const decision = makeDecision({
      preservedSections: ["Overview", "API"],
      updatedSections: ["Architecture"],
      addedSections: ["Troubleshooting", "Monitoring"],
    });
    const parts = [{ type: "text", text: JSON.stringify(decision) }];

    const result = MergeAgent.extractDecision(parts);

    expect(result.preservedSections).toEqual(["Overview", "API"]);
    expect(result.updatedSections).toEqual(["Architecture"]);
    expect(result.addedSections).toEqual(["Troubleshooting", "Monitoring"]);
  });

  it("should concatenate multiple text parts before parsing", () => {
    // Split the JSON across two text parts (unusual but possible)
    const decision = makeDecision();
    const json = JSON.stringify(decision);
    const mid = Math.floor(json.length / 2);
    const parts = [
      { type: "text", text: json.slice(0, mid) },
      { type: "text", text: json.slice(mid) },
    ];

    // This will fail to parse because the concatenation adds a newline
    // between parts, which breaks the JSON. This is expected behavior —
    // the LLM should return JSON in a single text part.
    expect(() => MergeAgent.extractDecision(parts)).toThrow();
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("MergeAgent.run", () => {
  it("should create a session with the correct title", async () => {
    const params = makeParams({ outputPath: "features/auth.md" });
    const client = makeClient();

    await new MergeAgent(client).run(params);

    expect(client.session.create).toHaveBeenCalledWith({
      body: { title: "hemline: merge features/auth.md" },
    });
  });

  it("should send a prompt to the session with agent: hemline-merge", async () => {
    const params = makeParams();
    const client = makeClient();

    await new MergeAgent(client).run(params);

    expect(client.session.prompt).toHaveBeenCalledTimes(1);
    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.path.id).toBe("session-456");
    expect(call.body.parts[0].text).toContain("documentation merge agent");
    expect(call.body.agent).toBe("hemline-merge");
  });

  it("should return the parsed merge decision", async () => {
    const decision = makeDecision({ action: "use-generated" });
    const params = makeParams();
    const client = makeClient({
      responseParts: [
        { type: "text", text: JSON.stringify(decision) },
      ],
    });

    const result = await new MergeAgent(client).run(params);

    expect(result.action).toBe("use-generated");
    expect(result.outputPath).toBe("features/auth.md");
  });

  it("should strip json fences from response", async () => {
    const decision = makeDecision();
    const params = makeParams();
    const client = makeClient({
      responseParts: [
        { type: "text", text: "```json\n" + JSON.stringify(decision) + "\n```" },
      ],
    });

    const result = await new MergeAgent(client).run(params);

    expect(result.action).toBe("merge");
  });

  it("should throw when session creation fails with error", async () => {
    const params = makeParams();
    const client = makeClient({
      createResult: { data: undefined, error: "API error" },
    });

    await expect(
      new MergeAgent(client).run(params),
    ).rejects.toThrow("Failed to create session for merge");
  });

  it("should throw when session creation throws", async () => {
    const params = makeParams();
    const client = makeClient({
      createError: new Error("Network failure"),
    });

    await expect(
      new MergeAgent(client).run(params),
    ).rejects.toThrow("Network failure");
  });

  it("should propagate AuthExpiredError from session creation throw", async () => {
    const params = makeParams();
    const client = makeClient({
      createError: new AuthExpiredError("provider", "expired"),
    });

    await expect(
      new MergeAgent(client).run(params),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw when prompt fails", async () => {
    const params = makeParams();
    const client = makeClient({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new MergeAgent(client).run(params),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should throw on empty response", async () => {
    const params = makeParams();
    const client = makeClient({
      responseParts: [{ type: "text", text: "" }],
    });

    await expect(
      new MergeAgent(client).run(params),
    ).rejects.toThrow("Empty response");
  });

  it("should call verbose callback when provided", async () => {
    const params = makeParams();
    const client = makeClient();
    const verbose = vi.fn();

    await new MergeAgent(client).run(params, verbose);

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
    expect(calls.some((c) => c.includes("Decision"))).toBe(true);
  });

  it("should handle response with mixed part types", async () => {
    const decision = makeDecision();
    const params = makeParams();
    const client = makeClient({
      responseParts: [
        { type: "image" },
        { type: "text", text: JSON.stringify(decision) },
        { type: "tool_use" },
      ],
    });

    const result = await new MergeAgent(client).run(params);

    expect(result.action).toBe("merge");
  });

  it("should throw AuthExpiredError when createResult.error indicates auth failure", async () => {
    const params = makeParams();
    const client = makeClient({
      createResult: { data: undefined, error: { status: 401, message: "Unauthorized" } },
    });

    await expect(
      new MergeAgent(client).run(params),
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
      new MergeAgent(client).run(params),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should include existing content in the prompt sent to the LLM", async () => {
    const params = makeParams({
      existingContent: "# Old Docs\n\nLegacy content here.",
    });
    const client = makeClient();

    await new MergeAgent(client).run(params);

    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    const promptText = call.body.parts[0].text;
    expect(promptText).toContain("# Old Docs");
    expect(promptText).toContain("Legacy content here.");
  });

  it("should include generated content in the prompt sent to the LLM", async () => {
    const params = makeParams({
      generatedContent: "# New Docs\n\nFresh content here.",
    });
    const client = makeClient();

    await new MergeAgent(client).run(params);

    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    const promptText = call.body.parts[0].text;
    expect(promptText).toContain("# New Docs");
    expect(promptText).toContain("Fresh content here.");
  });
});
