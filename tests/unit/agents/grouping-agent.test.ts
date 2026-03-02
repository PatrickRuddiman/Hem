import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  GroupingAgent,
  type GroupingResult,
  GROUPING_CHUNK_THRESHOLD,
  FILES_PER_CHUNK,
} from "../../../src/agents/grouping-agent.js";
import type { FileInfo } from "../../../src/types.js";
import type { SessionClient, MessagePart, SessionTracker } from "../../../src/session.js";
import { promptAndWait } from "../../../src/session.js";
import { AuthExpiredError } from "../../../src/auth.js";

/** Trivial mock tracker — promptAndWait is mocked at module level so this is never called. */
const mockTracker: SessionTracker = { track: vi.fn().mockResolvedValue("done"), stop: vi.fn() };

// Mock promptAndWait so agent tests don't go through real polling
vi.mock("../../../src/session.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/session.js")>();
  return {
    ...actual,
    promptAndWait: vi.fn().mockResolvedValue([
      { type: "text", text: "no json" },
    ] as MessagePart[]),
  };
});

/*
 * Tests for src/agents/grouping-agent.ts
 *
 * Covers:
 *   - analyzeImports: regex-based import graph extraction
 *   - buildPrompt: prompt construction from file summaries + imports
 *   - parseResponse: JSON extraction + schema validation
 *   - mapToFileGroups: path resolution + hallucination guard
 *   - run(): full pipeline with mock client, including fallback on failure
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

function makeClient(overrides?: {
  createResult?: { data?: { id: string }; error?: unknown };
  responseParts?: Array<{ type: string; text?: string }>;
  promptError?: unknown;
  createError?: unknown;
}): SessionClient {
  const sessionId = overrides?.createResult?.data?.id ?? "session-123";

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
      { type: "text", text: "no json" },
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
    },
    event: {
      subscribe: vi.fn().mockResolvedValue({
        stream: (async function* () { /* empty */ })(),
      }),
    },
  };
}

function validLlmResponse(groups: GroupingResult[]): string {
  return "```json\n" + JSON.stringify(groups, null, 2) + "\n```";
}

// ── analyzeImports ───────────────────────────────────────────────────────

describe("GroupingAgent.analyzeImports", () => {
  it("should extract static ESM imports", () => {
    const files = [
      {
        path: "index.ts",
        content: `import { foo } from "./auth.js";\nimport { bar } from "./utils.js";`,
      },
      { path: "auth.ts", content: "" },
      { path: "utils.ts", content: "" },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.get("index.ts")).toEqual(
      expect.arrayContaining(["auth.ts", "utils.ts"]),
    );
  });

  it("should extract re-exports", () => {
    const files = [
      { path: "index.ts", content: `export { Foo } from "./types.js";` },
      { path: "types.ts", content: "" },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.get("index.ts")).toEqual(["types.ts"]);
  });

  it("should extract dynamic import()", () => {
    const files = [
      {
        path: "loader.ts",
        content: `const mod = await import("./plugin.js");`,
      },
      { path: "plugin.ts", content: "" },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.get("loader.ts")).toEqual(["plugin.ts"]);
  });

  it("should extract require() calls", () => {
    const files = [
      { path: "main.ts", content: `const x = require("./config.js");` },
      { path: "config.ts", content: "" },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.get("main.ts")).toEqual(["config.ts"]);
  });

  it("should resolve .js imports to .ts files", () => {
    const files = [
      {
        path: "index.ts",
        content: `import { foo } from "./auth.js";`,
      },
      { path: "auth.ts", content: "" },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.get("index.ts")).toEqual(["auth.ts"]);
  });

  it("should resolve .js imports to .tsx files", () => {
    const files = [
      {
        path: "app.ts",
        content: `import { Component } from "./button.js";`,
      },
      { path: "button.tsx", content: "" },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.get("app.ts")).toEqual(["button.tsx"]);
  });

  it("should handle relative paths with parent directory traversal", () => {
    const files = [
      {
        path: "features/auth/login.ts",
        content: `import { db } from "../../db.js";`,
      },
      { path: "db.ts", content: "" },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.get("features/auth/login.ts")).toEqual(["db.ts"]);
  });

  it("should ignore non-relative imports (node_modules)", () => {
    const files = [
      {
        path: "index.ts",
        content: `import express from "express";\nimport { z } from "zod";`,
      },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.has("index.ts")).toBe(false);
  });

  it("should deduplicate imports from same file", () => {
    const files = [
      {
        path: "index.ts",
        content: `import { a } from "./utils.js";\nimport { b } from "./utils.js";`,
      },
      { path: "utils.ts", content: "" },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.get("index.ts")).toEqual(["utils.ts"]);
  });

  it("should return empty map for files with no imports", () => {
    const files = [
      { path: "types.ts", content: `export interface Foo { x: string; }` },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.size).toBe(0);
  });

  it("should skip imports to unknown files", () => {
    const files = [
      {
        path: "index.ts",
        content: `import { foo } from "./nonexistent.js";`,
      },
    ];
    const imports = GroupingAgent.analyzeImports(files);
    expect(imports.has("index.ts")).toBe(false);
  });
});

