import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  ArchitectureAgent,
  ARCH_PROMPT_CHAR_LIMIT,
  ARCH_CHUNK_TARGET_CHARS,
  type ArchPromptParams,
  type ArchGroupSummary,
  type ArchChunkSummary,
} from "../../../src/agents/architecture-agent.js";
import type { Provider } from "../../../src/providers/types.js";
import type {
  ExplorationFindings,
} from "../../../src/types.js";

/*
 * Tests for src/agents/architecture-agent.ts
 *
 * Covers:
 *   - formatAllFindings: formatting exploration findings for the prompt
 *   - formatGroupSummaries: formatting group summaries for the prompt
 *   - buildPrompt: prompt construction from ArchPromptParams
 *   - run(): full pipeline with mock client, error handling
 */

// ── Helpers ──────────────────────────────────────────────────────────────

const DEFAULT_FINDINGS_TEXT = [
  "**Summary**: Authentication module with OAuth2 and JWT support.",
  "",
  "**Architectural questions**: How are JWT tokens refreshed? (Token refresh logic in auth.ts)",
  "",
  "**Integrations**:",
  "**Auth0** (auth)",
  "Files: src/auth/provider.ts",
  "Official docs: https://auth0.com/docs",
  "How to rotate client secrets?",
  "",
  "**Complexity signals**:",
  "[data-flow] OAuth2 authorization code flow with PKCE",
  "Suggested diagram: sequence",
  "Involved files: src/auth/oauth.ts, src/auth/callback.ts",
  "",
  "**Cross-group dependencies**: user-group",
].join("\n");

function makeFindings(overrides?: Partial<ExplorationFindings>): ExplorationFindings {
  return {
    groupId: overrides?.groupId ?? "auth-group",
    text: overrides?.text ?? DEFAULT_FINDINGS_TEXT,
  };
}

function makeEmptyFindings(groupId: string): ExplorationFindings {
  return {
    groupId,
    text: `**Summary**: Group ${groupId} summary.`,
  };
}

function makeGroupSummary(overrides?: Partial<ArchGroupSummary>): ArchGroupSummary {
  return {
    id: overrides?.id ?? "auth-group",
    label: overrides?.label ?? "Authentication",
    files: overrides?.files ?? ["src/auth.ts", "src/auth/provider.ts"],
  };
}

function makeParams(overrides?: Partial<ArchPromptParams>): ArchPromptParams {
  return {
    projectName: overrides?.projectName ?? "My Project",
    sourceRoot: overrides?.sourceRoot ?? "/home/user/project/src",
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
    allDocFiles: overrides?.allDocFiles ?? [],
  };
}

function makeProvider(overrides?: {
  sessionId?: string;
  promptResult?: string | null;
  promptError?: unknown;
  createSessionError?: unknown;
}): Provider {
  const sessionId = overrides?.sessionId ?? "session-123";
  return {
    name: "test",
    model: undefined,
    createSession: overrides?.createSessionError
      ? vi.fn().mockRejectedValue(overrides.createSessionError)
      : vi.fn().mockResolvedValue(sessionId),
    prompt: overrides?.promptError
      ? vi.fn().mockRejectedValue(
          overrides.promptError instanceof Error
            ? overrides.promptError
            : new Error(String(overrides.promptError)),
        )
      : vi.fn().mockResolvedValue(
          overrides?.promptResult !== undefined
            ? overrides.promptResult
            : "Architecture documentation complete.",
        ),
    cleanup: vi.fn().mockResolvedValue(undefined),
    session: {
      promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
      abort: vi.fn().mockResolvedValue({ data: true }),
      delete: vi.fn().mockResolvedValue({ data: true }),
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({ stream: (async function* () { /* empty */ })() }),
    },
    config: {
      model: { providerID: "test", modelID: "default" },
      destinationPath: "/docs",
    },
  } as unknown as Provider;
}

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
    const findings = [makeFindings({
      text: "**Summary**: Auth.\n\n**Cross-group dependencies**: user-group, db-group",
    })];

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

  it("should include all text content from findings verbatim", () => {
    const findings = [makeFindings({
      text: "**Summary**: Test.\n\nArch question? (ctx1)\nOps question? (ctx2)",
    })];

    const result = ArchitectureAgent.formatAllFindings(findings);

    expect(result).toContain("Arch question?");
    expect(result).toContain("Ops question?");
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
  it("should format a single group with label, id, and files", () => {
    const groups = [makeGroupSummary()];

    const result = ArchitectureAgent.formatGroupSummaries(groups);

    expect(result).toContain("**Authentication** (auth-group)");
    expect(result).toContain("Files: src/auth.ts, src/auth/provider.ts");
  });

  it("should format multiple groups", () => {
    const groups = [
      makeGroupSummary({ id: "auth-group", label: "Auth" }),
      makeGroupSummary({ id: "user-group", label: "User", files: ["src/user.ts"] }),
    ];

    const result = ArchitectureAgent.formatGroupSummaries(groups);

    expect(result).toContain("**Auth** (auth-group)");
    expect(result).toContain("**User** (user-group)");
  });

  it("should return 'No file groups defined.' for empty groups", () => {
    const result = ArchitectureAgent.formatGroupSummaries([]);

    expect(result).toBe("No file groups defined.");
  });
});

