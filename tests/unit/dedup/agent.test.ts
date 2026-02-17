import { describe, it, expect, afterEach, vi } from "vitest";
import type { DuplicateCluster } from "../../../src/dedup.js";
import type { DocumentationPage } from "../../../src/types.js";
import type { SessionClient } from "../../../src/session.js";
import { DeduplicationAgent } from "../../../src/agents/deduplication-agent.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { readFile, rm, mkdir } from "node:fs/promises";
import { cleanupTempDirs } from "./_helpers.js";

afterEach(cleanupTempDirs);

describe("dedup", () => {
  // ── DeduplicationAgent.buildPrompt ──────────────────────────────────────────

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

    it("should include all affected pages' content", () => {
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
  });

  // ── DeduplicationAgent.parseResponse ────────────────────────────────────────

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
      const result = DeduplicationAgent.parseResponse("Just some random text without delimiters.");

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
  });

  // ── DeduplicationAgent.run ─────────────────────────────────────────────

  describe("DeduplicationAgent.run", () => {
    /** Tracked temp directories for cleanup. */
    const consolidateTempDirs: string[] = [];

    afterEach(async () => {
      for (const dir of consolidateTempDirs) {
        try {
          await rm(dir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
      consolidateTempDirs.length = 0;
    });

    /** Creates a unique temp dir for test output. */
    function makeOutputDir(): string {
      const dir = join(
        tmpdir(),
        `hemline-test-output-${randomBytes(8).toString("hex")}`,
      );
      consolidateTempDirs.push(dir);
      return dir;
    }

    /** Helper to create a minimal DocumentationPage. */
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

    /** Creates a mock SessionClient. */
    function mockClient(
      responseText: string,
    ): SessionClient {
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

    it("should return pages unchanged when duplicates array is empty", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Overview\n\nContent A.\n", "page-a.md"),
      ];
      const client = mockClient("");

      const result = await new DeduplicationAgent(client).run(
        pages,
        [],
        outputDir,
      );

      expect(result).toEqual(pages);
      expect(client.session.create).not.toHaveBeenCalled();
    });

    it("should create a session for each duplicate cluster", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nThe UserService handles auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nThe UserService handles auth.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "UserService",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "The UserService handles auth." },
            { pageId: "page-b", sectionId: "auth", content: "The UserService handles auth." },
          ],
        },
      ];

      const client = mockClient(
        "---PAGE: page-b---\n## Auth\n\n[See: UserService](page-a.md#auth)\n",
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      expect(client.session.create).toHaveBeenCalledTimes(1);
      expect(client.session.create).toHaveBeenCalledWith({
        body: { title: "hemline: dedup — UserService" },
      });
    });

    it("should send a prompt with the affected pages' content", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nLong detailed explanation of auth.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nShort auth.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Long detailed explanation of auth." },
            { pageId: "page-b", sectionId: "auth", content: "Short auth." },
          ],
        },
      ];

      const client = mockClient(
        "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n",
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      expect(client.session.prompt).toHaveBeenCalledTimes(1);
      const promptCall = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(promptCall.path.id).toBe("session-123");
      expect(promptCall.body.parts[0].text).toContain("page-b");
    });

    it("should select the canonical page based on longest section content", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const shortContent = "Short.";
      const longContent = "This is a much longer and more detailed explanation of the concept that should be the canonical version.";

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

      const promptCall = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(promptCall.body.parts[0].text).toContain("page-a");
    });

    it("should update page content with the LLM response", async () => {
      const outputDir = makeOutputDir();
      await mkdir(outputDir, { recursive: true });

      const pages = [
        makePage("page-a", "## Auth\n\nDetailed auth content.\n", "page-a.md"),
        makePage("page-b", "## Auth\n\nDetailed auth content.\n", "page-b.md"),
      ];

      const duplicates: DuplicateCluster[] = [
        {
          concept: "auth",
          sections: [
            { pageId: "page-a", sectionId: "auth", content: "Detailed auth content." },
            { pageId: "page-b", sectionId: "auth", content: "Detailed auth content." },
          ],
        },
      ];

      const rewrittenContent = "## Auth\n\n[See: auth](page-a.md#auth)";
      const client = mockClient(
        `---PAGE: page-b---\n${rewrittenContent}\n`,
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      expect(pages[1]!.content).toBe(rewrittenContent);
      expect(pages[0]!.content).toBe("## Auth\n\nDetailed auth content.\n");
    });

    it("should set status to 'deduped' on modified pages", async () => {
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

      expect(pages[1]!.status).toBe("deduped");
      expect(pages[0]!.status).toBe("generated");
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
      const client = mockClient(
        `---PAGE: page-b---\n${newContent}\n`,
      );

      await new DeduplicationAgent(client).run(pages, duplicates, outputDir);

      const filePath = join(outputDir, "page-b.md");
      const fileContent = await readFile(filePath, "utf-8");
      expect(fileContent).toBe(newContent);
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

    it("should continue gracefully when session creation fails", async () => {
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

    it("should continue gracefully when prompt fails", async () => {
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

      const result = await new DeduplicationAgent(client).run(
        pages,
        duplicates,
        outputDir,
      );

      expect(pages[1]!.content).toBe("## Auth\n\nShort auth.\n");
      expect(pages[1]!.status).toBe("generated");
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
          prompt: vi.fn()
            .mockResolvedValueOnce({
              data: {
                info: { role: "assistant" },
                parts: [{ type: "text", text: "---PAGE: page-b---\n## Auth\n\n[See: auth](page-a.md#auth)\n" }],
              },
              error: undefined,
            })
            .mockResolvedValueOnce({
              data: {
                info: { role: "assistant" },
                parts: [{ type: "text", text: "---PAGE: page-c---\n## Config\n\n[See: config](page-a.md#config)\n" }],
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
      const client = mockClient(
        `---PAGE: page-b---\n${newContent}\n`,
      );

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
        makePage("page-c", "## Other\n\nUnrelated content.\n", "page-c.md"),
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
      expect(result[0]!.topicId).toBe("page-a");
      expect(result[1]!.topicId).toBe("page-b");
      expect(result[2]!.topicId).toBe("page-c");
    });
  });
});