// ── buildPrompt ──────────────────────────────────────────────────────────

describe("GroupingAgent.buildPrompt", () => {
  const sampleFiles = [
    { path: "auth.ts", content: "export function login() {}\n", size: 26 },
    {
      path: "db.ts",
      content: "export class Database {}\n",
      size: 24,
    },
  ];

  const sampleImports = new Map([["auth.ts", ["db.ts"]]]);

  it("should include the project name", () => {
    const prompt = GroupingAgent.buildPrompt(
      "my-project",
      sampleFiles,
      sampleImports,
    );
    expect(prompt).toContain('"my-project"');
  });

  it("should include file summaries section", () => {
    const prompt = GroupingAgent.buildPrompt(
      "test",
      sampleFiles,
      sampleImports,
    );
    expect(prompt).toContain("## File Summaries");
    expect(prompt).toContain("`auth.ts`");
    expect(prompt).toContain("`db.ts`");
  });

  it("should include file content previews", () => {
    const prompt = GroupingAgent.buildPrompt(
      "test",
      sampleFiles,
      sampleImports,
    );
    expect(prompt).toContain("export function login()");
    expect(prompt).toContain("export class Database");
  });

  it("should truncate files to first 40 lines", () => {
    const longContent = Array.from(
      { length: 100 },
      (_, i) => `line ${i + 1}`,
    ).join("\n");
    const files = [{ path: "long.ts", content: longContent, size: 1000 }];
    const prompt = GroupingAgent.buildPrompt("test", files, new Map());
    expect(prompt).toContain("line 40");
    expect(prompt).not.toContain("line 41");
    expect(prompt).toContain("showing 40/100 lines");
  });

  it("should include import dependencies section when imports exist", () => {
    const prompt = GroupingAgent.buildPrompt(
      "test",
      sampleFiles,
      sampleImports,
    );
    expect(prompt).toContain("## Import Dependencies");
    expect(prompt).toContain("auth.ts → db.ts");
  });

  it("should omit import dependencies section when no imports", () => {
    const prompt = GroupingAgent.buildPrompt(
      "test",
      sampleFiles,
      new Map(),
    );
    expect(prompt).not.toContain("## Import Dependencies");
  });

  it("should include grouping rules", () => {
    const prompt = GroupingAgent.buildPrompt(
      "test",
      sampleFiles,
      new Map(),
    );
    expect(prompt).toContain("## Rules");
    expect(prompt).toContain("2-6 files per group");
    expect(prompt).toContain("vertical");
    expect(prompt).toContain("horizontal");
  });

  it("should include output format with JSON schema", () => {
    const prompt = GroupingAgent.buildPrompt(
      "test",
      sampleFiles,
      new Map(),
    );
    expect(prompt).toContain("## Output");
    expect(prompt).toContain("kebab-case-identifier");
    expect(prompt).toContain("```json");
  });
});

// ── parseResponse ────────────────────────────────────────────────────────