// ── buildPrompt ─────────────────────────────────────────────────────────

describe("ArchitectureAgent.buildPrompt", () => {
  it("should include the project name", () => {
    const params = makeParams({ projectName: "Hem" });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Hem");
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
    expect(prompt).toContain("No verbatim source code");
    expect(prompt).toContain("Google Markdown style guide");
  });

  it("should include destination path", () => {
    const params = makeParams({ destinationPath: "/project/docs" });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## Destination");
    expect(prompt).toContain("/project/docs/architecture.md");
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
    expect(prompt).toContain("Read generated docs");
    expect(prompt).toContain("Synthesize questions across groups");
    expect(prompt).toContain("Generate diagrams");
    expect(prompt).toContain("Link to detail pages");
  });

  it("should include document structure template", () => {
    const params = makeParams({ projectName: "Hem" });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## Document structure");
    expect(prompt).toContain("# Hem — Architecture Overview");
    expect(prompt).toContain("System Architecture");
    expect(prompt).toContain("Data Flow");
    expect(prompt).toContain("Infrastructure");
    expect(prompt).toContain("Key Design Decisions");
    expect(prompt).toContain("Component Index");
  });

  it("should include completion instructions for when agent is done", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## When you are done");
    expect(prompt).toContain("simply stop");
    expect(prompt).toContain("Do NOT return a JSON manifest");
    expect(prompt).toContain("scan the destination directory");
  });

  it("should include generated doc files for reading context", () => {
    const params = makeParams({
      allDocFiles: ["features/auth.md", "layers/services.md"],
    });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("## Generated documentation files");
    expect(prompt).toContain("features/auth.md");
    expect(prompt).toContain("layers/services.md");
  });

  it("should omit generated doc files section when no files exist", () => {
    const params = makeParams({ allDocFiles: [] });

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).not.toContain("## Generated documentation files");
  });

  it("should describe the architecture overview task", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("architecture overview");
    expect(prompt).toContain("mental model");
  });

  it("should include Mermaid diagram instructions in quality standards", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("System-level Mermaid diagrams");
    expect(prompt).toContain("system topology diagram");
  });

  it("should include instructions to write files via edit tool", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Write files directly using the edit tool");
    expect(prompt).toContain("Do NOT return Markdown content");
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
    expect(prompt).toContain("system-wide patterns");
  });

  it("should include cross-cutting concerns section with specific examples", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("### Address cross-cutting concerns");
    expect(prompt).toContain("Secrets rotation");
    expect(prompt).toContain("monitoring");
    expect(prompt).toContain("shared databases");
    expect(prompt).toContain("auth");
  });

  it("should include Cross-Cutting Concerns section in document structure template", () => {
    const params = makeParams();

    const prompt = ArchitectureAgent.buildPrompt(params);

    expect(prompt).toContain("Cross-Cutting Concerns");
  });
});

// ── run() ───────────────────────────────────────────────────────────────

describe("ArchitectureAgent.run", () => {
  it("creates exactly one session before sending the prompt (single-prompt mode)", async () => {
    const params = makeParams();
    const provider = makeProvider();
    const order: string[] = [];
    (provider.createSession as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push("createSession");
      return "session-123";
    });
    (provider.prompt as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push("prompt");
      return "ok";
    });

    await new ArchitectureAgent(provider).run(params);

    expect(order).toEqual(["createSession", "prompt"]);
  });

  it("should send a prompt to the session with agent: hem-arch", async () => {
    const params = makeParams();
    const provider = makeProvider();

    await new ArchitectureAgent(provider).run(params);

    expect(provider.prompt).toHaveBeenCalledTimes(1);
    const [sessionId, text, options] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(sessionId).toBe("session-123");
    expect(text).toContain("My Project");
    expect(options?.agent).toBe("hem-arch");
  });

  it("should throw when prompt fails", async () => {
    const params = makeParams();
    const provider = makeProvider({
      promptError: new Error("Prompt timeout"),
    });

    await expect(
      new ArchitectureAgent(provider).run(params),
    ).rejects.toThrow("Prompt timeout");
  });

  it("should call verbose callback when provided", async () => {
    const params = makeParams();
    const provider = makeProvider();
    const verbose = vi.fn();

    await new ArchitectureAgent(provider).run(params, verbose);

    expect(verbose).toHaveBeenCalled();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
  });

  it("should include exploration findings in the prompt sent to the LLM", async () => {
    const params = makeParams({
      allFindings: [makeFindings({ groupId: "test-group" })],
    });
    const provider = makeProvider();

    await new ArchitectureAgent(provider).run(params);

    const [, text] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(text).toContain("test-group");
    expect(text).toContain("Auth0");
  });

  it("should include group summaries in the prompt sent to the LLM", async () => {
    const params = makeParams({
      allGroupSummaries: [
        makeGroupSummary({ id: "g1", label: "Controllers" }),
      ],
    });
    const provider = makeProvider();

    await new ArchitectureAgent(provider).run(params);

    const [, text] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(text).toContain("Controllers");
  });
});

