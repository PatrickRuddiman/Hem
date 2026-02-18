import { describe, it, expect, vi, afterEach } from "vitest";
import { DeduplicationAgent } from "../../../src/agents/deduplication-agent.js";
import type { SessionClient } from "../../../src/session.js";
import type { DocumentationPage } from "../../../src/types.js";
import type { DuplicateCluster } from "../../../src/dedup.js";
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { AuthExpiredError } from "../../../src/auth.js";

/*
 * Tests for src/agents/deduplication-agent.ts
 *
 * Covers:
 *   - buildPrompt: prompt construction for dedup consolidation
 *   - parseResponse: parsing LLM responses with ---PAGE--- delimiters
 *   - run(): full pipeline with mock client
 *     - canonical page selection, content rewriting, file writing,
 *       cross-reference injection, error handling, AuthExpiredError propagation
 *
 * Note: Some DeduplicationAgent tests also exist in dedup.test.ts.
 * This file provides more isolated, focused coverage of the agent class.
 */

// ── Helpers ──────────────────────────────────────────────────────────────

/** Tracked temp directories for cleanup. */
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs) {
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
  tempDirs.length = 0;
});

function makeOutputDir(): string {
  const dir = join(
    tmpdir(),
    `hemline-test-dedup-agent-${randomBytes(8).toString("hex")}`,
  );
  tempDirs.push(dir);
  return dir;
}

function makePage(
  topicId: string,
  content: string,
  outputPath = "test.md",
): DocumentationPage {
  return {
    topicId,
    title: `Page ${topicId}`,
    content,
    outputPath,
    sections: [],
    relatedFiles: [],
    crossReferences: [],
    status: "generated",
    error: undefined,
  };
}

function mockClient(responseText: string): SessionClient {
  return {
    session: {
      create: vi.fn().mockResolvedValue({
        data: { id: "session-123" },
        error: undefined,
      }),
      prompt: vi.fn().mockResolvedValue({
        data: {
          info: { role: "assistant" },
          parts: [{ type: "text", text: responseText }],
        },
        error: undefined,
      }),
      messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
    },
  };
}

// ── buildPrompt ─────────────────────────────────────────────────────────

describe("DeduplicationAgent.buildPrompt", () => {
  it("should include concept name in the prompt", () => {
    const pagesContent = new Map([
      ["page-b", { content: "## Overview\n\nSome content.", outputPath: "features/page-b.md" }],
    ]);

    const prompt = DeduplicationAgent.buildPrompt(
      "UserService",
      "page-a",
      "features/page-a.md",
      "auth",
      pagesContent,
    );

    expect(prompt).toContain("UserService");
  });

  it("should include canonical page reference", () => {
    const pagesContent = new Map([
      ["page-b", { content: "content", outputPath: "features/page-b.md" }],
    ]);

    const prompt = DeduplicationAgent.buildPrompt(
      "UserService",
      "page-a",
      "features/page-a.md",
      "auth",
      pagesContent,
    );

    expect(prompt).toContain("page-a");
    expect(prompt).toContain("features/page-a.md");
    expect(prompt).toContain("#auth");
  });

  it("should include cross-reference link format", () => {
    const pagesContent = new Map([
      ["page-b", { content: "content", outputPath: "features/page-b.md" }],
    ]);

    const prompt = DeduplicationAgent.buildPrompt(
      "UserService",
      "page-a",
      "features/page-a.md",
      "auth",
      pagesContent,
    );

    expect(prompt).toContain("[See: UserService](features/page-a.md#auth)");
  });

  it("should include all affected pages content", () => {
    const pagesContent = new Map([
      ["page-b", { content: "Page B content here.", outputPath: "features/page-b.md" }],
      ["page-c", { content: "Page C content here.", outputPath: "features/page-c.md" }],
    ]);

    const prompt = DeduplicationAgent.buildPrompt(
      "AuthState",
      "page-a",
      "features/page-a.md",
      "overview",
      pagesContent,
    );

    expect(prompt).toContain("Page B content here.");
    expect(prompt).toContain("Page C content here.");
    expect(prompt).toContain("page-b");
    expect(prompt).toContain("page-c");
  });

  it("should include output format instructions with ---PAGE--- delimiters", () => {
    const pagesContent = new Map([
      ["page-b", { content: "content", outputPath: "test.md" }],
    ]);

    const prompt = DeduplicationAgent.buildPrompt(
      "concept",
      "page-a",
      "path.md",
      "section",
      pagesContent,
    );

    expect(prompt).toContain("---PAGE:");
  });

  it("should include page output paths", () => {
    const pagesContent = new Map([
      ["page-b", { content: "content", outputPath: "modules/page-b.md" }],
    ]);

    const prompt = DeduplicationAgent.buildPrompt(
      "Config",
      "page-a",
      "modules/page-a.md",
      "config",
      pagesContent,
    );

    expect(prompt).toContain("modules/page-b.md");
  });
});