describe("GroupingAgent.parseResponse", () => {
  it("should parse valid JSON from fenced block", () => {
    const groups: GroupingResult[] = [
      {
        id: "auth",
        label: "Authentication",
        type: "vertical",
        files: ["auth.ts", "login.ts"],
        rationale: "Auth-related files",
      },
    ];
    const response = validLlmResponse(groups);
    const result = GroupingAgent.parseResponse(response);
    expect(result).toEqual(groups);
  });

  it("should parse valid JSON without fence", () => {
    const groups: GroupingResult[] = [
      {
        id: "core",
        label: "Core",
        type: "horizontal",
        files: ["types.ts", "utils.ts"],
        rationale: "Shared utilities",
      },
    ];
    const result = GroupingAgent.parseResponse(JSON.stringify(groups));
    expect(result).toEqual(groups);
  });

  it("should handle fence with json language tag", () => {
    const groups: GroupingResult[] = [
      {
        id: "api",
        label: "API",
        type: "vertical",
        files: ["api.ts", "routes.ts"],
        rationale: "API layer",
      },
    ];
    const response = "```json\n" + JSON.stringify(groups) + "\n```";
    const result = GroupingAgent.parseResponse(response);
    expect(result).toEqual(groups);
  });

  it("should handle fence without language tag", () => {
    const groups: GroupingResult[] = [
      {
        id: "db",
        label: "Database",
        type: "horizontal",
        files: ["db.ts", "models.ts"],
        rationale: "Data layer",
      },
    ];
    const response = "```\n" + JSON.stringify(groups) + "\n```";
    const result = GroupingAgent.parseResponse(response);
    expect(result).toEqual(groups);
  });

  it("should return null for non-array JSON", () => {
    expect(GroupingAgent.parseResponse('{ "id": "test" }')).toBeNull();
  });

  it("should return null for invalid JSON", () => {
    expect(GroupingAgent.parseResponse("not json at all")).toBeNull();
  });

  it("should return null if item missing id", () => {
    const response = JSON.stringify([
      { label: "Test", type: "vertical", files: ["a.ts"], rationale: "x" },
    ]);
    expect(GroupingAgent.parseResponse(response)).toBeNull();
  });

  it("should return null if item missing label", () => {
    const response = JSON.stringify([
      { id: "test", type: "vertical", files: ["a.ts"], rationale: "x" },
    ]);
    expect(GroupingAgent.parseResponse(response)).toBeNull();
  });

  it("should return null if item has invalid type", () => {
    const response = JSON.stringify([
      {
        id: "test",
        label: "Test",
        type: "diagonal",
        files: ["a.ts"],
        rationale: "x",
      },
    ]);
    expect(GroupingAgent.parseResponse(response)).toBeNull();
  });

  it("should return null if files is not an array", () => {
    const response = JSON.stringify([
      {
        id: "test",
        label: "Test",
        type: "vertical",
        files: "a.ts",
        rationale: "x",
      },
    ]);
    expect(GroupingAgent.parseResponse(response)).toBeNull();
  });

  it("should return null if files array is empty", () => {
    const response = JSON.stringify([
      { id: "test", label: "Test", type: "vertical", files: [], rationale: "x" },
    ]);
    expect(GroupingAgent.parseResponse(response)).toBeNull();
  });

  it("should return null if files contains non-strings", () => {
    const response = JSON.stringify([
      {
        id: "test",
        label: "Test",
        type: "vertical",
        files: [123],
        rationale: "x",
      },
    ]);
    expect(GroupingAgent.parseResponse(response)).toBeNull();
  });

  it("should return null if rationale is missing", () => {
    const response = JSON.stringify([
      { id: "test", label: "Test", type: "vertical", files: ["a.ts"] },
    ]);
    expect(GroupingAgent.parseResponse(response)).toBeNull();
  });

  it("should parse multiple groups", () => {
    const groups: GroupingResult[] = [
      {
        id: "auth",
        label: "Auth",
        type: "vertical",
        files: ["auth.ts", "login.ts"],
        rationale: "Authentication",
      },
      {
        id: "utils",
        label: "Utilities",
        type: "horizontal",
        files: ["utils.ts", "helpers.ts"],
        rationale: "Shared utilities",
      },
    ];
    const result = GroupingAgent.parseResponse(validLlmResponse(groups));
    expect(result).toHaveLength(2);
    expect(result![0].id).toBe("auth");
    expect(result![1].id).toBe("utils");
  });
});

// ── mapToFileGroups ──────────────────────────────────────────────────────