// ── chunkFindings ───────────────────────────────────────────────────────

describe("ArchitectureAgent.chunkFindings", () => {
  it("should return a single chunk when data fits under target", () => {
    const findings = [makeFindings()];
    const groups = [makeGroupSummary()];

    const chunks = ArchitectureAgent.chunkFindings(findings, groups, 1_000_000);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.findings).toHaveLength(1);
    expect(chunks[0]!.groups).toHaveLength(1);
  });

  it("should split findings into multiple chunks when they exceed target", () => {
    // Create many findings with substantial content to exceed a small target
    const findings = Array.from({ length: 20 }, (_, i) =>
      makeFindings({
        groupId: `group-${i}`,
        text: "A".repeat(500), // ~500 chars per finding text alone
      }),
    );
    const groups = findings.map((f) =>
      makeGroupSummary({ id: f.groupId, label: `Group ${f.groupId}` }),
    );

    // Use a small target so chunking is triggered
    const chunks = ArchitectureAgent.chunkFindings(findings, groups, 2000);

    expect(chunks.length).toBeGreaterThan(1);

    // All findings should be represented across chunks
    const allFindingIds = chunks.flatMap((c) =>
      c.findings.map((f) => f.groupId),
    );
    for (const finding of findings) {
      expect(allFindingIds).toContain(finding.groupId);
    }
  });

  it("should distribute orphan groups (groups without findings) across chunks", () => {
    const findings = [
      makeFindings({ groupId: "group-a" }),
      makeFindings({ groupId: "group-b" }),
    ];
    const groups = [
      makeGroupSummary({ id: "group-a", label: "A" }),
      makeGroupSummary({ id: "group-b", label: "B" }),
      makeGroupSummary({ id: "orphan-1", label: "Orphan 1" }),
      makeGroupSummary({ id: "orphan-2", label: "Orphan 2" }),
    ];

    const chunks = ArchitectureAgent.chunkFindings(findings, groups, 1_000_000);

    // Orphan groups should appear somewhere in the chunks
    const allGroupIds = chunks.flatMap((c) => c.groups.map((g) => g.id));
    expect(allGroupIds).toContain("orphan-1");
    expect(allGroupIds).toContain("orphan-2");
  });

  it("should return a single empty chunk when there are no findings or groups", () => {
    const chunks = ArchitectureAgent.chunkFindings([], [], 100_000);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.findings).toHaveLength(0);
    expect(chunks[0]!.groups).toHaveLength(0);
  });

  it("should always include at least one item per chunk even if it exceeds target", () => {
    const findings = [
      makeFindings({
        groupId: "huge-group",
        text: "X".repeat(10_000),
      }),
    ];
    const groups = [makeGroupSummary({ id: "huge-group" })];

    // Target is much smaller than the single finding
    const chunks = ArchitectureAgent.chunkFindings(findings, groups, 100);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.findings).toHaveLength(1);
  });

  it("should keep findings and their corresponding group summaries together", () => {
    const findings = [
      makeFindings({ groupId: "auth-group" }),
      makeFindings({ groupId: "db-group" }),
    ];
    const groups = [
      makeGroupSummary({ id: "auth-group", label: "Auth" }),
      makeGroupSummary({ id: "db-group", label: "Database" }),
    ];

    const chunks = ArchitectureAgent.chunkFindings(findings, groups, 1_000_000);

    // With everything fitting in one chunk, both should be together
    expect(chunks).toHaveLength(1);
    const chunkGroupIds = chunks[0]!.groups.map((g) => g.id);
    const chunkFindingIds = chunks[0]!.findings.map((f) => f.groupId);
    expect(chunkGroupIds).toContain("auth-group");
    expect(chunkGroupIds).toContain("db-group");
    expect(chunkFindingIds).toContain("auth-group");
    expect(chunkFindingIds).toContain("db-group");
  });
});

// ── buildChunkSummaryPrompt ─────────────────────────────────────────────

