import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  IndexAgent,
  type IndexPromptParams,
} from "../../../src/agents/index-agent.js";
import type { ArchGroupSummary } from "../../../src/agents/architecture-agent.js";
import type { SessionClient, MessagePart, SessionTracker } from "../../../src/session.js";
import { promptAndWait } from "../../../src/session.js";
import type {
  ExplorationFindings,
} from "../../../src/types.js";
import { AuthExpiredError } from "../../../src/auth.js";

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
 *   - run(): full pipeline with mock client, error handling, AuthExpiredError propagation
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

  it("should throw when session creation fails with error", async () => {
    const params = makeParams();
    const client = makeClient({
      createResult: { data: undefined, error: "API error" },
    });

    await expect(
      new IndexAgent(client, mockTracker).run(params),
    ).rejects.toThrow("Failed to create session for index overview");
  });

  it("should throw when session creation throws", async () => {
    const params = makeParams();
    const client = makeClient({
      createError: new Error("Network failure"),
    });

    await expect(
      new IndexAgent(client, mockTracker).run(params),
    ).rejects.toThrow("Network failure");
  });

  it("should propagate AuthExpiredError from session creation throw", async () => {
    const params = makeParams();
    const client = makeClient({
      createError: new AuthExpiredError("provider", "expired"),
    });

    await expect(
      new IndexAgent(client, mockTracker).run(params),
    ).rejects.toThrow(AuthExpiredError);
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
    expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Session created"))).toBe(true);
    expect(calls.some((c) => c.includes("Agent completed"))).toBe(true);
  });

  it("should throw AuthExpiredError when createResult.error indicates auth failure", async () => {
    const params = makeParams();
    const client = makeClient({
      createResult: { data: undefined, error: { status: 401, message: "Unauthorized" } },
    });

    await expect(
      new IndexAgent(client, mockTracker).run(params),
    ).rejects.toThrow(AuthExpiredError);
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
