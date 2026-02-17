import { describe, it, expect, vi } from "vitest";
import { ArchitectureAgent } from "../../../src/agents/architecture-agent.js";
import type { SessionClient } from "../../../src/session.js";
import type {
  DocumentationPlan,
  DocumentationPage,
  HierarchyNode,
  PlannedTopic,
  FileGroup,
  FileInfo,
} from "../../../src/types.js";
import { AuthExpiredError } from "../../../src/auth.js";

/*
 * Tests for src/agents/architecture-agent.ts
 *
 * Covers:
 *   - renderHierarchy: plain-text tree rendering from HierarchyNode
 *   - extractMarkdown: markdown extraction from response parts
 *   - buildPrompt: prompt construction from plan and pages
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

function makeGroup(id: string, label: string, files: string[]): FileGroup {
  return {
    id,
    label,
    type: "vertical",
    files: files.map((f) => makeFile(f)),
    directory: "src",
  };
}

function makeTopic(
  id: string,
  title: string,
  group: FileGroup,
  outputPath: string,
): PlannedTopic {
  return {
    id,
    title,
    group,
    outputPath,
    level: "module",
    dependsOn: [],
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

function makePlan(overrides?: Partial<DocumentationPlan>): DocumentationPlan {
  const group1 = makeGroup("auth-group", "Auth", ["auth.ts"]);
  const group2 = makeGroup("user-group", "User", ["user.ts"]);
  return {
    title: overrides?.title ?? "My Project",
    groups: overrides?.groups ?? [
      makeTopic("auth", "Authentication", group1, "features/auth.md"),
      makeTopic("user", "User Management", group2, "features/user.md"),
    ],
    hierarchy: overrides?.hierarchy ?? makeHierarchy({
      children: [
        makeHierarchy({ id: "auth", label: "Authentication", outputPath: "features/auth.md" }),
        makeHierarchy({ id: "user", label: "User Management", outputPath: "features/user.md" }),
      ],
    }),
    totalFiles: overrides?.totalFiles ?? 2,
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
                  text: "# My Project — Architecture Overview\n\n## System Overview\n\nOverview content.\n\n## Key Components\n\nComponents here.",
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

// ── buildPrompt ─────────────────────────────────────────────────────────

describe("ArchitectureAgent.buildPrompt", () => {
  it("should include the project title", () => {
    const plan = makePlan({ title: "hemline" });
    const pages: DocumentationPage[] = [];

    const prompt = ArchitectureAgent.buildPrompt(plan, pages);

    expect(prompt).toContain("hemline");
  });

  it("should include file groups with labels and file paths", () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];

    const prompt = ArchitectureAgent.buildPrompt(plan, pages);

    expect(prompt).toContain("Authentication");
    expect(prompt).toContain("auth.ts");
    expect(prompt).toContain("User Management");
    expect(prompt).toContain("user.ts");
  });

  it("should include the hierarchy tree", () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];

    const prompt = ArchitectureAgent.buildPrompt(plan, pages);

    expect(prompt).toContain("Documentation Hierarchy");
    expect(prompt).toContain("features/auth.md");
    expect(prompt).toContain("features/user.md");
  });

  it("should include page summaries for successful pages", () => {
    const plan = makePlan();
    const pages = [
      makePage("auth", "Authentication module handles login, logout, and token refresh flows.", "features/auth.md"),
    ];

    const prompt = ArchitectureAgent.buildPrompt(plan, pages);

    expect(prompt).toContain("Generated Page Summaries");
    expect(prompt).toContain("Authentication module handles login");
  });

  it("should truncate page summaries to 200 chars", () => {
    const plan = makePlan();
    const longContent = "A".repeat(300);
    const pages = [makePage("auth", longContent, "features/auth.md")];

    const prompt = ArchitectureAgent.buildPrompt(plan, pages);

    // Summary should be the first 200 chars + "..."
    expect(prompt).toContain("A".repeat(200) + "...");
    expect(prompt).not.toContain("A".repeat(201));
  });

  it("should exclude failed pages from summaries", () => {
    const plan = makePlan();
    const pages = [
      makePage("auth", "Good content.", "features/auth.md", "generated"),
      makePage("user", "Failed content.", "features/user.md", "failed"),
    ];

    const prompt = ArchitectureAgent.buildPrompt(plan, pages);

    expect(prompt).toContain("Good content.");
    expect(prompt).not.toContain("Failed content.");
  });

  it("should exclude empty pages from summaries", () => {
    const plan = makePlan();
    const pages = [
      makePage("auth", "Good content.", "features/auth.md"),
      makePage("user", "", "features/user.md"),
    ];

    const prompt = ArchitectureAgent.buildPrompt(plan, pages);

    expect(prompt).toContain("Good content.");
  });

  it("should omit page summaries section when no successful pages", () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];

    const prompt = ArchitectureAgent.buildPrompt(plan, pages);

    expect(prompt).not.toContain("Generated Page Summaries");
  });

  it("should include instructions for architecture document structure", () => {
    const plan = makePlan({ title: "hemline" });
    const pages: DocumentationPage[] = [];

    const prompt = ArchitectureAgent.buildPrompt(plan, pages);

    expect(prompt).toContain("System Overview");
    expect(prompt).toContain("Key Components");
    expect(prompt).toContain("Component Interactions");
    expect(prompt).toContain("Links to Detailed Documentation");
    expect(prompt).toContain("hemline — Architecture Overview");
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("ArchitectureAgent.run", () => {
  it("should create a session with the correct title", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient();

    await new ArchitectureAgent(client).run(plan, pages);

    expect(client.session.create).toHaveBeenCalledWith({
      body: { title: "hemline: architecture overview" },
    });
  });

  it("should send a prompt to the session", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient();

    await new ArchitectureAgent(client).run(plan, pages);

    expect(client.session.prompt).toHaveBeenCalledTimes(1);
    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.path.id).toBe("session-123");
    expect(call.body.parts[0].text).toContain("My Project");
  });

  it("should return the generated markdown content", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient({
      responseParts: [
        { type: "text", text: "# Architecture\n\n## System Overview\n\nOverview." },
      ],
    });

    const result = await new ArchitectureAgent(client).run(plan, pages);

    expect(result).toContain("# Architecture");
    expect(result).toContain("System Overview");
  });

  it("should strip markdown fences from response", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient({
      responseParts: [
        { type: "text", text: "```markdown\n# Architecture\n\nContent.\n```" },
      ],
    });

    const result = await new ArchitectureAgent(client).run(plan, pages);

    expect(result).toBe("# Architecture\n\nContent.");
    expect(result).not.toContain("```");
  });

  it("should throw when session creation fails with error", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient({
      createResult: { data: undefined, error: "API error" },
    });

    await expect(
      new ArchitectureAgent(client).run(plan, pages),
    ).rejects.toThrow("Failed to create session for architecture overview");
  });

  it("should throw when session creation throws", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient({
      createError: new Error("Network failure"),
    });

    await expect(
      new ArchitectureAgent(client).run(plan, pages),
    ).rejects.toThrow("Network failure");
  });

  it("should propagate AuthExpiredError from session creation throw", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient({
      createError: new AuthExpiredError("provider", "expired"),
    });

    await expect(
      new ArchitectureAgent(client).run(plan, pages),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw when prompt fails", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new ArchitectureAgent(client).run(plan, pages),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should throw on empty response", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient({
      responseParts: [{ type: "text", text: "" }],
    });

    await expect(
      new ArchitectureAgent(client).run(plan, pages),
    ).rejects.toThrow("Empty response");
  });

  it("should call verbose callback when provided", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient();
    const verbose = vi.fn();

    await new ArchitectureAgent(client).run(plan, pages, verbose);

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
    expect(calls.some((c) => c.includes("Response"))).toBe(true);
  });

  it("should handle response with mixed part types", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient({
      responseParts: [
        { type: "image" },
        { type: "text", text: "# Real Architecture" },
        { type: "tool_use" },
      ],
    });

    const result = await new ArchitectureAgent(client).run(plan, pages);

    expect(result).toBe("# Real Architecture");
  });

  it("should throw AuthExpiredError when createResult.error indicates auth failure", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client = makeClient({
      createResult: { data: undefined, error: { status: 401, message: "Unauthorized" } },
    });

    await expect(
      new ArchitectureAgent(client).run(plan, pages),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw AuthExpiredError when session creation throws isAuthExpired error", async () => {
    const plan = makePlan();
    const pages: DocumentationPage[] = [];
    const client: SessionClient = {
      session: {
        create: vi.fn().mockRejectedValue({ status: 403, message: "Forbidden" }),
        prompt: vi.fn(),
        messages: vi.fn(),
      },
    };

    await expect(
      new ArchitectureAgent(client).run(plan, pages),
    ).rejects.toThrow(AuthExpiredError);
  });
});