describe("ArchitectureAgent.buildChunkSummaryPrompt", () => {
  it("should include the project name", () => {
    const prompt = ArchitectureAgent.buildChunkSummaryPrompt(
      "MyProject",
      [makeFindings()],
      [makeGroupSummary()],
      0,
      3,
    );

    expect(prompt).toContain("MyProject");
  });

  it("should include chunk index and total count", () => {
    const prompt = ArchitectureAgent.buildChunkSummaryPrompt(
      "Test",
      [makeFindings()],
      [makeGroupSummary()],
      2,
      5,
    );

    expect(prompt).toContain("chunk 3");
    expect(prompt).toContain("of 5");
  });

  it("should include JSON schema instructions", () => {
    const prompt = ArchitectureAgent.buildChunkSummaryPrompt(
      "Test",
      [makeFindings()],
      [makeGroupSummary()],
      0,
      1,
    );

    expect(prompt).toContain("```json");
    expect(prompt).toContain("patterns");
    expect(prompt).toContain("crossCuttingConcerns");
    expect(prompt).toContain("integrations");
    expect(prompt).toContain("components");
    expect(prompt).toContain("dataFlows");
    expect(prompt).toContain("rawSummary");
  });

  it("should include formatted exploration findings", () => {
    const prompt = ArchitectureAgent.buildChunkSummaryPrompt(
      "Test",
      [makeFindings({ groupId: "auth-group" })],
      [makeGroupSummary()],
      0,
      1,
    );

    expect(prompt).toContain("auth-group");
    expect(prompt).toContain("Auth0");
  });

  it("should include group summaries", () => {
    const prompt = ArchitectureAgent.buildChunkSummaryPrompt(
      "Test",
      [makeFindings()],
      [makeGroupSummary({ id: "db-group", label: "Database" })],
      0,
      1,
    );

    expect(prompt).toContain("Database");
    expect(prompt).toContain("db-group");
  });

  it("should handle empty findings gracefully", () => {
    const prompt = ArchitectureAgent.buildChunkSummaryPrompt(
      "Test",
      [],
      [makeGroupSummary()],
      0,
      1,
    );

    expect(prompt).toContain("No exploration findings in this chunk");
  });

  it("should handle empty groups gracefully", () => {
    const prompt = ArchitectureAgent.buildChunkSummaryPrompt(
      "Test",
      [makeFindings()],
      [],
      0,
      1,
    );

    expect(prompt).toContain("No file groups in this chunk");
  });
});

// ── parseChunkSummary ───────────────────────────────────────────────────

describe("ArchitectureAgent.parseChunkSummary", () => {
  it("should parse a valid JSON response", () => {
    const json = JSON.stringify({
      patterns: ["MVC pattern", "Event-driven architecture"],
      crossCuttingConcerns: ["Logging", "Authentication"],
      integrations: ["PostgreSQL", "Redis"],
      components: ["API Gateway: routes requests", "Auth Service: manages tokens"],
      dataFlows: ["Request → Gateway → Service → DB"],
      rawSummary: "This chunk covers the API layer.",
    });
    const response = "```json\n" + json + "\n```";

    const result = ArchitectureAgent.parseChunkSummary(response, 0);

    expect(result.chunkIndex).toBe(0);
    expect(result.patterns).toEqual(["MVC pattern", "Event-driven architecture"]);
    expect(result.crossCuttingConcerns).toEqual(["Logging", "Authentication"]);
    expect(result.integrations).toEqual(["PostgreSQL", "Redis"]);
    expect(result.components).toEqual([
      "API Gateway: routes requests",
      "Auth Service: manages tokens",
    ]);
    expect(result.dataFlows).toEqual(["Request → Gateway → Service → DB"]);
    expect(result.rawSummary).toBe("This chunk covers the API layer.");
  });

  it("should return fallback for invalid JSON", () => {
    const response = "This is not JSON at all, just some text about architecture.";

    const result = ArchitectureAgent.parseChunkSummary(response, 3);

    expect(result.chunkIndex).toBe(3);
    expect(result.patterns).toEqual([]);
    expect(result.crossCuttingConcerns).toEqual([]);
    expect(result.integrations).toEqual([]);
    expect(result.components).toEqual([]);
    expect(result.dataFlows).toEqual([]);
    expect(result.rawSummary).toBe(response);
  });

  it("should return fallback for JSON array instead of object", () => {
    const response = '```json\n["not", "an", "object"]\n```';

    const result = ArchitectureAgent.parseChunkSummary(response, 1);

    expect(result.chunkIndex).toBe(1);
    expect(result.patterns).toEqual([]);
    expect(result.rawSummary).toContain("not");
  });

  it("should handle partial/missing fields gracefully", () => {
    const json = JSON.stringify({
      patterns: ["One pattern"],
      // Missing other fields
    });
    const response = "```json\n" + json + "\n```";

    const result = ArchitectureAgent.parseChunkSummary(response, 0);

    expect(result.patterns).toEqual(["One pattern"]);
    expect(result.crossCuttingConcerns).toEqual([]);
    expect(result.integrations).toEqual([]);
    expect(result.components).toEqual([]);
    expect(result.dataFlows).toEqual([]);
  });

  it("should filter non-string array elements", () => {
    const json = JSON.stringify({
      patterns: ["valid", 42, null, "also valid"],
      crossCuttingConcerns: [],
      integrations: [],
      components: [],
      dataFlows: [],
      rawSummary: "Summary text",
    });
    const response = "```json\n" + json + "\n```";

    const result = ArchitectureAgent.parseChunkSummary(response, 0);

    expect(result.patterns).toEqual(["valid", "also valid"]);
  });

  it("should truncate very long raw responses in fallback", () => {
    const longResponse = "X".repeat(10_000);

    const result = ArchitectureAgent.parseChunkSummary(longResponse, 0);

    expect(result.rawSummary.length).toBeLessThanOrEqual(5000);
  });

  it("should preserve chunkIndex in the result", () => {
    const json = JSON.stringify({
      patterns: [],
      crossCuttingConcerns: [],
      integrations: [],
      components: [],
      dataFlows: [],
      rawSummary: "test",
    });
    const response = "```json\n" + json + "\n```";

    const result = ArchitectureAgent.parseChunkSummary(response, 7);

    expect(result.chunkIndex).toBe(7);
  });
});