// ── parseResponse ───────────────────────────────────────────────────────

describe("DeduplicationAgent.parseResponse", () => {
  it("should parse a single page response", () => {
    const response = `---PAGE: page-b---
## Overview

Rewritten content for page-b with [See: UserService](features/page-a.md#auth).
`;
    const result = DeduplicationAgent.parseResponse(response);

    expect(result.size).toBe(1);
    expect(result.has("page-b")).toBe(true);
    expect(result.get("page-b")).toContain("Rewritten content for page-b");
  });

  it("should parse multiple page responses", () => {
    const response = `---PAGE: page-b---
Content for page B.
---PAGE: page-c---
Content for page C.
`;
    const result = DeduplicationAgent.parseResponse(response);

    expect(result.size).toBe(2);
    expect(result.get("page-b")).toContain("Content for page B.");
    expect(result.get("page-c")).toContain("Content for page C.");
  });

  it("should return empty map for empty response", () => {
    const result = DeduplicationAgent.parseResponse("");

    expect(result.size).toBe(0);
  });

  it("should return empty map when no delimiters found", () => {
    const result = DeduplicationAgent.parseResponse(
      "Just some random text without delimiters.",
    );

    expect(result.size).toBe(0);
  });

  it("should strip markdown fences from page content", () => {
    const response = `---PAGE: page-b---
\`\`\`markdown
## Overview

Clean content.
\`\`\`
`;
    const result = DeduplicationAgent.parseResponse(response);

    expect(result.has("page-b")).toBe(true);
    const content = result.get("page-b")!;
    expect(content).toContain("Clean content.");
    expect(content).not.toContain("```markdown");
  });

  it("should trim whitespace from parsed content", () => {
    const response = `---PAGE: page-b---

  Content with surrounding whitespace.

`;
    const result = DeduplicationAgent.parseResponse(response);

    expect(result.get("page-b")).toBe("Content with surrounding whitespace.");
  });

  it("should handle page IDs with dashes and numbers", () => {
    const response = `---PAGE: my-page-123---
Content for my-page-123.
`;
    const result = DeduplicationAgent.parseResponse(response);

    expect(result.has("my-page-123")).toBe(true);
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("DeduplicationAgent.run", () => {
  it("should return pages unchanged when duplicates array is empty", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [makePage("page-a", "## Overview\n\nContent A.\n", "page-a.md")];
    const client = mockClient("");

    const result = await new DeduplicationAgent(client).run(pages, [], outputDir);

    expect(result).toEqual(pages);
    expect(client.session.create).not.toHaveBeenCalled();
  });

  it("should create a session with the cluster concept in the title", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "UserService",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client = mockClient(
      "---PAGE: page-b---\n## Auth\n\n[See: UserService](page-a.md#auth)\n",
    );

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    expect(client.session.create).toHaveBeenCalledWith({
      body: { title: "hemline: dedup — UserService" },
    });
  });

  it("should select canonical page by longest section content", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const shortContent = "Short.";
    const longContent =
      "This is a much longer and more detailed explanation that should be canonical.";

    const pages = [
      makePage("page-a", `## Auth\n\n${shortContent}\n`, "page-a.md"),
      makePage("page-b", `## Auth\n\n${longContent}\n`, "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: shortContent },
          { pageId: "page-b", sectionId: "auth", content: longContent },
        ],
      },
    ];

    const client = mockClient(
      "---PAGE: page-a---\n## Auth\n\n[See: auth](page-b.md#auth)\n",
    );

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    // Prompt should only rewrite page-a (the non-canonical, shorter page)
    const promptCall = (
      client.session.prompt as ReturnType<typeof vi.fn>
    ).mock.calls[0]![0];
    expect(promptCall.body.parts[0].text).toContain("page-a");
  });

  it("should pass agent: 'hemline-dedup' to session.prompt", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client = mockClient(
      "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n",
    );

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    const promptCall = (
      client.session.prompt as ReturnType<typeof vi.fn>
    ).mock.calls[0]![0];
    expect(promptCall.body.agent).toBe("hemline-dedup");
  });

  it("should update page content and set status to 'deduped'", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const newContent = "## Auth\n\n[See: auth](page-a.md#auth)";
    const client = mockClient(`---PAGE: page-b---\n${newContent}\n`);

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    expect(pages[1]!.content).toBe(newContent);
    expect(pages[1]!.status).toBe("deduped");
    expect(pages[0]!.status).toBe("generated"); // canonical unchanged
  });

  it("should write modified pages to disk", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const newContent = "## Auth\n\n[See: auth](page-a.md#auth)";
    const client = mockClient(`---PAGE: page-b---\n${newContent}\n`);

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    const filePath = join(outputDir, "page-b.md");
    const fileContent = await readFile(filePath, "utf-8");
    expect(fileContent).toBe(newContent);
  });

  it("should add CrossReference entries to modified pages", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "UserService",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client = mockClient(
      "---PAGE: page-b---\n## Auth\n\n[See: UserService](page-a.md#auth)\n",
    );

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    expect(pages[1]!.crossReferences).toHaveLength(1);
    expect(pages[1]!.crossReferences[0]).toEqual({
      fromPageId: "page-b",
      toPageId: "page-a",
      concept: "UserService",
      anchor: "#auth",
    });
  });

  it("should not add duplicate CrossReference entries", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    // Pre-add a cross-reference
    pages[1]!.crossReferences.push({
      fromPageId: "page-b",
      toPageId: "page-a",
      concept: "UserService",
      anchor: "#auth",
    });

    const duplicates: DuplicateCluster[] = [
      {
        concept: "UserService",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client = mockClient(
      "---PAGE: page-b---\n## Auth\n\n[See: UserService](page-a.md#auth)\n",
    );

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    expect(pages[1]!.crossReferences).toHaveLength(1);
  });

  it("should re-parse sections after updating content", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n\n## Other\n\nOther content.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client = mockClient(
      "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n\n## Other\n\nOther content.\n",
    );

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    expect(pages[1]!.sections).toHaveLength(2);
    expect(pages[1]!.sections[0]!.heading).toBe("Auth");
    expect(pages[1]!.sections[1]!.heading).toBe("Other");
  });

  it("should skip empty LLM responses for individual pages", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client = mockClient("---PAGE: page-b---\n\n");

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    expect(pages[1]!.content).toBe("## Auth\n\nShort auth.\n");
    expect(pages[1]!.status).toBe("generated");
  });

  it("should continue gracefully when session creation returns error", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client: SessionClient = {
      session: {
        create: vi.fn().mockResolvedValue({
          data: undefined,
          error: "Session creation failed",
        }),
        prompt: vi.fn(),
        messages: vi.fn(),
      },
    };

    const result = await new DeduplicationAgent(client).run(
      pages,
      duplicates,
      outputDir,
    );

    expect(result).toEqual(pages);
    expect(pages[1]!.content).toBe("## Auth\n\nShort auth.\n");
    expect(client.session.prompt).not.toHaveBeenCalled();
  });

  it("should continue gracefully when session creation throws", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client: SessionClient = {
      session: {
        create: vi.fn().mockRejectedValue(new Error("Network error")),
        prompt: vi.fn(),
        messages: vi.fn(),
      },
    };

    const result = await new DeduplicationAgent(client).run(
      pages,
      duplicates,
      outputDir,
    );

    expect(result).toEqual(pages);
    expect(client.session.prompt).not.toHaveBeenCalled();
  });

  it("should propagate AuthExpiredError from session creation throw", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client: SessionClient = {
      session: {
        create: vi.fn().mockRejectedValue(
          new AuthExpiredError("provider", "expired"),
        ),
        prompt: vi.fn(),
        messages: vi.fn(),
      },
    };

    await expect(
      new DeduplicationAgent(client).run(pages, duplicates, outputDir),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should propagate AuthExpiredError from prompt", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client: SessionClient = {
      session: {
        create: vi.fn().mockResolvedValue({
          data: { id: "session-123" },
          error: undefined,
        }),
        prompt: vi.fn().mockRejectedValue(
          new AuthExpiredError("provider", "expired"),
        ),
        messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
      },
    };

    await expect(
      new DeduplicationAgent(client).run(pages, duplicates, outputDir),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should continue gracefully when prompt throws non-auth error", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client: SessionClient = {
      session: {
        create: vi.fn().mockResolvedValue({
          data: { id: "session-123" },
          error: undefined,
        }),
        prompt: vi.fn().mockRejectedValue(new Error("Prompt failed")),
        messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
      },
    };

    const result = await new DeduplicationAgent(client).run(
      pages,
      duplicates,
      outputDir,
    );

    expect(result).toEqual(pages);
    expect(pages[1]!.content).toBe("## Auth\n\nShort auth.\n");
  });

  it("should handle multiple duplicate clusters", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nAuth details.\n\n## Config\n\nConfig details.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nAuth details.\n", "page-b.md"),
      makePage("page-c", "## Config\n\nConfig details.\n", "page-c.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Auth details." },
          { pageId: "page-b", sectionId: "auth", content: "Auth details." },
        ],
      },
      {
        concept: "config",
        sections: [
          { pageId: "page-a", sectionId: "config", content: "Config details." },
          { pageId: "page-c", sectionId: "config", content: "Config details." },
        ],
      },
    ];

    let callCount = 0;
    const client: SessionClient = {
      session: {
        create: vi.fn().mockImplementation(() => {
          callCount++;
          return Promise.resolve({
            data: { id: `session-${callCount}` },
            error: undefined,
          });
        }),
        prompt: vi
          .fn()
          .mockResolvedValueOnce({
            data: {
              info: { role: "assistant" },
              parts: [
                {
                  type: "text",
                  text: "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n",
                },
              ],
            },
            error: undefined,
          })
          .mockResolvedValueOnce({
            data: {
              info: { role: "assistant" },
              parts: [
                {
                  type: "text",
                  text: "---PAGE: page-c---\n## Config\n\n[See: config](page-a.md#config)\n",
                },
              ],
            },
            error: undefined,
          }),
        messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
      },
    };

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    expect(client.session.create).toHaveBeenCalledTimes(2);
    expect(pages[1]!.status).toBe("deduped");
    expect(pages[2]!.status).toBe("deduped");
  });

  it("should call verbose callback when provided", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client = mockClient(
      "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n",
    );
    const verbose = vi.fn();

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir, verbose);

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Processing cluster"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
    expect(calls.some((c) => c.includes("Done"))).toBe(true);
  });

  it("should write files to correct subdirectories", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "features/page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "features/page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const newContent = "## Auth\n\n[See: auth](features/page-a.md#auth)";
    const client = mockClient(`---PAGE: page-b---\n${newContent}\n`);

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

    const filePath = join(outputDir, "features", "page-b.md");
    const fileContent = await readFile(filePath, "utf-8");
    expect(fileContent).toBe(newContent);
  });

  it("should return all pages including unmodified ones", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
      makePage("page-c", "## Other\n\nUnrelated.\n", "page-c.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client = mockClient(
      "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n",
    );

    const result = await new DeduplicationAgent(client).run(
      pages,
      duplicates,
      outputDir,
    );

    expect(result).toHaveLength(3);
  });

  it("should skip cluster when canonicalSection page is not found in pageMap", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    // Cluster references page-a which is not in pages
    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client = mockClient("");

    const result = await new DeduplicationAgent(client).run(
      pages,
      duplicates,
      outputDir,
    );

    expect(result).toEqual(pages);
    expect(client.session.create).not.toHaveBeenCalled();
  });

  it("should propagate AuthExpiredError when session creation throws isAuthExpired error", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    // Throw a 401 error that isAuthExpired detects but is not an AuthExpiredError instance
    const client: SessionClient = {
      session: {
        create: vi.fn().mockRejectedValue({ status: 401, message: "Unauthorized" }),
        prompt: vi.fn(),
        messages: vi.fn(),
      },
    };

    await expect(
      new DeduplicationAgent(client).run(pages, duplicates, outputDir),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should propagate AuthExpiredError when createResult.error indicates auth failure", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client: SessionClient = {
      session: {
        create: vi.fn().mockResolvedValue({
          data: undefined,
          error: { status: 401, message: "Token expired" },
        }),
        prompt: vi.fn(),
        messages: vi.fn(),
      },
    };

    await expect(
      new DeduplicationAgent(client).run(pages, duplicates, outputDir),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should log verbose message when session creation returns non-auth error", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client: SessionClient = {
      session: {
        create: vi.fn().mockResolvedValue({
          data: undefined,
          error: "Server unavailable",
        }),
        prompt: vi.fn(),
        messages: vi.fn(),
      },
    };
    const verbose = vi.fn();

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir, verbose);

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Session creation failed"))).toBe(true);
  });

  it("should log verbose message when session creation throws non-auth error", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client: SessionClient = {
      session: {
        create: vi.fn().mockRejectedValue(new Error("Connection refused")),
        prompt: vi.fn(),
        messages: vi.fn(),
      },
    };
    const verbose = vi.fn();

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir, verbose);

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Session creation failed"))).toBe(true);
  });

  it("should log verbose message when prompt fails with non-auth error", async () => {
    const outputDir = makeOutputDir();
    await mkdir(outputDir, { recursive: true });

    const pages = [
      makePage("page-a", "## Auth\n\nDetailed auth.\n", "page-a.md"),
      makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
    ];

    const duplicates: DuplicateCluster[] = [
      {
        concept: "auth",
        sections: [
          { pageId: "page-a", sectionId: "auth", content: "Detailed auth." },
          { pageId: "page-b", sectionId: "auth", content: "Short auth." },
        ],
      },
    ];

    const client: SessionClient = {
      session: {
        create: vi.fn().mockResolvedValue({
          data: { id: "session-123" },
          error: undefined,
        }),
        prompt: vi.fn().mockRejectedValue(new Error("Rate limited")),
        messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
      },
    };
    const verbose = vi.fn();

    await new DeduplicationAgent(client).run(pages, duplicates, outputDir, verbose);

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Prompt failed"))).toBe(true);
  });
});
