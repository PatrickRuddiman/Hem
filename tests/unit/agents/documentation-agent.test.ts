import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DocumentationAgent } from "../../../src/agents/documentation-agent.js";
import type { SessionClient } from "../../../src/session.js";
import type {
  PlannedTopic,
  GenerationContext,
  FileGroup,
  FileInfo,
} from "../../../src/types.js";
import { writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

/*
 * Tests for src/agents/documentation-agent.ts
 *
 * Covers:
 *   - readGroupFiles: reading file contents with error fallback
 *   - buildPrompt: prompt construction from topic, context, and file contents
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

function makeContext(overrides?: Partial<GenerationContext>): GenerationContext {
  return {
    projectName: overrides?.projectName ?? "my-project",
    allGroups: overrides?.allGroups ?? [
      { id: "test-topic", label: "Authentication", files: ["auth.ts", "user.ts"] },
    ],
    completedPages: overrides?.completedPages ?? [],
    template: overrides?.template ?? "# {title}\n\n## Overview\n\n## Related Files\n\n## Detailed Explanation\n\n## Usage Examples\n\n## Cross-References",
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
                  text: "# Authentication\n\n## Overview\n\nAuth overview.\n\n## Related Files\n\n- `auth.ts` — Auth module\n\n## Detailed Explanation\n\nDetails here.\n\n## Usage Examples\n\n```ts\nimport { auth } from './auth';\n```\n\n## Cross-References\n\n[User](./user.md) — User management",
                },
              ],
            },
            error: undefined,
          }),
      messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
    },
  };
}

// ── readGroupFiles ──────────────────────────────────────────────────────

describe("DocumentationAgent.readGroupFiles", () => {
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

  it("should read file contents from disk", async () => {
    const dir = join(tmpdir(), `hemline-test-docagent-${randomBytes(8).toString("hex")}`);
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    const filePath = join(dir, "auth.ts");
    await writeFile(filePath, "export function login() {}", "utf-8");

    const topic = makeTopic({
      group: makeGroup([makeFile("auth.ts", filePath)]),
    });

    const results = await DocumentationAgent.readGroupFiles(topic);

    expect(results).toHaveLength(1);
    expect(results[0]!.path).toBe("auth.ts");
    expect(results[0]!.content).toBe("export function login() {}");
  });

  it("should return error placeholder for unreadable files", async () => {
    const topic = makeTopic({
      group: makeGroup([makeFile("nonexistent.ts", "/nonexistent/path/file.ts")]),
    });

    const results = await DocumentationAgent.readGroupFiles(topic);

    expect(results).toHaveLength(1);
    expect(results[0]!.path).toBe("nonexistent.ts");
    expect(results[0]!.content).toBe("[Error: unable to read file]");
  });

  it("should read multiple files", async () => {
    const dir = join(tmpdir(), `hemline-test-docagent-${randomBytes(8).toString("hex")}`);
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    const file1 = join(dir, "a.ts");
    const file2 = join(dir, "b.ts");
    await writeFile(file1, "const a = 1;", "utf-8");
    await writeFile(file2, "const b = 2;", "utf-8");

    const topic = makeTopic({
      group: makeGroup([
        makeFile("a.ts", file1),
        makeFile("b.ts", file2),
      ]),
    });

    const results = await DocumentationAgent.readGroupFiles(topic);

    expect(results).toHaveLength(2);
    expect(results[0]!.content).toBe("const a = 1;");
    expect(results[1]!.content).toBe("const b = 2;");
  });

  it("should handle mix of readable and unreadable files", async () => {
    const dir = join(tmpdir(), `hemline-test-docagent-${randomBytes(8).toString("hex")}`);
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    const goodFile = join(dir, "good.ts");
    await writeFile(goodFile, "good content", "utf-8");

    const topic = makeTopic({
      group: makeGroup([
        makeFile("good.ts", goodFile),
        makeFile("bad.ts", "/nonexistent/bad.ts"),
      ]),
    });

    const results = await DocumentationAgent.readGroupFiles(topic);

    expect(results).toHaveLength(2);
    expect(results[0]!.content).toBe("good content");
    expect(results[1]!.content).toBe("[Error: unable to read file]");
  });
});

// ── buildPrompt ─────────────────────────────────────────────────────────

describe("DocumentationAgent.buildPrompt", () => {
  it("should include project name in the prompt", () => {
    const topic = makeTopic();
    const context = makeContext({ projectName: "hemline" });
    const files = [{ path: "auth.ts", content: "code here" }];

    const prompt = DocumentationAgent.buildPrompt(topic, context, files);

    expect(prompt).toContain("hemline");
  });

  it("should include topic title", () => {
    const topic = makeTopic({ title: "User Management" });
    const context = makeContext();
    const files = [{ path: "user.ts", content: "code" }];

    const prompt = DocumentationAgent.buildPrompt(topic, context, files);

    expect(prompt).toContain("User Management");
  });

  it("should include the template", () => {
    const topic = makeTopic();
    const context = makeContext({ template: "# CUSTOM TEMPLATE\n## Section" });
    const files = [{ path: "f.ts", content: "c" }];

    const prompt = DocumentationAgent.buildPrompt(topic, context, files);

    expect(prompt).toContain("# CUSTOM TEMPLATE");
    expect(prompt).toContain("## Section");
  });

  it("should include file contents", () => {
    const topic = makeTopic();
    const context = makeContext();
    const files = [
      { path: "auth.ts", content: "export function login() { return true; }" },
      { path: "user.ts", content: "export class User {}" },
    ];

    const prompt = DocumentationAgent.buildPrompt(topic, context, files);

    expect(prompt).toContain("auth.ts");
    expect(prompt).toContain("export function login() { return true; }");
    expect(prompt).toContain("user.ts");
    expect(prompt).toContain("export class User {}");
  });

  it("should include cross-reference groups when multiple groups exist", () => {
    const topic = makeTopic({ id: "auth-topic" });
    const context = makeContext({
      allGroups: [
        { id: "auth-topic", label: "Auth", files: ["auth.ts"] },
        { id: "user-topic", label: "User", files: ["user.ts", "profile.ts"] },
      ],
    });
    const files = [{ path: "auth.ts", content: "code" }];

    const prompt = DocumentationAgent.buildPrompt(topic, context, files);

    expect(prompt).toContain("Other Documentation Groups");
    expect(prompt).toContain("User");
    expect(prompt).toContain("user.ts, profile.ts");
    // Should not include the current group
    expect(prompt).not.toContain("**Auth**");
  });

  it("should omit cross-reference section when only one group exists", () => {
    const topic = makeTopic();
    const context = makeContext({
      allGroups: [{ id: "test-topic", label: "Auth", files: ["auth.ts"] }],
    });
    const files = [{ path: "auth.ts", content: "code" }];

    const prompt = DocumentationAgent.buildPrompt(topic, context, files);

    expect(prompt).not.toContain("Other Documentation Groups");
  });

  it("should include completed pages when available", () => {
    const topic = makeTopic();
    const context = makeContext({
      completedPages: [
        { id: "user", title: "User Management", path: "features/user.md" },
      ],
    });
    const files = [{ path: "auth.ts", content: "code" }];

    const prompt = DocumentationAgent.buildPrompt(topic, context, files);

    expect(prompt).toContain("Already Completed Pages");
    expect(prompt).toContain("User Management");
    expect(prompt).toContain("features/user.md");
  });

  it("should omit completed pages section when none exist", () => {
    const topic = makeTopic();
    const context = makeContext({ completedPages: [] });
    const files = [{ path: "auth.ts", content: "code" }];

    const prompt = DocumentationAgent.buildPrompt(topic, context, files);

    expect(prompt).not.toContain("Already Completed Pages");
  });

  it("should include output path in instructions", () => {
    const topic = makeTopic({ outputPath: "modules/auth.md" });
    const context = makeContext();
    const files = [{ path: "auth.ts", content: "code" }];

    const prompt = DocumentationAgent.buildPrompt(topic, context, files);

    expect(prompt).toContain("modules/auth.md");
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("DocumentationAgent.run", () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    vi.restoreAllMocks();
  });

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

  function makeTopicWithRealFiles(dir: string): PlannedTopic {
    const filePath = join(dir, "auth.ts");
    return makeTopic({
      group: makeGroup([makeFile("auth.ts", filePath)]),
    });
  }

  async function setupTempDir(): Promise<string> {
    const dir = join(tmpdir(), `hemline-test-docagent-run-${randomBytes(8).toString("hex")}`);
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "auth.ts"), "export function login() {}", "utf-8");
    return dir;
  }

  it("should create a session with the topic title", async () => {
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
    const client = makeClient();

    await new DocumentationAgent(client).run(topic, makeContext());

    expect(client.session.create).toHaveBeenCalledWith({
      body: { title: "hemline: doc — Authentication" },
    });
  });

  it("should send a prompt to the session", async () => {
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
    const client = makeClient();

    await new DocumentationAgent(client).run(topic, makeContext());

    expect(client.session.prompt).toHaveBeenCalledTimes(1);
    const call = (client.session.prompt as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.path.id).toBe("session-123");
    expect(call.body.parts[0].text).toContain("Authentication");
  });

  it("should return a DocumentationPage with correct fields", async () => {
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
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
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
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
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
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
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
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
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
    const client = makeClient({
      createResult: { data: undefined, error: "API error" },
    });

    await expect(
      new DocumentationAgent(client).run(topic, makeContext()),
    ).rejects.toThrow("Failed to create session");
  });

  it("should throw when session creation throws", async () => {
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
    const client = makeClient({
      createError: new Error("Network failure"),
    });

    await expect(
      new DocumentationAgent(client).run(topic, makeContext()),
    ).rejects.toThrow("Network failure");
  });

  it("should throw when prompt fails", async () => {
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
    const client = makeClient({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new DocumentationAgent(client).run(topic, makeContext()),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should throw on empty response", async () => {
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
    const client = makeClient({
      responseParts: [{ type: "text", text: "" }],
    });

    await expect(
      new DocumentationAgent(client).run(topic, makeContext()),
    ).rejects.toThrow("Empty response");
  });

  it("should call verbose callback when provided", async () => {
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
    const client = makeClient();
    const verbose = vi.fn();

    await new DocumentationAgent(client).run(topic, makeContext(), verbose);

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Read"))).toBe(true);
    expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
  });

  it("should handle response with non-text parts gracefully", async () => {
    const dir = await setupTempDir();
    const topic = makeTopicWithRealFiles(dir);
    const client = makeClient({
      responseParts: [
        { type: "image", text: undefined },
        { type: "text", text: "# Auth\n\n## Overview\n\nReal content here." },
      ],
    });

    const page = await new DocumentationAgent(client).run(topic, makeContext());

    expect(page.content).toContain("Real content here.");
  });
});