// ── buildSynthesisPrompt ────────────────────────────────────────────────

describe("ArchitectureAgent.buildSynthesisPrompt", () => {
  function makeChunkSummary(overrides?: Partial<ArchChunkSummary>): ArchChunkSummary {
    return {
      chunkIndex: overrides?.chunkIndex ?? 0,
      patterns: overrides?.patterns ?? ["MVC pattern"],
      crossCuttingConcerns: overrides?.crossCuttingConcerns ?? ["Logging"],
      integrations: overrides?.integrations ?? ["PostgreSQL"],
      components: overrides?.components ?? ["API: routes requests"],
      dataFlows: overrides?.dataFlows ?? ["Request → Service → DB"],
      rawSummary: overrides?.rawSummary ?? "Chunk summary text.",
    };
  }

  it("should include project name", () => {
    const params = makeParams({ projectName: "BigProject" });
    const summaries = [makeChunkSummary()];

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).toContain("BigProject");
  });

  it("should include destination path", () => {
    const params = makeParams({ destinationPath: "/out/docs" });
    const summaries = [makeChunkSummary()];

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).toContain("/out/docs/architecture.md");
  });

  it("should include note about chunked analysis", () => {
    const summaries = [makeChunkSummary(), makeChunkSummary({ chunkIndex: 1 })];
    const params = makeParams();

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).toContain("too large for a single-pass analysis");
    expect(prompt).toContain("2 analysis chunks");
  });

  it("should include chunk summary sections", () => {
    const summaries = [
      makeChunkSummary({
        chunkIndex: 0,
        patterns: ["Event sourcing"],
        integrations: ["Kafka"],
        components: ["EventBus: message broker"],
      }),
      makeChunkSummary({
        chunkIndex: 1,
        patterns: ["CQRS"],
        crossCuttingConcerns: ["Rate limiting"],
      }),
    ];
    const params = makeParams();

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).toContain("### Chunk 1");
    expect(prompt).toContain("### Chunk 2");
    expect(prompt).toContain("Event sourcing");
    expect(prompt).toContain("Kafka");
    expect(prompt).toContain("EventBus: message broker");
    expect(prompt).toContain("CQRS");
    expect(prompt).toContain("Rate limiting");
  });

  it("should include quality standards", () => {
    const params = makeParams();
    const summaries = [makeChunkSummary()];

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).toContain("## Documentation quality standards");
    expect(prompt).toContain("## Quality Standard: Synthesize Questions Across the System");
  });

  it("should include document structure template", () => {
    const params = makeParams({ projectName: "Big" });
    const summaries = [makeChunkSummary()];

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).toContain("## Document structure");
    expect(prompt).toContain("# Big — Architecture Overview");
    expect(prompt).toContain("Cross-Cutting Concerns");
    expect(prompt).toContain("Component Index");
  });

  it("should include generated doc files section when doc files exist", () => {
    const params = makeParams({
      allDocFiles: ["features/auth.md", "api/routes.md"],
    });
    const summaries = [makeChunkSummary()];

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).toContain("## Generated documentation files");
    expect(prompt).toContain("features/auth.md");
    expect(prompt).toContain("api/routes.md");
  });

  it("should omit generated doc files section when no doc files exist", () => {
    const params = makeParams({ allDocFiles: [] });
    const summaries = [makeChunkSummary()];

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).not.toContain("## Generated documentation files");
  });

  it("should include how-to-work section with synthesis instructions", () => {
    const params = makeParams();
    const summaries = [makeChunkSummary()];

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).toContain("## How to work");
    expect(prompt).toContain("Synthesize the chunk summaries");
  });

  it("should include completion instructions", () => {
    const params = makeParams();
    const summaries = [makeChunkSummary()];

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).toContain("## When you are done");
    expect(prompt).toContain("simply stop");
  });

  it("should skip empty sections in chunk summaries", () => {
    const summaries = [
      makeChunkSummary({
        chunkIndex: 0,
        patterns: [],
        crossCuttingConcerns: [],
        integrations: [],
        components: [],
        dataFlows: [],
        rawSummary: "Only a summary.",
      }),
    ];
    const params = makeParams();

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);

    expect(prompt).not.toContain("**Architectural patterns**");
    expect(prompt).not.toContain("**Cross-cutting concerns**");
    expect(prompt).not.toContain("**Integrations**");
    expect(prompt).not.toContain("**Components**");
    expect(prompt).not.toContain("**Data flows**");
    expect(prompt).toContain("**Summary**:");
    expect(prompt).toContain("Only a summary.");
  });

  it("includes a DATA QUALITY CAVEAT when failedChunks > 0", () => {
    const params = makeParams();
    const summaries = [makeChunkSummary(), makeChunkSummary({ chunkIndex: 1 })];

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries, 1);
    expect(prompt).toContain("DATA QUALITY CAVEAT");
    expect(prompt).toContain("1 of 2");
  });

  it("omits the DATA QUALITY CAVEAT when failedChunks is 0 (default)", () => {
    const params = makeParams();
    const summaries = [makeChunkSummary()];

    const prompt = ArchitectureAgent.buildSynthesisPrompt(params, summaries);
    expect(prompt).not.toContain("DATA QUALITY CAVEAT");
  });
});