describe("GroupingAgent.mapToFileGroups", () => {
  const files = [
    makeFile("auth.ts"),
    makeFile("login.ts"),
    makeFile("db.ts"),
    makeFile("utils.ts"),
    makeFile("features/user/model.ts"),
    makeFile("features/user/controller.ts"),
  ];
  const filesByPath = new Map(files.map((f) => [f.path, f]));

  it("should map valid results to FileGroup[]", () => {
    const results: GroupingResult[] = [
      {
        id: "auth",
        label: "Authentication",
        type: "vertical",
        files: ["auth.ts", "login.ts"],
        rationale: "Auth files",
      },
    ];
    const groups = GroupingAgent.mapToFileGroups(results, filesByPath);
    expect(groups).toHaveLength(1);
    expect(groups[0].id).toBe("auth");
    expect(groups[0].label).toBe("Authentication");
    expect(groups[0].type).toBe("vertical");
    expect(groups[0].files).toHaveLength(2);
  });

  it("should skip hallucinated file paths", () => {
    const results: GroupingResult[] = [
      {
        id: "ghost",
        label: "Ghosts",
        type: "vertical",
        files: ["auth.ts", "login.ts", "nonexistent.ts", "fake/path.ts"],
        rationale: "Some files don't exist",
      },
    ];
    const groups = GroupingAgent.mapToFileGroups(results, filesByPath);
    expect(groups).toHaveLength(1);
    // Only the 2 real files remain
    expect(groups[0].files).toHaveLength(2);
    expect(groups[0].files.map((f) => f.path)).toEqual(
      expect.arrayContaining(["auth.ts", "login.ts"]),
    );
  });

  it("should skip groups with fewer than 2 resolved files", () => {
    const results: GroupingResult[] = [
      {
        id: "solo",
        label: "Solo",
        type: "vertical",
        files: ["auth.ts"],
        rationale: "Single file",
      },
    ];
    const groups = GroupingAgent.mapToFileGroups(results, filesByPath);
    expect(groups).toHaveLength(0);
  });

  it("should skip groups where all files are hallucinated", () => {
    const results: GroupingResult[] = [
      {
        id: "all-fake",
        label: "All Fake",
        type: "vertical",
        files: ["nope.ts", "also-nope.ts"],
        rationale: "All hallucinated",
      },
    ];
    const groups = GroupingAgent.mapToFileGroups(results, filesByPath);
    expect(groups).toHaveLength(0);
  });

  it("should compute directory from common parent", () => {
    const results: GroupingResult[] = [
      {
        id: "user",
        label: "User",
        type: "vertical",
        files: ["features/user/model.ts", "features/user/controller.ts"],
        rationale: "User feature",
      },
    ];
    const groups = GroupingAgent.mapToFileGroups(results, filesByPath);
    expect(groups[0].directory).toBe("features/user");
  });

  it("should sort files within a group by path", () => {
    const results: GroupingResult[] = [
      {
        id: "mixed",
        label: "Mixed",
        type: "horizontal",
        files: ["utils.ts", "db.ts", "auth.ts"],
        rationale: "Various files",
      },
    ];
    const groups = GroupingAgent.mapToFileGroups(results, filesByPath);
    const paths = groups[0].files.map((f) => f.path);
    expect(paths).toEqual(["auth.ts", "db.ts", "utils.ts"]);
  });

  it("should normalize id to kebab-case", () => {
    const results: GroupingResult[] = [
      {
        id: "User Authentication",
        label: "User Authentication",
        type: "vertical",
        files: ["auth.ts", "login.ts"],
        rationale: "Auth",
      },
    ];
    const groups = GroupingAgent.mapToFileGroups(results, filesByPath);
    expect(groups[0].id).toBe("user-authentication");
  });

  it("should handle multiple groups including some invalid", () => {
    const results: GroupingResult[] = [
      {
        id: "valid",
        label: "Valid Group",
        type: "vertical",
        files: ["auth.ts", "login.ts"],
        rationale: "Good group",
      },
      {
        id: "invalid",
        label: "Invalid",
        type: "vertical",
        files: ["ghost.ts"],
        rationale: "Bad group",
      },
      {
        id: "also-valid",
        label: "Also Valid",
        type: "horizontal",
        files: ["db.ts", "utils.ts"],
        rationale: "Another good group",
      },
    ];
    const groups = GroupingAgent.mapToFileGroups(results, filesByPath);
    expect(groups).toHaveLength(2);
    expect(groups[0].id).toBe("valid");
    expect(groups[1].id).toBe("also-valid");
  });
});

// ── run() ────────────────────────────────────────────────────────────────

