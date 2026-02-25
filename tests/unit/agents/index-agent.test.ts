import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  IndexAgent,
  INDEX_CHUNK_THRESHOLD,
  type IndexPromptParams,
  type IndexChunkSummary,
} from "../../../src/agents/index-agent.js";
import type { ArchGroupSummary } from "../../../src/agents/architecture-agent.js";
import type { SessionClient, MessagePart, SessionTracker } from "../../../src/session.js";
import { promptAndWait } from "../../../src/session.js";
import type {
  ExplorationFindings,
} from "../../../src/types.js";

/** Trivial mock tracker — promptAndWait is mocked at module level so this is never called. */
const mockTracker: SessionTracker = { track: vi.fn().mockResolvedValue("done"), stop: vi.fn() };

// Mock promptAndWait so agent tests don't go through real polling
vi.mock("../../../src/session.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/session.js")>();
  return {
    ...actual,
    promptAndWait: vi.fn().mockResolvedValue([
      { type: "text", text: "Index page complete." },
    ] as MessagePart[]),
  };
});

/*
 * Tests for src/agents/index-agent.ts
 *
 * Covers:
 *   - buildPrompt: prompt construction from IndexPromptParams
 *   - run(): full pipeline with mock client, error handling
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeFindings(overrides?: Partial<ExplorationFindings>): ExplorationFindings {
  return {
    groupId: overrides?.groupId ?? "auth-group",
    summary: overrides?.summary ?? "Authentication module with OAuth2 and JWT support.",
    questions: overrides?.questions ?? [],
    integrations: overrides?.integrations ?? [],
    complexitySignals: overrides?.complexitySignals ?? [],
    crossGroupDependencies: overrides?.crossGroupDependencies ?? [],
    styleGuides: overrides?.styleGuides ?? [],
  };
}

function makeGroupSummary(overrides?: Partial<ArchGroupSummary>): ArchGroupSummary {
  return {
    id: overrides?.id ?? "auth-group",
    label: overrides?.label ?? "Authentication",
    files: overrides?.files ?? ["src/auth.ts", "src/auth/provider.ts"],
  };
}

function makeParams(overrides?: Partial<IndexPromptParams>): IndexPromptParams {
  return {
    projectName: overrides?.projectName ?? "My Project",
    destinationPath: overrides?.destinationPath ?? "/home/user/project/docs",
    allFindings: overrides?.allFindings ?? [makeFindings()],
    allGroupSummaries: overrides?.allGroupSummaries ?? [
      makeGroupSummary(),
      makeGroupSummary({
        id: "user-group",
        label: "User Management",
        files: ["src/user.ts"],
      }),
    ],
    allDocFiles: overrides?.allDocFiles ?? ["architecture.md", "auth/login.md"],
  };
}

function makeClient(overrides?: {
  createResult?: { data?: { id: string }; error?: unknown };
  responseParts?: Array<{ type: string; text?: string }>;
  promptError?: unknown;
  createError?: unknown;
}): SessionClient {
  const sessionId = overrides?.createResult?.data?.id ?? "session-456";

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
      { type: "text", text: "Index page complete." },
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

// ── buildPrompt ─────────────────────────────────────────────────────────

describe("IndexAgent.buildPrompt", () => {
  it("should include the project name in the H1 title instruction", () => {
    const params = makeParams({ projectName: "Hem" });

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("# Hem Documentation");
  });

  it("should include destination path", () => {
    const params = makeParams({ destinationPath: "/project/docs" });

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("## Destination");
    expect(prompt).toContain("/project/docs/index.md");
  });

  it("should include the <!-- TOC --> placeholder instruction", () => {
    const params = makeParams();

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("## Table of contents placeholder");
    expect(prompt).toContain("<!-- TOC -->");
    expect(prompt).toContain("auto-generated");
  });

  it("should include content guidelines for what to write", () => {
    const params = makeParams();

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("## What to include");
    expect(prompt).toContain("Project description");
    expect(prompt).toContain("Key concepts");
    expect(prompt).toContain("Reading guide");
  });

  it("should include quality standards", () => {
    const params = makeParams();

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("## Quality standards");
    expect(prompt).toContain("Google Markdown style guide");
    expect(prompt).toContain("No verbatim source code");
  });

  it("should include generated doc files for context", () => {
    const params = makeParams({
      allDocFiles: ["architecture.md", "features/auth.md"],
    });

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("## Generated documentation files");
    expect(prompt).toContain("architecture.md");
    expect(prompt).toContain("features/auth.md");
  });

  it("should omit generated doc files section when no files exist", () => {
    const params = makeParams({ allDocFiles: [] });

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).not.toContain("## Generated documentation files");
  });

  it("should include exploration findings", () => {
    const params = makeParams({
      allFindings: [makeFindings({ groupId: "test-group", summary: "Test summary" })],
    });

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("## Exploration findings");
    expect(prompt).toContain("### Group: test-group");
    expect(prompt).toContain("Test summary");
  });

  it("should show no-findings message when allFindings is empty", () => {
    const params = makeParams({ allFindings: [] });

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("No exploration findings available");
  });

  it("should include file group summaries", () => {
    const params = makeParams({
      allGroupSummaries: [
        makeGroupSummary({ id: "g1", label: "Controllers" }),
      ],
    });

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("## File groups in this project");
    expect(prompt).toContain("Controllers");
  });

  it("should include how-to-work instructions", () => {
    const params = makeParams();

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("## How to work");
    expect(prompt).toContain("Read generated docs");
    expect(prompt).toContain("Include the TOC placeholder");
  });

  it("should include completion instructions", () => {
    const params = makeParams();

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("## When you are done");
    expect(prompt).toContain("simply stop");
    expect(prompt).toContain("Do NOT return a JSON manifest");
  });

  it("should include instructions to write files via edit tool", () => {
    const params = makeParams();

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("write files directly using the edit tool");
    expect(prompt).toContain("Do NOT return Markdown content");
  });

  it("should include the system role description", () => {
    const params = makeParams();

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("documentation index page agent");
    expect(prompt).toContain("landing page");
  });

  it("should include architecture.md link instruction in reading guide", () => {
    const params = makeParams();

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("Architecture Overview](./architecture.md)");
  });
});

// ── chunkInputs ─────────────────────────────────────────────────────────

describe("IndexAgent.chunkInputs", () => {
  it("should return a single chunk when inputs are small", () => {
    const params = makeParams({
      allFindings: [makeFindings()],
      allGroupSummaries: [makeGroupSummary()],
    });

    const chunks = IndexAgent.chunkInputs(params);

    expect(chunks.length).toBe(1);
    expect(chunks[0]!.findings).toHaveLength(1);
    expect(chunks[0]!.summaries).toHaveLength(1);
  });

  it("should split into multiple chunks when inputs are large", () => {
    // Create many findings with long summaries to exceed the threshold
    const manyFindings = Array.from({ length: 50 }, (_, i) =>
      makeFindings({
        groupId: `group-${i}`,
        summary: "A".repeat(2000),
      }),
    );
    const manySummaries = Array.from({ length: 50 }, (_, i) =>
      makeGroupSummary({
        id: `group-${i}`,
        label: `Group ${i}`,
        files: Array.from({ length: 20 }, (_, j) => `src/file-${i}-${j}.ts`),
      }),
    );

    const params = makeParams({
      allFindings: manyFindings,
      allGroupSummaries: manySummaries,
    });

    const chunks = IndexAgent.chunkInputs(params);

    expect(chunks.length).toBeGreaterThan(1);

    // All findings and summaries should be distributed across chunks
    const totalFindings = chunks.reduce((sum, c) => sum + c.findings.length, 0);
    const totalSummaries = chunks.reduce((sum, c) => sum + c.summaries.length, 0);
    expect(totalFindings).toBe(50);
    expect(totalSummaries).toBe(50);
  });

  it("should not produce empty chunks", () => {
    const params = makeParams({
      allFindings: [makeFindings(), makeFindings({ groupId: "g2" })],
      allGroupSummaries: [makeGroupSummary()],
    });

    const chunks = IndexAgent.chunkInputs(params);

    for (const chunk of chunks) {
      expect(chunk.findings.length + chunk.summaries.length).toBeGreaterThan(0);
    }
  });
});

// ── buildChunkPrompt ────────────────────────────────────────────────────

describe("IndexAgent.buildChunkPrompt", () => {
  it("should include chunk number and total in the prompt", () => {
    const params = makeParams();
    const prompt = IndexAgent.buildChunkPrompt(
      params,
      [makeFindings()],
      [makeGroupSummary()],
      2,
      5,
    );

    expect(prompt).toContain("chunk 2");
    expect(prompt).toContain("5");
  });

  it("should instruct the agent NOT to write files", () => {
    const params = makeParams();
    const prompt = IndexAgent.buildChunkPrompt(
      params,
      [makeFindings()],
      [makeGroupSummary()],
      1,
      3,
    );

    expect(prompt).toContain("Do NOT write any files");
    expect(prompt).toContain("Do NOT use the edit tool");
  });

  it("should include the response format with JSON structure", () => {
    const params = makeParams();
    const prompt = IndexAgent.buildChunkPrompt(
      params,
      [makeFindings()],
      [makeGroupSummary()],
      1,
      1,
    );

    expect(prompt).toContain("narrative");
    expect(prompt).toContain("keyConcepts");
    expect(prompt).toContain("readingGuideEntries");
  });

  it("should include chunk findings and summaries", () => {
    const params = makeParams();
    const prompt = IndexAgent.buildChunkPrompt(
      params,
      [makeFindings({ groupId: "my-chunk-group" })],
      [makeGroupSummary({ id: "my-chunk-group", label: "Chunk Group" })],
      1,
      1,
    );

    expect(prompt).toContain("my-chunk-group");
    expect(prompt).toContain("Chunk Group");
  });

  it("should limit doc file listing to 20 entries", () => {
    const manyDocFiles = Array.from({ length: 30 }, (_, i) => `doc-${i}.md`);
    const params = makeParams({ allDocFiles: manyDocFiles });
    const prompt = IndexAgent.buildChunkPrompt(
      params,
      [makeFindings()],
      [makeGroupSummary()],
      1,
      1,
    );

    expect(prompt).toContain("doc-0.md");
    expect(prompt).toContain("doc-19.md");
    expect(prompt).not.toContain("doc-20.md");
    expect(prompt).toContain("and 10 more files");
  });
});

// ── buildSynthesisPrompt ────────────────────────────────────────────────

describe("IndexAgent.buildSynthesisPrompt", () => {
  it("should include chunk summaries in the synthesis prompt", () => {
    const params = makeParams();
    const summaries: IndexChunkSummary[] = [
      {
        narrative: "This chunk covers authentication.",
        keyConcepts: ["OAuth2", "JWT"],
        readingGuideEntries: ["Start with auth overview"],
      },
      {
        narrative: "This chunk covers the API layer.",
        keyConcepts: ["REST", "GraphQL"],
        readingGuideEntries: ["See API docs for endpoints"],
      },
    ];

    const prompt = IndexAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).toContain("Chunk 1");
    expect(prompt).toContain("Chunk 2");
    expect(prompt).toContain("This chunk covers authentication.");
    expect(prompt).toContain("OAuth2, JWT");
    expect(prompt).toContain("Start with auth overview");
    expect(prompt).toContain("This chunk covers the API layer.");
  });

  it("should include the TOC placeholder instruction", () => {
    const params = makeParams();
    const prompt = IndexAgent.buildSynthesisPrompt(params, []);

    expect(prompt).toContain("<!-- TOC -->");
  });

  it("should include instructions to write via edit tool", () => {
    const params = makeParams();
    const prompt = IndexAgent.buildSynthesisPrompt(params, []);

    expect(prompt).toContain("write files directly using the edit tool");
  });

  it("should include destination path", () => {
    const params = makeParams({ destinationPath: "/my/docs" });
    const prompt = IndexAgent.buildSynthesisPrompt(params, []);

    expect(prompt).toContain("/my/docs/index.md");
  });

  it("should include generated doc files for context", () => {
    const params = makeParams({ allDocFiles: ["arch.md", "features/login.md"] });
    const prompt = IndexAgent.buildSynthesisPrompt(params, []);

    expect(prompt).toContain("arch.md");
    expect(prompt).toContain("features/login.md");
  });

  it("should include quality standards", () => {
    const params = makeParams();
    const prompt = IndexAgent.buildSynthesisPrompt(params, []);

    expect(prompt).toContain("## Quality standards");
    expect(prompt).toContain("Google Markdown style guide");
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("IndexAgent.run", () => {
  beforeEach(() => {
    vi.mocked(promptAndWait).mockClear();
    // Restore default mock implementation
    vi.mocked(promptAndWait).mockResolvedValue([
      { type: "text", text: "Index page complete." },
    ] as MessagePart[]);
  });

  it("should create a session with the correct title", async () => {
    const params = makeParams();
    const client = makeClient();

    await new IndexAgent(client, mockTracker).run(params);

    expect(client.session.create).toHaveBeenCalledWith({
      body: { title: "Hem: index overview" },
    });
  });

  it("should send a prompt to the session with agent: hem-arch", async () => {
    const params = makeParams();
    const client = makeClient();

    await new IndexAgent(client, mockTracker).run(params);

    expect(promptAndWait).toHaveBeenCalledTimes(1);
    const [, sessionId, parts, options] = vi.mocked(promptAndWait).mock.calls[0]!;
    expect(sessionId).toBe("session-456");
    expect(parts[0].text).toContain("My Project");
    expect(options?.agent).toBe("hem-arch");
    expect(options?.label).toBe("index-overview");
  });

  it("should resolve successfully (void) with a text response", async () => {
    const params = makeParams();
    const client = makeClient({
      responseParts: [
        { type: "text", text: "Index page complete." },
      ],
    });

    const result = await new IndexAgent(client, mockTracker).run(params);

    expect(result).toBeUndefined();
  });

  it("should throw when prompt fails", async () => {
    const params = makeParams();
    const client = makeClient({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new IndexAgent(client, mockTracker).run(params),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should call verbose callback when provided", async () => {
    const params = makeParams();
    const client = makeClient();
    const verbose = vi.fn();

    await new IndexAgent(client, mockTracker).run(params, verbose);

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Full prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
    expect(calls.some((c) => c.includes("Agent completed"))).toBe(true);
  });

  it("should include exploration findings in the prompt sent to the LLM", async () => {
    const params = makeParams({
      allFindings: [makeFindings({ groupId: "test-group" })],
    });
    const client = makeClient();

    await new IndexAgent(client, mockTracker).run(params);

    const [, , parts] = vi.mocked(promptAndWait).mock.calls[0]!;
    const promptText = parts[0].text;
    expect(promptText).toContain("test-group");
  });

  it("should include group summaries in the prompt sent to the LLM", async () => {
    const params = makeParams({
      allGroupSummaries: [
        makeGroupSummary({ id: "g1", label: "Controllers" }),
      ],
    });
    const client = makeClient();

    await new IndexAgent(client, mockTracker).run(params);

    const [, , parts] = vi.mocked(promptAndWait).mock.calls[0]!;
    const promptText = parts[0].text;
    expect(promptText).toContain("Controllers");
  });
});

// ── run() — chunked mode ────────────────────────────────────────────────

describe("IndexAgent.run — chunked mode", () => {
  beforeEach(() => {
    vi.mocked(promptAndWait).mockClear();
    vi.mocked(promptAndWait).mockResolvedValue([
      { type: "text", text: '{"narrative":"test","keyConcepts":[],"readingGuideEntries":[]}' },
    ] as MessagePart[]);
  });

  it("should use single session when prompt is under threshold", async () => {
    const params = makeParams();
    const client = makeClient();

    await new IndexAgent(client, mockTracker).run(params);

    // Single session: one call to promptAndWait
    expect(promptAndWait).toHaveBeenCalledTimes(1);
    expect(client.session.create).toHaveBeenCalledTimes(1);
  });

  it("should use chunked mode when prompt exceeds threshold", async () => {
    // Create params that produce a prompt over INDEX_CHUNK_THRESHOLD
    const manyFindings = Array.from({ length: 50 }, (_, i) =>
      makeFindings({
        groupId: `group-${i}`,
        summary: "X".repeat(2000),
      }),
    );
    const manySummaries = Array.from({ length: 50 }, (_, i) =>
      makeGroupSummary({
        id: `group-${i}`,
        label: `Group ${i}`,
        files: Array.from({ length: 20 }, (_, j) => `src/file-${i}-${j}.ts`),
      }),
    );

    const params = makeParams({
      allFindings: manyFindings,
      allGroupSummaries: manySummaries,
    });

    // Verify the full prompt would exceed threshold
    const fullPrompt = IndexAgent.buildPrompt(params);
    expect(fullPrompt.length).toBeGreaterThan(INDEX_CHUNK_THRESHOLD);

    const client = makeClient();
    await new IndexAgent(client, mockTracker).run(params);

    // Should have created multiple sessions (chunks + synthesis)
    expect((client.session.create as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1);
    expect(vi.mocked(promptAndWait).mock.calls.length).toBeGreaterThan(1);
  });

  it("should handle invalid JSON from chunk responses gracefully", async () => {
    const manyFindings = Array.from({ length: 50 }, (_, i) =>
      makeFindings({
        groupId: `group-${i}`,
        summary: "X".repeat(2000),
      }),
    );
    const manySummaries = Array.from({ length: 50 }, (_, i) =>
      makeGroupSummary({
        id: `group-${i}`,
        label: `Group ${i}`,
        files: Array.from({ length: 20 }, (_, j) => `src/file-${i}-${j}.ts`),
      }),
    );

    const params = makeParams({
      allFindings: manyFindings,
      allGroupSummaries: manySummaries,
    });

    // Mock: chunk sessions return non-JSON, synthesis returns normal
    vi.mocked(promptAndWait).mockResolvedValue([
      { type: "text", text: "Not valid JSON at all" },
    ] as MessagePart[]);

    const client = makeClient();
    const verbose = vi.fn();

    // Should not throw — falls back gracefully
    await expect(
      new IndexAgent(client, mockTracker).run(params, verbose),
    ).resolves.toBeUndefined();

    // Verbose callback should mention fallback
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("not valid JSON"))).toBe(true);
  });

  it("should call verbose callback with chunk progress", async () => {
    const manyFindings = Array.from({ length: 50 }, (_, i) =>
      makeFindings({
        groupId: `group-${i}`,
        summary: "X".repeat(2000),
      }),
    );
    const manySummaries = Array.from({ length: 50 }, (_, i) =>
      makeGroupSummary({
        id: `group-${i}`,
        label: `Group ${i}`,
        files: Array.from({ length: 20 }, (_, j) => `src/file-${i}-${j}.ts`),
      }),
    );

    const params = makeParams({
      allFindings: manyFindings,
      allGroupSummaries: manySummaries,
    });

    vi.mocked(promptAndWait).mockResolvedValue([
      { type: "text", text: '{"narrative":"test","keyConcepts":[],"readingGuideEntries":[]}' },
    ] as MessagePart[]);

    const client = makeClient();
    const verbose = vi.fn();

    await new IndexAgent(client, mockTracker).run(params, verbose);

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Chunking"))).toBe(true);
    expect(calls.some((c) => c.includes("Synthesis prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("chunked:"))).toBe(true);
  });
});