// ── run() chunked mode ──────────────────────────────────────────────────

describe("ArchitectureAgent.run (chunked mode)", () => {
  it("should use normal mode when prompt is under the char limit", async () => {
    const params = makeParams();
    const provider = makeProvider({ promptResult: "Done." });

    // Default params produce a small prompt, well under limit
    await new ArchitectureAgent(provider).run(params);

    // Normal mode: one session create, one prompt call
    expect(provider.createSession).toHaveBeenCalledTimes(1);
    expect(provider.prompt).toHaveBeenCalledTimes(1);
  });

  it("should switch to chunked mode when prompt exceeds char limit", async () => {
    // Generate enough findings to exceed ARCH_PROMPT_CHAR_LIMIT
    const bigFindings = Array.from({ length: 200 }, (_, i) =>
      makeFindings({
        groupId: `group-${i}`,
        text: "Summary ".repeat(500), // ~4000 chars each
      }),
    );
    const bigGroups = bigFindings.map((f) =>
      makeGroupSummary({
        id: f.groupId,
        label: `Label ${f.groupId}`,
        files: Array.from({ length: 20 }, (_, j) => `src/${f.groupId}/file${j}.ts`),
      }),
    );

    const params = makeParams({
      allFindings: bigFindings,
      allGroupSummaries: bigGroups,
    });

    // Verify the prompt would exceed the limit
    const prompt = ArchitectureAgent.buildPrompt(params);
    expect(prompt.length).toBeGreaterThan(ARCH_PROMPT_CHAR_LIMIT);

    const chunkResponse =
      '```json\n{"patterns":["P1"],"crossCuttingConcerns":[],"integrations":[],"components":[],"dataFlows":[],"rawSummary":"Summary"}\n```';
    const provider = makeProvider({ promptResult: chunkResponse });

    await new ArchitectureAgent(provider).run(params);

    // Chunked mode: multiple sessions (chunks + synthesis)
    const createCalls = (provider.createSession as ReturnType<typeof vi.fn>).mock.calls;
    expect(createCalls.length).toBeGreaterThan(1);

    // Multiple prompt calls (one per chunk + one synthesis)
    const promptCalls = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls;
    expect(promptCalls.length).toBeGreaterThan(1);
  });

  it("should call verbose callback in chunked mode", async () => {
    const bigFindings = Array.from({ length: 100 }, (_, i) =>
      makeFindings({
        groupId: `group-${i}`,
        text: "A".repeat(5000),
      }),
    );
    const bigGroups = bigFindings.map((f) =>
      makeGroupSummary({ id: f.groupId, label: f.groupId }),
    );

    const params = makeParams({
      allFindings: bigFindings,
      allGroupSummaries: bigGroups,
    });

    // Only test if this actually triggers chunked mode
    const prompt = ArchitectureAgent.buildPrompt(params);
    if (prompt.length <= ARCH_PROMPT_CHAR_LIMIT) return;

    const chunkResponse =
      '```json\n{"patterns":[],"crossCuttingConcerns":[],"integrations":[],"components":[],"dataFlows":[],"rawSummary":"ok"}\n```';
    const provider = makeProvider({ promptResult: chunkResponse });

    const verbose = vi.fn();
    await new ArchitectureAgent(provider).run(params, verbose);

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("chunked mode"))).toBe(true);
    expect(calls.some((c) => c.includes("Summarising"))).toBe(true);
    expect(calls.some((c) => c.includes("synthesis"))).toBe(true);
  });
});

// ── Parallel chunk processing ────────────────────────────────────────────