describe("GroupingAgent.run", () => {
  const files = [makeFile("auth.ts"), makeFile("login.ts"), makeFile("db.ts")];

  beforeEach(() => {
    vi.mocked(promptAndWait).mockClear();
  });

  it("should return FileGroup[] on successful LLM response", async () => {
    const llmGroups: GroupingResult[] = [
      {
        id: "auth",
        label: "Authentication",
        type: "vertical",
        files: ["auth.ts", "login.ts"],
        rationale: "Auth files",
      },
      {
        id: "data",
        label: "Data Layer",
        type: "horizontal",
        files: ["db.ts", "auth.ts"],
        rationale: "Data access",
      },
    ];
    const client = makeClient({
      responseParts: [{ type: "text", text: validLlmResponse(llmGroups) }],
    });

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    // Mock readFiles to avoid filesystem access
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );

    const result = await agent.run(files);
    expect(result).not.toBeNull();
    expect(result!.length).toBe(2);
    expect(result![0].label).toBe("Authentication");
    expect(result![1].label).toBe("Data Layer");

    vi.restoreAllMocks();
  });

  it("should return null when session creation fails", async () => {
    const client = makeClient({
      createResult: { error: "server error" },
    });

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );

    const result = await agent.run(files);
    expect(result).toBeNull();

    vi.restoreAllMocks();
  });

  it("should return null when prompt fails", async () => {
    const client = makeClient({
      promptError: new Error("model error"),
    });

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );

    const result = await agent.run(files);
    expect(result).toBeNull();

    vi.restoreAllMocks();
  });

  it("should return null when LLM returns invalid JSON", async () => {
    const client = makeClient({
      responseParts: [{ type: "text", text: "I cannot help with that" }],
    });

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );

    const result = await agent.run(files);
    expect(result).toBeNull();

    vi.restoreAllMocks();
  });

  it("should return null when all groups have hallucinated paths", async () => {
    const llmGroups: GroupingResult[] = [
      {
        id: "fake",
        label: "Fake",
        type: "vertical",
        files: ["nonexistent.ts", "also-fake.ts"],
        rationale: "All fake",
      },
    ];
    const client = makeClient({
      responseParts: [{ type: "text", text: validLlmResponse(llmGroups) }],
    });

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );

    const result = await agent.run(files);
    expect(result).toBeNull();

    vi.restoreAllMocks();
  });

  it("should call verbose callback at each step", async () => {
    const llmGroups: GroupingResult[] = [
      {
        id: "auth",
        label: "Auth",
        type: "vertical",
        files: ["auth.ts", "login.ts"],
        rationale: "Auth files",
      },
    ];
    const client = makeClient({
      responseParts: [{ type: "text", text: validLlmResponse(llmGroups) }],
    });

    const verbose = vi.fn();
    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );

    await agent.run(files, verbose);

    // Should have logged multiple messages
    expect(verbose).toHaveBeenCalled();
    const messages = verbose.mock.calls.map((c) => c[0] as string);
    expect(messages.some((m) => m.includes("Read"))).toBe(true);
    expect(messages.some((m) => m.includes("import"))).toBe(true);
    expect(messages.some((m) => m.includes("Prompt"))).toBe(true);
    expect(messages.some((m) => m.includes("Session created"))).toBe(true);
    expect(messages.some((m) => m.includes("Parsed"))).toBe(true);

    vi.restoreAllMocks();
  });

  it("should pass agent: 'hem-group' to session.prompt", async () => {
    const llmGroups: GroupingResult[] = [
      {
        id: "auth",
        label: "Auth",
        type: "vertical",
        files: ["auth.ts", "login.ts"],
        rationale: "Auth files",
      },
    ];
    const client = makeClient({
      responseParts: [{ type: "text", text: validLlmResponse(llmGroups) }],
    });

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );

    await agent.run(files);

    // promptAndWait should have been called with agent: "hem-group"
    expect(promptAndWait).toHaveBeenCalledTimes(1);
    const [, , , options] = vi.mocked(promptAndWait).mock.calls[0]!;
    expect(options?.agent).toBe("hem-group");

    vi.restoreAllMocks();
  });

  it("should return null on unexpected errors without re-throwing", async () => {
    const client = makeClient();
    // Force readFiles to throw
    vi.spyOn(GroupingAgent, "readFiles").mockRejectedValue(
      new Error("disk full"),
    );

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    const result = await agent.run(files);
    expect(result).toBeNull();

    vi.restoreAllMocks();
  });

  it("should create session with project name in title", async () => {
    const llmGroups: GroupingResult[] = [
      {
        id: "auth",
        label: "Auth",
        type: "vertical",
        files: ["auth.ts", "login.ts"],
        rationale: "Auth",
      },
    ];
    const client = makeClient({
      responseParts: [{ type: "text", text: validLlmResponse(llmGroups) }],
    });

    const agent = new GroupingAgent(client, "my-app", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );

    await agent.run(files);

    expect(client.session.create).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { title: "Hem: grouping — my-app" },
      }),
    );

    vi.restoreAllMocks();
  });

  it("should return null with verbose log when session creation returns non-auth error", async () => {
    const client = makeClient({
      createResult: { data: undefined, error: "Server unavailable" },
    });
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );
    const verbose = vi.fn();

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    const result = await agent.run(files, verbose);

    expect(result).toBeNull();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Failed to create session"))).toBe(true);

    vi.restoreAllMocks();
  });

  it("should re-throw AuthExpiredError from catch block", async () => {
    const client = makeClient();
    // Force readFiles to throw AuthExpiredError
    vi.spyOn(GroupingAgent, "readFiles").mockRejectedValue(
      new AuthExpiredError("provider", "expired"),
    );

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    await expect(agent.run(files)).rejects.toThrow(AuthExpiredError);

    vi.restoreAllMocks();
  });

  it("should return null with verbose log on unexpected errors", async () => {
    const client = makeClient();
    vi.spyOn(GroupingAgent, "readFiles").mockRejectedValue(
      new Error("unexpected error"),
    );
    const verbose = vi.fn();

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    const result = await agent.run(files, verbose);

    expect(result).toBeNull();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Error: unexpected error"))).toBe(true);

    vi.restoreAllMocks();
  });

  it("should return null with verbose log when JSON parsing fails", async () => {
    const client = makeClient({
      responseParts: [{ type: "text", text: "This is not JSON at all" }],
    });
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );
    const verbose = vi.fn();

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    const result = await agent.run(files, verbose);

    expect(result).toBeNull();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Failed to parse JSON"))).toBe(true);

    vi.restoreAllMocks();
  });

  it("should return null with verbose log when all mapped groups are empty", async () => {
    // LLM returns groups but all file paths are unrecognized
    const llmGroups: GroupingResult[] = [
      {
        id: "phantom",
        label: "Phantom",
        type: "vertical",
        files: ["nonexistent1.ts", "nonexistent2.ts"],
        rationale: "Ghost files",
      },
    ];
    const client = makeClient({
      responseParts: [{ type: "text", text: validLlmResponse(llmGroups) }],
    });
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(
      files.map((f) => ({ path: f.path, content: "// content", size: f.size })),
    );
    const verbose = vi.fn();

    const agent = new GroupingAgent(client, "test-project", mockTracker);
    const result = await agent.run(files, verbose);

    expect(result).toBeNull();
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("No valid groups"))).toBe(true);

    vi.restoreAllMocks();
  });
});

