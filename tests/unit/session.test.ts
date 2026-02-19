import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  pollForIdle,
  extractFilesFromToolHistory,
  promptAndWait,
  POLL_INTERVAL_MS,
  MAX_PROMPT_TIMEOUT_MS,
  IDLE_POLLS_REQUIRED,
} from "../../src/session.js";
import type { SessionClient, MessagePart, SessionStatus } from "../../src/session.js";
import { AuthExpiredError } from "../../src/auth.js";

/*
 * Tests for src/session.ts — async prompt flow, polling, and tool history recovery
 *
 * Covers:
 *   - pollForIdle: polling until consecutive idle, timeout on ceiling, auth errors
 *   - extractFilesFromToolHistory: PatchPart file extraction
 *   - promptAndWait: full async flow (promptAsync → poll → messages → extract)
 *   - Timeout recovery: when pollForIdle returns "timeout", files recovered from tool history
 *   - Constants: exported values
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeClient(overrides?: {
  promptAsyncResult?: { data?: void; error?: unknown };
  promptAsyncError?: unknown;
  statusResults?: Array<{ data?: Record<string, SessionStatus>; error?: unknown }>;
  statusError?: unknown;
  messagesResult?: {
    data?: Array<{ info: { role: string }; parts: Array<MessagePart> }>;
    error?: unknown;
  };
  messagesError?: unknown;
}): SessionClient {
  const statusResults = overrides?.statusResults ?? [
    { data: { "session-1": { type: "idle" as const } } },
    { data: { "session-1": { type: "idle" as const } } },
  ];
  let statusCallIndex = 0;

  return {
    session: {
      create: vi.fn().mockResolvedValue({ data: { id: "session-1" } }),
      promptAsync: overrides?.promptAsyncError
        ? vi.fn().mockRejectedValue(overrides.promptAsyncError)
        : vi.fn().mockResolvedValue(overrides?.promptAsyncResult ?? { data: undefined }),
      status: overrides?.statusError
        ? vi.fn().mockRejectedValue(overrides.statusError)
        : vi.fn().mockImplementation(async () => {
            const result = statusResults[statusCallIndex] ?? statusResults[statusResults.length - 1]!;
            statusCallIndex++;
            return result;
          }),
      messages: overrides?.messagesError
        ? vi.fn().mockRejectedValue(overrides.messagesError)
        : vi.fn().mockResolvedValue(
            overrides?.messagesResult ?? {
              data: [
                {
                  info: { role: "assistant" },
                  parts: [{ type: "text", text: '{ "filesWritten": ["doc.md"] }' }],
                },
              ],
              error: undefined,
            },
          ),
    },
  };
}

// ── Constants ────────────────────────────────────────────────────────────

describe("session constants", () => {
  it("should export POLL_INTERVAL_MS as 15 seconds", () => {
    expect(POLL_INTERVAL_MS).toBe(15_000);
  });

  it("should export MAX_PROMPT_TIMEOUT_MS as 30 minutes", () => {
    expect(MAX_PROMPT_TIMEOUT_MS).toBe(30 * 60 * 1000);
  });

  it("should export IDLE_POLLS_REQUIRED as 2", () => {
    expect(IDLE_POLLS_REQUIRED).toBe(2);
  });
});

// ── pollForIdle ──────────────────────────────────────────────────────────

describe("pollForIdle", () => {
  it("should return 'idle' after 2 consecutive idle polls", async () => {
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "idle" } } },
      ],
    });

    const result = await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
    });

    expect(result).toBe("idle");
    expect(client.session.status).toHaveBeenCalledTimes(2);
  });

  it("should reset idle count on busy status", async () => {
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "busy" } } },
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "idle" } } },
      ],
    });

    const result = await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
    });

    expect(result).toBe("idle");
    expect(client.session.status).toHaveBeenCalledTimes(4);
  });

  it("should reset idle count on retry status", async () => {
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "retry", attempt: 1, message: "Rate limited" } } },
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "idle" } } },
      ],
    });

    const result = await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
    });

    expect(result).toBe("idle");
  });

  it("should return 'timeout' when ceiling is reached", async () => {
    // Always return busy
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "busy" } } },
      ],
    });

    const result = await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 10, // Very short ceiling
    });

    expect(result).toBe("timeout");
  });

  it("should treat missing session status as idle (session completed and removed from map)", async () => {
    const client = makeClient({
      statusResults: [
        { data: {} }, // No status for our session — already completed
        { data: { "other-session": { type: "idle" } } }, // Wrong session — ours still missing = idle
      ],
    });

    const result = await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
    });

    expect(result).toBe("idle");
    // Both polls: our session missing from map → treated as idle → 2 consecutive → done
    expect(client.session.status).toHaveBeenCalledTimes(2);
  });

  it("should wait while session is explicitly busy in the status map", async () => {
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "busy" } } },
        { data: { "session-1": { type: "busy" } } },
        { data: {} }, // session removed from map → idle
        { data: {} }, // still gone → 2nd consecutive idle
      ],
    });

    const result = await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
    });

    expect(result).toBe("idle");
    // 2 busy polls, then 2 missing-from-map polls (= idle) → done
    expect(client.session.status).toHaveBeenCalledTimes(4);
  });

  it("should throw AuthExpiredError when status returns auth error", async () => {
    const client = makeClient({
      statusResults: [
        { data: undefined, error: { status: 401, message: "Unauthorized" } },
      ],
    });

    await expect(
      pollForIdle(client, "session-1", { pollIntervalMs: 1, maxTimeoutMs: 5000 }),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw AuthExpiredError when status throws auth error", async () => {
    const client = makeClient({
      statusError: { status: 403, message: "Forbidden" },
    });

    await expect(
      pollForIdle(client, "session-1", { pollIntervalMs: 1, maxTimeoutMs: 5000 }),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should reset idle count on transient status errors and keep trying", async () => {
    let callCount = 0;
    const client = makeClient();
    (client.session.status as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return { error: "transient network error" };
      return { data: { "session-1": { type: "idle" as const } } };
    });

    const result = await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
    });

    // First call: error → reset idle count
    // Second + Third: idle → 2 consecutive → done
    expect(result).toBe("idle");
  });

  it("should call verbose callback on first idle detection", async () => {
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "idle" } } },
      ],
    });
    const verbose = vi.fn();

    await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
      verbose,
    });

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("idle, confirming"))).toBe(true);
  });

  it("should respect custom idlePollsRequired", async () => {
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "idle" } } },
      ],
    });

    const result = await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
      idlePollsRequired: 3,
    });

    expect(result).toBe("idle");
    expect(client.session.status).toHaveBeenCalledTimes(3);
  });

  it("should pass directory to status() query, defaulting to process.cwd()", async () => {
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "idle" } } },
      ],
    });

    await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
    });

    // Every status() call should include query.directory
    const statusMock = client.session.status as ReturnType<typeof vi.fn>;
    for (const call of statusMock.mock.calls) {
      expect(call[0]).toEqual({ query: { directory: process.cwd() } });
    }
  });

  it("should pass custom directory to status() query", async () => {
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "idle" } } },
      ],
    });

    await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
      directory: "/custom/project/dir",
    });

    const statusMock = client.session.status as ReturnType<typeof vi.fn>;
    for (const call of statusMock.mock.calls) {
      expect(call[0]).toEqual({ query: { directory: "/custom/project/dir" } });
    }
  });

  it("should log diagnostic info on first successful poll when verbose", async () => {
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "busy" }, "other-session": { type: "idle" } } },
        { data: { "session-1": { type: "idle" } } },
        { data: { "session-1": { type: "idle" } } },
      ],
    });
    const verbose = vi.fn();

    await pollForIdle(client, "session-1", {
      pollIntervalMs: 1,
      maxTimeoutMs: 5000,
      verbose,
    });

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    const diagnosticCall = calls.find((c) => c.includes("First status poll"));
    expect(diagnosticCall).toBeDefined();
    expect(diagnosticCall).toContain("session-1");
    expect(diagnosticCall).toContain("has our session=true");
  });
});

// ── extractFilesFromToolHistory ──────────────────────────────────────────

describe("extractFilesFromToolHistory", () => {
  it("should extract .md file paths from patch parts", () => {
    const messages = [
      {
        info: { role: "assistant" },
        parts: [
          { type: "patch", files: ["docs/auth.md", "docs/api.md"] } as MessagePart,
        ],
      },
    ];

    const result = extractFilesFromToolHistory(messages);

    expect(result).toEqual(["docs/api.md", "docs/auth.md"]);
  });

  it("should deduplicate files across messages", () => {
    const messages = [
      {
        info: { role: "assistant" },
        parts: [
          { type: "patch", files: ["docs/auth.md"] } as MessagePart,
        ],
      },
      {
        info: { role: "assistant" },
        parts: [
          { type: "patch", files: ["docs/auth.md", "docs/api.md"] } as MessagePart,
        ],
      },
    ];

    const result = extractFilesFromToolHistory(messages);

    expect(result).toEqual(["docs/api.md", "docs/auth.md"]);
  });

  it("should only include .md files", () => {
    const messages = [
      {
        info: { role: "assistant" },
        parts: [
          { type: "patch", files: ["docs/auth.md", "src/auth.ts", "README.txt"] } as MessagePart,
        ],
      },
    ];

    const result = extractFilesFromToolHistory(messages);

    expect(result).toEqual(["docs/auth.md"]);
  });

  it("should return empty array when no patch parts exist", () => {
    const messages = [
      {
        info: { role: "assistant" },
        parts: [
          { type: "text", text: "Here is the result" } as MessagePart,
          { type: "tool", tool: "edit" } as MessagePart,
        ],
      },
    ];

    const result = extractFilesFromToolHistory(messages);

    expect(result).toEqual([]);
  });

  it("should return empty array for empty messages", () => {
    const result = extractFilesFromToolHistory([]);

    expect(result).toEqual([]);
  });

  it("should skip non-string entries in files array", () => {
    const messages = [
      {
        info: { role: "assistant" },
        parts: [
          { type: "patch", files: ["docs/auth.md", 42 as unknown as string, null as unknown as string] } as MessagePart,
        ],
      },
    ];

    const result = extractFilesFromToolHistory(messages);

    expect(result).toEqual(["docs/auth.md"]);
  });

  it("should return sorted results", () => {
    const messages = [
      {
        info: { role: "assistant" },
        parts: [
          { type: "patch", files: ["docs/z-file.md", "docs/a-file.md", "docs/m-file.md"] } as MessagePart,
        ],
      },
    ];

    const result = extractFilesFromToolHistory(messages);

    expect(result).toEqual(["docs/a-file.md", "docs/m-file.md", "docs/z-file.md"]);
  });
});

// ── promptAndWait ────────────────────────────────────────────────────────

describe("promptAndWait", () => {
  it("should call promptAsync, poll for idle, then read messages", async () => {
    const client = makeClient();

    const result = await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "Generate docs" }],
      { pollIntervalMs: 1, maxTimeoutMs: 5000 },
    );

    // promptAsync was called
    expect(client.session.promptAsync).toHaveBeenCalledTimes(1);
    const promptCall = (client.session.promptAsync as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(promptCall.path.id).toBe("session-1");
    expect(promptCall.body.parts[0].text).toBe("Generate docs");

    // status was polled
    expect(client.session.status).toHaveBeenCalled();

    // messages were read
    expect(client.session.messages).toHaveBeenCalledWith({ path: { id: "session-1" } });

    // Result contains the text parts
    expect(result).toEqual([
      { type: "text", text: '{ "filesWritten": ["doc.md"] }' },
    ]);
  });

  it("should pass agent option to promptAsync", async () => {
    const client = makeClient();

    await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { agent: "hemline-doc", pollIntervalMs: 1, maxTimeoutMs: 5000 },
    );

    const promptCall = (client.session.promptAsync as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(promptCall.body.agent).toBe("hemline-doc");
  });

  it("should throw when promptAsync returns an error", async () => {
    const client = makeClient({
      promptAsyncResult: { data: undefined, error: "Bad request" },
    });

    await expect(
      promptAndWait(client, "session-1", [{ type: "text", text: "test" }], {
        pollIntervalMs: 1,
        maxTimeoutMs: 5000,
      }),
    ).rejects.toThrow("Prompt rejected");
  });

  it("should throw when promptAsync throws", async () => {
    const client = makeClient({
      promptAsyncError: new Error("Network failure"),
    });

    await expect(
      promptAndWait(client, "session-1", [{ type: "text", text: "test" }], {
        pollIntervalMs: 1,
        maxTimeoutMs: 5000,
      }),
    ).rejects.toThrow("Network failure");
  });

  it("should throw AuthExpiredError when promptAsync returns auth error", async () => {
    const client = makeClient({
      promptAsyncResult: { data: undefined, error: { status: 401, message: "Unauthorized" } },
    });

    await expect(
      promptAndWait(client, "session-1", [{ type: "text", text: "test" }], {
        pollIntervalMs: 1,
        maxTimeoutMs: 5000,
      }),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should throw AuthExpiredError when promptAsync throws auth error", async () => {
    const client = makeClient({
      promptAsyncError: { status: 403, message: "Forbidden" },
    });

    await expect(
      promptAndWait(client, "session-1", [{ type: "text", text: "test" }], {
        pollIntervalMs: 1,
        maxTimeoutMs: 5000,
      }),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should return empty array when no assistant message found", async () => {
    const client = makeClient({
      messagesResult: {
        data: [
          { info: { role: "user" }, parts: [{ type: "text", text: "hello" }] },
        ],
        error: undefined,
      },
    });

    const result = await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { pollIntervalMs: 1, maxTimeoutMs: 5000 },
    );

    expect(result).toEqual([]);
  });

  it("should throw AuthExpiredError when messages throws auth error", async () => {
    const client = makeClient({
      messagesError: { status: 401, message: "Unauthorized" },
    });

    await expect(
      promptAndWait(client, "session-1", [{ type: "text", text: "test" }], {
        pollIntervalMs: 1,
        maxTimeoutMs: 5000,
      }),
    ).rejects.toThrow(AuthExpiredError);
  });

  it("should call verbose callback during the flow", async () => {
    const client = makeClient();
    const verbose = vi.fn();

    await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { verbose, pollIntervalMs: 1, maxTimeoutMs: 5000 },
    );

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("Sending prompt"))).toBe(true);
    expect(calls.some((c) => c.includes("Response received"))).toBe(true);
  });

  // ── Timeout recovery ──────────────────────────────────────────────────

  it("should recover files from tool history on timeout", async () => {
    // Status always returns busy → timeout
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "busy" } } },
      ],
      messagesResult: {
        data: [
          {
            info: { role: "assistant" },
            parts: [
              { type: "patch", files: ["auth/overview.md", "auth/api.md"] },
              { type: "text", text: "I wrote some files" },
            ],
          },
        ],
        error: undefined,
      },
    });
    const verbose = vi.fn();

    const result = await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { verbose, pollIntervalMs: 1, maxTimeoutMs: 10 },
    );

    // Should return a synthetic text part with recovered file paths
    expect(result).toHaveLength(1);
    expect(result[0].type).toBe("text");
    const parsed = JSON.parse(result[0].text!);
    expect(parsed.filesWritten).toEqual(["auth/api.md", "auth/overview.md"]);

    // Verbose should mention recovery
    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("timed out"))).toBe(true);
    expect(calls.some((c) => c.includes("Recovered 2 file(s)"))).toBe(true);
  });

  it("should return response parts on timeout when no files recovered from tool history", async () => {
    const client = makeClient({
      statusResults: [
        { data: { "session-1": { type: "busy" } } },
      ],
      messagesResult: {
        data: [
          {
            info: { role: "assistant" },
            parts: [
              { type: "text", text: "I was working on it..." },
            ],
          },
        ],
        error: undefined,
      },
    });
    const verbose = vi.fn();

    const result = await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { verbose, pollIntervalMs: 1, maxTimeoutMs: 10 },
    );

    // Should return the existing response parts (even though timed out)
    expect(result).toEqual([
      { type: "text", text: "I was working on it..." },
    ]);

    const calls = verbose.mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes("No files recovered"))).toBe(true);
  });

  it("should thread directory option to pollForIdle / status()", async () => {
    const client = makeClient();

    await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { pollIntervalMs: 1, maxTimeoutMs: 5000, directory: "/my/project" },
    );

    // status() should have been called with the directory
    const statusMock = client.session.status as ReturnType<typeof vi.fn>;
    expect(statusMock).toHaveBeenCalled();
    for (const call of statusMock.mock.calls) {
      expect(call[0]).toEqual({ query: { directory: "/my/project" } });
    }
  });

  it("should find the last assistant message (not first)", async () => {
    const client = makeClient({
      messagesResult: {
        data: [
          {
            info: { role: "assistant" },
            parts: [{ type: "text", text: "old response" }],
          },
          {
            info: { role: "user" },
            parts: [{ type: "text", text: "user message" }],
          },
          {
            info: { role: "assistant" },
            parts: [{ type: "text", text: '{ "filesWritten": ["latest.md"] }' }],
          },
        ],
        error: undefined,
      },
    });

    const result = await promptAndWait(
      client,
      "session-1",
      [{ type: "text", text: "test" }],
      { pollIntervalMs: 1, maxTimeoutMs: 5000 },
    );

    expect(result).toEqual([
      { type: "text", text: '{ "filesWritten": ["latest.md"] }' },
    ]);
  });
});