describe("ArchitectureAgent.run (parallel chunk processing)", () => {
  const CHUNK_RESPONSE =
    '```json\n{"patterns":[],"crossCuttingConcerns":[],"integrations":[],"components":[],"dataFlows":[],"rawSummary":"ok"}\n```';

  function makeLargeParams(): ArchPromptParams {
    const bigFindings = Array.from({ length: 200 }, (_, i) =>
      makeFindings({ groupId: `group-${i}`, text: "Summary ".repeat(500) }),
    );
    const bigGroups = bigFindings.map((f) =>
      makeGroupSummary({
        id: f.groupId,
        label: `Label ${f.groupId}`,
        files: Array.from({ length: 20 }, (_, j) => `src/${f.groupId}/file${j}.ts`),
      }),
    );
    return makeParams({ allFindings: bigFindings, allGroupSummaries: bigGroups });
  }

  it("all chunks get a prompt call (concurrent processing)", async () => {
    const params = makeLargeParams();
    // Only run if chunked mode is actually triggered
    if (ArchitectureAgent.buildPrompt(params).length <= ARCH_PROMPT_CHAR_LIMIT) return;

    const provider = makeProvider({ promptResult: CHUNK_RESPONSE });
    await new ArchitectureAgent(provider).run(params);

    // More than 2 prompt calls confirms chunking happened (chunks + synthesis)
    expect((provider.prompt as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(2);
  });

  it("a failed chunk produces an empty fallback and does not abort the run", async () => {
    const params = makeLargeParams();
    if (ArchitectureAgent.buildPrompt(params).length <= ARCH_PROMPT_CHAR_LIMIT) return;

    let callCount = 0;
    const provider = makeProvider();
    const originalPrompt = provider.prompt as ReturnType<typeof vi.fn>;
    originalPrompt.mockImplementation(async (_sid: string, _text: string, opts?: { agent?: string }) => {
      callCount++;
      // Fail every second chunk call; synthesis call succeeds
      if (opts?.agent === "hem-arch" && callCount % 2 === 0 && callCount < 5) {
        throw new Error("Simulated chunk failure");
      }
      return CHUNK_RESPONSE;
    });

    // Should not throw — failed chunks get empty fallback
    await expect(new ArchitectureAgent(provider).run(params)).resolves.not.toThrow();
  });

  it("writes a stderr WARNING when one or more chunks fail", async () => {
    const params = makeLargeParams();
    if (ArchitectureAgent.buildPrompt(params).length <= ARCH_PROMPT_CHAR_LIMIT) return;

    const provider = makeProvider();
    let callCount = 0;
    (provider.prompt as ReturnType<typeof vi.fn>).mockImplementation(
      async (_sid: string, _text: string, opts?: { agent?: string }) => {
        callCount++;
        if (opts?.agent === "hem-arch" && callCount === 2) {
          throw new Error("Simulated chunk failure");
        }
        return CHUNK_RESPONSE;
      },
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    let runErr: unknown;
    let warnCalls: unknown[][] = [];
    try {
      await new ArchitectureAgent(provider).run(params);
    } catch (e) {
      runErr = e;
    } finally {
      warnCalls = warnSpy.mock.calls.map((c) => [...c]);
      warnSpy.mockRestore();
    }

    if (runErr) throw runErr;
    const warnings = warnCalls
      .map((c) => String(c[0]))
      .filter((s) => s.includes("WARNING"));
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.some((s) => s.includes("chunk summarisation"))).toBe(true);
  });

  it("does NOT write a stderr WARNING when all chunks succeed", async () => {
    const params = makeLargeParams();
    if (ArchitectureAgent.buildPrompt(params).length <= ARCH_PROMPT_CHAR_LIMIT) return;

    const provider = makeProvider({ promptResult: CHUNK_RESPONSE });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    let warnCalls: unknown[][] = [];
    try {
      await new ArchitectureAgent(provider).run(params);
    } finally {
      warnCalls = warnSpy.mock.calls.map((c) => [...c]);
      warnSpy.mockRestore();
    }

    const warnings = warnCalls
      .map((c) => String(c[0]))
      .filter((s) => s.includes("chunk summarisation"));
    expect(warnings.length).toBe(0);
  });

  it("re-throws AuthExpiredError from within a chunk", async () => {
    const { AuthExpiredError } = await import("../../../src/auth.js");
    const params = makeLargeParams();
    if (ArchitectureAgent.buildPrompt(params).length <= ARCH_PROMPT_CHAR_LIMIT) return;

    const provider = makeProvider();
    let callCount = 0;
    (provider.prompt as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      if (++callCount === 2) throw new AuthExpiredError("test-provider");
      return CHUNK_RESPONSE;
    });

    await expect(new ArchitectureAgent(provider).run(params)).rejects.toBeInstanceOf(AuthExpiredError);
  });

  it("synthesis prompt receives DATA QUALITY CAVEAT text when one or more chunks fail", async () => {
    const params = makeLargeParams();
    if (ArchitectureAgent.buildPrompt(params).length <= ARCH_PROMPT_CHAR_LIMIT) return;

    let chunkCallCount = 0;
    let totalChunks = 0;
    const provider = makeProvider();
    // Discover how many chunks were produced from the static helper to know
    // when to switch over from chunk responses to the synthesis response.
    totalChunks = ArchitectureAgent.chunkFindings(
      params.allFindings,
      params.allGroupSummaries ?? [],
      ARCH_CHUNK_TARGET_CHARS,
    ).length;

    (provider.prompt as ReturnType<typeof vi.fn>).mockImplementation(
      async (_sid: string, _text: string): Promise<string> => {
        chunkCallCount++;
        // Fail the second chunk; remaining chunks + synthesis succeed.
        if (chunkCallCount === 2) throw new Error("Simulated chunk failure");
        return CHUNK_RESPONSE;
      },
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await new ArchitectureAgent(provider).run(params);
    } finally {
      warnSpy.mockRestore();
    }

    // Synthesis is the LAST prompt call (after Promise.allSettled finishes).
    const promptCalls = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls;
    expect(promptCalls.length).toBe(totalChunks + 1);
    const synthesisPromptText = promptCalls[promptCalls.length - 1]![1] as string;
    expect(synthesisPromptText).toContain("DATA QUALITY CAVEAT");
  });

  it("does NOT include DATA QUALITY CAVEAT in the synthesis prompt when all chunks succeed", async () => {
    const params = makeLargeParams();
    if (ArchitectureAgent.buildPrompt(params).length <= ARCH_PROMPT_CHAR_LIMIT) return;

    const totalChunks = ArchitectureAgent.chunkFindings(
      params.allFindings,
      params.allGroupSummaries ?? [],
      ARCH_CHUNK_TARGET_CHARS,
    ).length;

    const provider = makeProvider({ promptResult: CHUNK_RESPONSE });

    await new ArchitectureAgent(provider).run(params);

    const promptCalls = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls;
    expect(promptCalls.length).toBe(totalChunks + 1);
    const synthesisPromptText = promptCalls[promptCalls.length - 1]![1] as string;
    expect(synthesisPromptText).not.toContain("DATA QUALITY CAVEAT");
  });

  it("creates one session per chunk plus one for synthesis (N+1 total)", async () => {
    const params = makeLargeParams();
    if (ArchitectureAgent.buildPrompt(params).length <= ARCH_PROMPT_CHAR_LIMIT) return;

    const totalChunks = ArchitectureAgent.chunkFindings(
      params.allFindings,
      params.allGroupSummaries ?? [],
      ARCH_CHUNK_TARGET_CHARS,
    ).length;

    const provider = makeProvider({ promptResult: CHUNK_RESPONSE });

    await new ArchitectureAgent(provider).run(params);

    expect((provider.createSession as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      totalChunks + 1,
    );
  });

  it("still synthesizes even when EVERY chunk fails (all-empty fallback summaries)", async () => {
    const params = makeLargeParams();
    if (ArchitectureAgent.buildPrompt(params).length <= ARCH_PROMPT_CHAR_LIMIT) return;

    const totalChunks = ArchitectureAgent.chunkFindings(
      params.allFindings,
      params.allGroupSummaries ?? [],
      ARCH_CHUNK_TARGET_CHARS,
    ).length;

    let callCount = 0;
    const provider = makeProvider();
    (provider.prompt as ReturnType<typeof vi.fn>).mockImplementation(
      async (): Promise<string> => {
        callCount++;
        // Fail every chunk; only the synthesis call (which is call #totalChunks+1) succeeds.
        if (callCount <= totalChunks) throw new Error("chunk crashed");
        return "synthesized";
      },
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    let warnCalls: unknown[][] = [];
    try {
      await expect(new ArchitectureAgent(provider).run(params)).resolves.not.toThrow();
    } finally {
      warnCalls = warnSpy.mock.calls.map((c) => [...c]);
      warnSpy.mockRestore();
    }

    // Synthesis call DID happen and contains the caveat.
    const promptCalls = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls;
    expect(promptCalls.length).toBe(totalChunks + 1);
    const synthesisPromptText = promptCalls[promptCalls.length - 1]![1] as string;
    expect(synthesisPromptText).toContain("DATA QUALITY CAVEAT");

    // A warning was emitted naming the failure ratio.
    const warnings = warnCalls.map((c) => String(c[0]));
    expect(warnings.some((w) => w.includes("WARNING") && w.includes("chunk summarisation"))).toBe(true);
  });
});

// ── Constants ───────────────────────────────────────────────────────────

describe("Architecture agent constants", () => {
  it("ARCH_PROMPT_CHAR_LIMIT should be a positive number", () => {
    expect(ARCH_PROMPT_CHAR_LIMIT).toBeGreaterThan(0);
    expect(typeof ARCH_PROMPT_CHAR_LIMIT).toBe("number");
  });

  it("ARCH_CHUNK_TARGET_CHARS should be a positive number less than the prompt limit", () => {
    expect(ARCH_CHUNK_TARGET_CHARS).toBeGreaterThan(0);
    expect(ARCH_CHUNK_TARGET_CHARS).toBeLessThan(ARCH_PROMPT_CHAR_LIMIT);
  });
});