// ── splitIntoChunks ─────────────────────────────────────────────────────

describe("GroupingAgent.splitIntoChunks", () => {
  function makeContent(path: string): { path: string; content: string; size: number } {
    return { path, content: `// ${path}`, size: 100 };
  }

  it("should return a single chunk when file count <= chunkSize", () => {
    const files = [makeContent("a.ts"), makeContent("b.ts")];
    const chunks = GroupingAgent.splitIntoChunks(files, 5);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toHaveLength(2);
  });

  it("should split files into multiple chunks", () => {
    const files = Array.from({ length: 7 }, (_, i) => makeContent(`file${i}.ts`));
    const chunks = GroupingAgent.splitIntoChunks(files, 3);
    expect(chunks).toHaveLength(3);
    expect(chunks[0]).toHaveLength(3);
    expect(chunks[1]).toHaveLength(3);
    expect(chunks[2]).toHaveLength(1);
  });

  it("should return empty array for empty input", () => {
    const chunks = GroupingAgent.splitIntoChunks([], 5);
    expect(chunks).toHaveLength(0);
  });

  it("should handle exact multiple of chunkSize", () => {
    const files = Array.from({ length: 6 }, (_, i) => makeContent(`file${i}.ts`));
    const chunks = GroupingAgent.splitIntoChunks(files, 3);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toHaveLength(3);
    expect(chunks[1]).toHaveLength(3);
  });
});

// ── mergeGroupingResults ────────────────────────────────────────────────

