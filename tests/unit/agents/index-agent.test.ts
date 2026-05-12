import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  IndexAgent,
  INDEX_CHUNK_THRESHOLD,
  type IndexPromptParams,
  type IndexChunkSummary,
} from "../../../src/agents/index-agent.js";
import type { ArchGroupSummary } from "../../../src/agents/architecture-agent.js";
import type { Provider } from "../../../src/providers/types.js";
import type {
  ExplorationFindings,
} from "../../../src/types.js";

/*
 * Tests for src/agents/index-agent.ts
 *
 * Covers:
 *   - buildPrompt: prompt construction from IndexPromptParams
 *   - run(): full pipeline with mock provider, error handling
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeFindings(overrides?: Partial<ExplorationFindings>): ExplorationFindings {
  return {
    groupId: overrides?.groupId ?? "auth-group",
    text: overrides?.text ?? "Authentication module with OAuth2 and JWT support.",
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

function makeProvider(overrides?: {
  sessionId?: string;
  promptResult?: string | null;
  promptError?: unknown;
  createSessionError?: unknown;
}): Provider {
  const sessionId = overrides?.sessionId ?? "session-456";
  return {
    name: "test",
    model: undefined,
    createSession: overrides?.createSessionError
      ? vi.fn().mockRejectedValue(
          overrides.createSessionError instanceof Error
            ? overrides.createSessionError
            : new Error(String(overrides.createSessionError)),
        )
      : vi.fn().mockResolvedValue(sessionId),
    prompt: overrides?.promptError
      ? vi.fn().mockRejectedValue(
          overrides.promptError instanceof Error
            ? overrides.promptError
            : new Error(String(overrides.promptError)),
        )
      : vi.fn().mockResolvedValue(overrides?.promptResult ?? "Index page complete."),
    cleanup: vi.fn().mockResolvedValue(undefined),
    session: {
      promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
      abort: vi.fn().mockResolvedValue({ data: true }),
      delete: vi.fn().mockResolvedValue({ data: true }),
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({
        stream: (async function* () { /* empty */ })(),
      }),
    },
    config: {
      model: { providerID: "test", modelID: "default" },
      destinationPath: "/docs",
    },
  } as unknown as Provider;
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
      allFindings: [makeFindings({ groupId: "test-group", text: "Test summary" })],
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

    expect(prompt).toContain("Write files directly using the edit tool");
    expect(prompt).toContain("Do NOT return Markdown content");
  });

  it("should include the task description", () => {
    const params = makeParams();

    const prompt = IndexAgent.buildPrompt(params);

    expect(prompt).toContain("Generate a rich, narrative");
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
        text: "A".repeat(2000),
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

    expect(prompt).toContain("Write files directly using the edit tool");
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

  it("includes a DATA QUALITY CAVEAT when failedChunks > 0", () => {
    const params = makeParams();
    const summaries = [
      { narrative: "a", keyConcepts: [], readingGuideEntries: [] },
      { narrative: "b", keyConcepts: [], readingGuideEntries: [] },
    ];
    const prompt = IndexAgent.buildSynthesisPrompt(params, summaries, 1);
    expect(prompt).toContain("DATA QUALITY CAVEAT");
    expect(prompt).toContain("1 of 2");
  });

  it("omits the DATA QUALITY CAVEAT when failedChunks is 0 (default)", () => {
    const params = makeParams();
    const prompt = IndexAgent.buildSynthesisPrompt(params, []);
    expect(prompt).not.toContain("DATA QUALITY CAVEAT");
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("IndexAgent.run", () => {
  it("should create a session and send a prompt", async () => {
    const params = makeParams();
    const provider = makeProvider();

    await new IndexAgent(provider).run(params);

    expect(provider.createSession).toHaveBeenCalled();
    expect(provider.prompt).toHaveBeenCalledTimes(1);
  });

  it("should send a prompt to the session with agent: hem-index", async () => {
    const params = makeParams();
    const provider = makeProvider();

    await new IndexAgent(provider).run(params);

    expect(provider.prompt).toHaveBeenCalledTimes(1);
    const [sessionId, text, options] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(sessionId).toBe("session-456");
    expect(text).toContain("My Project");
    expect(options?.agent).toBe("hem-index");
  });

  it("should resolve successfully (void) with a text response", async () => {
    const params = makeParams();
    const provider = makeProvider({
      promptResult: "Index page complete.",
    });

    const result = await new IndexAgent(provider).run(params);

    expect(result).toBeUndefined();
  });

  it("should throw when prompt fails", async () => {
    const params = makeParams();
    const provider = makeProvider({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new IndexAgent(provider).run(params),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should call verbose callback when provided", async () => {
    const params = makeParams();
    const provider = makeProvider();
    const verbose = vi.fn();

    await new IndexAgent(provider).run(params, verbose);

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
    const provider = makeProvider();

    await new IndexAgent(provider).run(params);

    const [, text] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(text).toContain("test-group");
  });

  it("should include group summaries in the prompt sent to the LLM", async () => {
    const params = makeParams({
      allGroupSummaries: [
        makeGroupSummary({ id: "g1", label: "Controllers" }),
      ],
    });
    const provider = makeProvider();

    await new IndexAgent(provider).run(params);

    const [, text] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(text).toContain("Controllers");
  });
});

// ── run() — chunked mode ────────────────────────────────────────────────

describe("IndexAgent.run — chunked mode", () => {
  it("should use single session when prompt is under threshold", async () => {
    const params = makeParams();
    const provider = makeProvider();

    await new IndexAgent(provider).run(params);

    // Single session: one call to createSession, one call to prompt
    expect(provider.prompt).toHaveBeenCalledTimes(1);
    expect(provider.createSession).toHaveBeenCalledTimes(1);
  });

  it("should use chunked mode when prompt exceeds threshold", async () => {
    // Create params that produce a prompt over INDEX_CHUNK_THRESHOLD
    const manyFindings = Array.from({ length: 50 }, (_, i) =>
      makeFindings({
        groupId: `group-${i}`,
        text: "X".repeat(2000),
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

    const chunkResponse = '{"narrative":"test","keyConcepts":[],"readingGuideEntries":[]}';
    const provider = makeProvider({ promptResult: chunkResponse });
    await new IndexAgent(provider).run(params);

    // Should have created multiple sessions (chunks + synthesis)
    expect((provider.createSession as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1);
    expect((provider.prompt as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1);
  });

  it("should handle invalid JSON from chunk responses gracefully", async () => {
    const manyFindings = Array.from({ length: 50 }, (_, i) =>
      makeFindings({
        groupId: `group-${i}`,
        text: "X".repeat(2000),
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

    // Mock: all calls return non-JSON
    const provider = makeProvider({ promptResult: "Not valid JSON at all" });
    const verbose = vi.fn();

    // Should not throw — falls back gracefully
    await expect(
      new IndexAgent(provider).run(params, verbose),
    ).resolves.toBeUndefined();

    // Verbose callback should mention fallback
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("not valid JSON"))).toBe(true);
  });

  it("should call verbose callback with chunk progress", async () => {
    const manyFindings = Array.from({ length: 50 }, (_, i) =>
      makeFindings({
        groupId: `group-${i}`,
        text: "X".repeat(2000),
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

    const chunkResponse = '{"narrative":"test","keyConcepts":[],"readingGuideEntries":[]}';
    const provider = makeProvider({ promptResult: chunkResponse });
    const verbose = vi.fn();

    await new IndexAgent(provider).run(params, verbose);

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Chunking"))).toBe(true);
    expect(calls.some((c) => c.includes("Synthesis prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("chunked:"))).toBe(true);
  });
});

// ── Parallel chunk processing ────────────────────────────────────────────

describe("IndexAgent.run (parallel chunk processing)", () => {
  const CHUNK_RESPONSE = '{"narrative":"chunk summary","keyConcepts":[],"readingGuideEntries":[]}';

  function makeLargeParams(): IndexPromptParams {
    const manyFindings = Array.from({ length: 100 }, (_, i) =>
      makeFindings({ groupId: `group-${i}`, text: "A".repeat(800) }),
    );
    const manySummaries = manyFindings.map((f) =>
      makeGroupSummary({ id: f.groupId, label: `Group ${f.groupId}` }),
    );
    return makeParams({ allFindings: manyFindings, allGroupSummaries: manySummaries });
  }

  it("all chunks get processed (multiple prompt calls in chunked mode)", async () => {
    const params = makeLargeParams();
    const provider = makeProvider({ promptResult: CHUNK_RESPONSE });
    await new IndexAgent(provider).run(params);

    // Chunked mode triggers multiple prompt calls (chunks + synthesis)
    const promptCalls = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls;
    expect(promptCalls.length).toBeGreaterThan(1);
  });

  it("a failed chunk produces an empty fallback and does not abort the run", async () => {
    const params = makeLargeParams();
    const provider = makeProvider();
    let callCount = 0;

    (provider.prompt as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      callCount++;
      // Fail the second chunk; all others succeed
      if (callCount === 2) throw new Error("Simulated chunk failure");
      return CHUNK_RESPONSE;
    });

    await expect(new IndexAgent(provider).run(params)).resolves.not.toThrow();
  });

  it("writes a stderr WARNING when one or more chunks fail", async () => {
    const params = makeLargeParams();
    const provider = makeProvider();
    let callCount = 0;
    (provider.prompt as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      callCount++;
      if (callCount === 2) throw new Error("Simulated chunk failure");
      return CHUNK_RESPONSE;
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    let warnCalls: unknown[][] = [];
    try {
      await new IndexAgent(provider).run(params);
    } finally {
      warnCalls = warnSpy.mock.calls.map((c) => [...c]);
      warnSpy.mockRestore();
    }

    const warnings = warnCalls
      .map((c) => String(c[0]))
      .filter((s) => s.includes("WARNING") && s.includes("chunk summarisation"));
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("writes a stderr WARNING when a chunk returns non-JSON content", async () => {
    const params = makeLargeParams();
    const provider = makeProvider();
    let callCount = 0;
    (provider.prompt as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return "this is not JSON at all";
      return CHUNK_RESPONSE;
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    let warnCalls: unknown[][] = [];
    try {
      await new IndexAgent(provider).run(params);
    } finally {
      warnCalls = warnSpy.mock.calls.map((c) => [...c]);
      warnSpy.mockRestore();
    }

    const warnings = warnCalls
      .map((c) => String(c[0]))
      .filter((s) => s.includes("WARNING") && s.includes("non-JSON"));
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("re-throws AuthExpiredError from within a chunk", async () => {
    const { AuthExpiredError } = await import("../../../src/auth.js");
    const params = makeLargeParams();
    const provider = makeProvider();
    let callCount = 0;

    (provider.prompt as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      if (++callCount === 2) throw new AuthExpiredError("test-provider");
      return CHUNK_RESPONSE;
    });

    await expect(new IndexAgent(provider).run(params)).rejects.toBeInstanceOf(AuthExpiredError);
  });
});