describe("GroupingAgent.mergeGroupingResults", () => {
  it("should pass through non-overlapping groups unchanged", () => {
    const results: GroupingResult[] = [
      { id: "auth", label: "Auth", type: "vertical", files: ["auth.ts", "login.ts"], rationale: "Auth files" },
      { id: "data", label: "Data", type: "horizontal", files: ["db.ts"], rationale: "Data layer" },
    ];
    const merged = GroupingAgent.mergeGroupingResults(results);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.files).toEqual(["auth.ts", "login.ts"]);
    expect(merged[1]!.files).toEqual(["db.ts"]);
  });

  it("should merge groups with the same normalized id", () => {
    const results: GroupingResult[] = [
      { id: "auth", label: "Authentication", type: "vertical", files: ["auth.ts", "login.ts"], rationale: "Auth files" },
      { id: "auth", label: "Auth Module", type: "horizontal", files: ["login.ts", "register.ts"], rationale: "Registration" },
    ];
    const merged = GroupingAgent.mergeGroupingResults(results);
    expect(merged).toHaveLength(1);
    // Should contain union of files
    expect(merged[0]!.files).toEqual(expect.arrayContaining(["auth.ts", "login.ts", "register.ts"]));
    expect(merged[0]!.files).toHaveLength(3);
    // Should keep first occurrence's label and type
    expect(merged[0]!.label).toBe("Authentication");
    expect(merged[0]!.type).toBe("vertical");
  });

  it("should deduplicate files across merged groups", () => {
    const results: GroupingResult[] = [
      { id: "core", label: "Core", type: "horizontal", files: ["types.ts", "utils.ts"], rationale: "Shared types" },
      { id: "core", label: "Core Utils", type: "horizontal", files: ["utils.ts", "helpers.ts"], rationale: "Shared helpers" },
    ];
    const merged = GroupingAgent.mergeGroupingResults(results);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.files).toHaveLength(3);
    expect(merged[0]!.files).toEqual(expect.arrayContaining(["types.ts", "utils.ts", "helpers.ts"]));
  });

  it("should concatenate different rationales", () => {
    const results: GroupingResult[] = [
      { id: "api", label: "API", type: "vertical", files: ["routes.ts"], rationale: "HTTP routes" },
      { id: "api", label: "API", type: "vertical", files: ["middleware.ts"], rationale: "Request handling" },
    ];
    const merged = GroupingAgent.mergeGroupingResults(results);
    expect(merged[0]!.rationale).toContain("HTTP routes");
    expect(merged[0]!.rationale).toContain("Request handling");
  });

  it("should not duplicate identical rationales", () => {
    const results: GroupingResult[] = [
      { id: "auth", label: "Auth", type: "vertical", files: ["auth.ts"], rationale: "Auth files" },
      { id: "auth", label: "Auth", type: "vertical", files: ["login.ts"], rationale: "Auth files" },
    ];
    const merged = GroupingAgent.mergeGroupingResults(results);
    // The rationale should appear only once since they're identical
    const count = merged[0]!.rationale.split("Auth files").length - 1;
    expect(count).toBe(1);
  });

  it("should normalize ids using kebab-case for matching", () => {
    const results: GroupingResult[] = [
      { id: "User Auth", label: "User Auth", type: "vertical", files: ["auth.ts"], rationale: "First" },
      { id: "user-auth", label: "User Authentication", type: "vertical", files: ["login.ts"], rationale: "Second" },
    ];
    const merged = GroupingAgent.mergeGroupingResults(results);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.files).toEqual(expect.arrayContaining(["auth.ts", "login.ts"]));
  });

  it("should return empty array for empty input", () => {
    const merged = GroupingAgent.mergeGroupingResults([]);
    expect(merged).toHaveLength(0);
  });
});

// ── constants ───────────────────────────────────────────────────────────

describe("GroupingAgent constants", () => {
  it("should have GROUPING_CHUNK_THRESHOLD = 200", () => {
    expect(GROUPING_CHUNK_THRESHOLD).toBe(200);
  });

  it("should have FILES_PER_CHUNK = 100", () => {
    expect(FILES_PER_CHUNK).toBe(100);
  });
});

// ── runChunked (via run()) ──────────────────────────────────────────────

describe("GroupingAgent.run (chunked path)", () => {
  beforeEach(() => {
    vi.mocked(promptAndWait).mockClear();
  });

  it("should use chunked grouping when file count exceeds threshold", async () => {
    // Create more files than the threshold
    const fileCount = GROUPING_CHUNK_THRESHOLD + 10;
    const files = Array.from({ length: fileCount }, (_, i) => makeFile(`file${i}.ts`));
    const fileContents = files.map((f) => ({ path: f.path, content: "// content", size: f.size }));

    const client = makeClient();
    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(fileContents);

    // Each chunk session returns a different group — set up AFTER makeClient
    let callCount = 0;
    vi.mocked(promptAndWait).mockImplementation(async () => {
      callCount++;
      const groups: GroupingResult[] = [
        {
          id: `group-${callCount}`,
          label: `Group ${callCount}`,
          type: "vertical" as const,
          files: [`file${(callCount - 1) * 2}.ts`, `file${(callCount - 1) * 2 + 1}.ts`],
          rationale: `Chunk ${callCount} group`,
        },
      ];
      return [{ type: "text", text: validLlmResponse(groups) }] as MessagePart[];
    });

    const result = await agent.run(files);

    // Should have created multiple sessions (one per chunk)
    expect(promptAndWait).toHaveBeenCalledTimes(
      Math.ceil(fileCount / FILES_PER_CHUNK),
    );
    expect(result).not.toBeNull();
    expect(result!.length).toBeGreaterThan(0);

    vi.restoreAllMocks();
  });

  it("should not use chunked grouping when file count is at or below threshold", async () => {
    const fileCount = GROUPING_CHUNK_THRESHOLD;
    const files = Array.from({ length: fileCount }, (_, i) => makeFile(`file${i}.ts`));
    const fileContents = files.map((f) => ({ path: f.path, content: "// content", size: f.size }));

    const client = makeClient();
    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(fileContents);

    const llmGroups: GroupingResult[] = [
      {
        id: "all",
        label: "All Files",
        type: "vertical",
        files: ["file0.ts", "file1.ts"],
        rationale: "Single prompt",
      },
    ];
    vi.mocked(promptAndWait).mockResolvedValue([
      { type: "text", text: validLlmResponse(llmGroups) },
    ] as MessagePart[]);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(fileContents);

    const result = await agent.run(files);

    // Should use single prompt path — only 1 call to promptAndWait
    expect(promptAndWait).toHaveBeenCalledTimes(1);
    expect(result).not.toBeNull();

    vi.restoreAllMocks();
  });

  it("should return null when all chunks fail", async () => {
    const fileCount = GROUPING_CHUNK_THRESHOLD + 10;
    const files = Array.from({ length: fileCount }, (_, i) => makeFile(`file${i}.ts`));
    const fileContents = files.map((f) => ({ path: f.path, content: "// content", size: f.size }));

    // All chunks return unparseable responses
    const client = makeClient();
    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(fileContents);

    vi.mocked(promptAndWait).mockResolvedValue([
      { type: "text", text: "not json" },
    ] as MessagePart[]);

    const result = await agent.run(files);
    expect(result).toBeNull();

    vi.restoreAllMocks();
  });

  it("should re-throw AuthExpiredError from chunked sessions", async () => {
    const fileCount = GROUPING_CHUNK_THRESHOLD + 10;
    const files = Array.from({ length: fileCount }, (_, i) => makeFile(`file${i}.ts`));
    const fileContents = files.map((f) => ({ path: f.path, content: "// content", size: f.size }));

    const client = makeClient();
    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(fileContents);

    vi.mocked(promptAndWait).mockRejectedValue(
      new AuthExpiredError("provider", "expired"),
    );

    await expect(agent.run(files)).rejects.toThrow(AuthExpiredError);

    vi.restoreAllMocks();
  });

  it("should merge groups with same id across chunks", async () => {
    const fileCount = GROUPING_CHUNK_THRESHOLD + 10;
    const files = Array.from({ length: fileCount }, (_, i) => makeFile(`file${i}.ts`));
    const fileContents = files.map((f) => ({ path: f.path, content: "// content", size: f.size }));

    const client = makeClient();
    const agent = new GroupingAgent(client, "test-project", mockTracker);
    vi.spyOn(GroupingAgent, "readFiles").mockResolvedValue(fileContents);

    // Both chunks return an "auth" group with different files — set up AFTER makeClient
    vi.mocked(promptAndWait)
      .mockResolvedValueOnce([{
        type: "text",
        text: validLlmResponse([{
          id: "auth",
          label: "Authentication",
          type: "vertical",
          files: ["file0.ts", "file1.ts"],
          rationale: "Auth core",
        }]),
      }] as MessagePart[])
      .mockResolvedValueOnce([{
        type: "text",
        text: validLlmResponse([{
          id: "auth",
          label: "Auth Module",
          type: "vertical",
          files: ["file1.ts", "file2.ts"],
          rationale: "Auth extended",
        }]),
      }] as MessagePart[])
      .mockResolvedValue([{
        type: "text",
        text: validLlmResponse([{
          id: "other",
          label: "Other",
          type: "horizontal",
          files: ["file3.ts", "file4.ts"],
          rationale: "Other stuff",
        }]),
      }] as MessagePart[]);

    const result = await agent.run(files);
    expect(result).not.toBeNull();

    // Should have merged the two "auth" groups
    const authGroup = result!.find((g) => g.id === "auth");
    expect(authGroup).toBeDefined();
    // Should contain union of files: file0.ts, file1.ts, file2.ts
    expect(authGroup!.files.length).toBe(3);

    vi.restoreAllMocks();
  });
});
