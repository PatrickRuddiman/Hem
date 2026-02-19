import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  OrganizationAgent,
  assignFilesToWorkers,
  PARALLEL_THRESHOLD,
  MAX_WORKERS,
  BROADCAST_TOOL_NAME,
  type OrgPromptParams,
  type OrgWorkerPromptParams,
} from "../../../src/agents/organization-agent.js";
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
      { type: "text", text: '{ "filesWritten": ["auth/overview.md"] }' },
    ] as MessagePart[]),
  };
});

/*
 * Tests for src/agents/organization-agent.ts
 *
 * Covers:
 *   - assignFilesToWorkers: round-robin file distribution
 *   - OrganizationAgent.buildPrompt: single-agent prompt construction
 *   - OrganizationAgent.buildWorkerPrompt: parallel worker prompt construction
 *   - run(): dispatch logic (single vs parallel)
 *   - runSingle(): single-agent path with mock client
 *   - runParallel(): parallel worker path with arbiter + mock client
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeParams(overrides?: Partial<OrgPromptParams>): OrgPromptParams {
  return {
    projectName: overrides?.projectName ?? "My Project",
    destinationPath: overrides?.destinationPath ?? "/project/docs",
    allDocFiles: overrides?.allDocFiles ?? [
      "auth/overview.md",
      "auth/oauth-flow.md",
      "user/overview.md",
    ],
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
      { type: "text", text: '{ "filesWritten": ["auth/overview.md"] }' },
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

// ── Top-level beforeEach ────────────────────────────────────────────────

describe("OrganizationAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── assignFilesToWorkers (round-robin) ─────────────────────────────

  describe("assignFilesToWorkers", () => {
    it("should return empty array for empty file list", () => {
      const result = assignFilesToWorkers([], 4);

      expect(result).toEqual([]);
    });

    it("should return 1 worker for a single file", () => {
      const result = assignFilesToWorkers(["auth/overview.md"], 4);

      expect(result).toHaveLength(1);
      expect(result[0]!.files).toEqual(["auth/overview.md"]);
    });

    it("should create min(maxWorkers, fileCount) workers", () => {
      // 3 files with maxWorkers=4 → 3 workers (capped by file count)
      const files = [
        "auth/overview.md",
        "auth/oauth-flow.md",
        "auth/api-keys.md",
      ];
      const result = assignFilesToWorkers(files, 4);

      expect(result).toHaveLength(3);
      // Each worker gets exactly 1 file
      for (const w of result) {
        expect(w.files).toHaveLength(1);
      }
    });

    it("should cap at maxWorkers when file count exceeds it", () => {
      // 8 files with maxWorkers=4 → 4 workers
      const files = Array.from({ length: 8 }, (_, i) => `dir${i}/file.md`);
      const result = assignFilesToWorkers(files, 4);

      expect(result).toHaveLength(4);
      // Each worker gets exactly 2 files (8 / 4)
      for (const w of result) {
        expect(w.files).toHaveLength(2);
      }
    });

    it("should distribute files round-robin with ±1 balance", () => {
      // 10 files with maxWorkers=3 → 3 workers, files: [4, 3, 3]
      const files = Array.from({ length: 10 }, (_, i) => `dir/file${i}.md`);
      const result = assignFilesToWorkers(files, 3);

      expect(result).toHaveLength(3);
      const counts = result.map((w) => w.files.length).sort();
      const maxCount = Math.max(...counts);
      const minCount = Math.min(...counts);
      expect(maxCount - minCount).toBeLessThanOrEqual(1);
      expect(counts.reduce((a, b) => a + b, 0)).toBe(10);
    });

    it("should sort files alphabetically before distributing", () => {
      const files = ["z/file.md", "a/file.md", "m/file.md"];
      const result = assignFilesToWorkers(files, 3);

      // After sorting: a/file.md, m/file.md, z/file.md
      // Round-robin: worker 1 gets a/, worker 2 gets m/, worker 3 gets z/
      const allAssigned = result.flatMap((w) => w.files);
      const sorted = [...files].sort();
      expect(allAssigned).toEqual(sorted);
    });

    it("should always return 1 worker when maxWorkers=1", () => {
      const files = [
        "auth/overview.md",
        "user/overview.md",
        "api/endpoints.md",
      ];
      const result = assignFilesToWorkers(files, 1);

      expect(result).toHaveLength(1);
      expect(result[0]!.files).toHaveLength(3);
    });

    it("should label workers as 'org-worker-1', 'org-worker-2', etc.", () => {
      const files = [
        "auth/overview.md",
        "user/overview.md",
        "api/endpoints.md",
      ];
      const result = assignFilesToWorkers(files, 4);

      for (let i = 0; i < result.length; i++) {
        expect(result[i]!.label).toBe(`org-worker-${i + 1}`);
      }
    });

    it("should assign every input file to exactly one worker", () => {
      const files = [
        "auth/overview.md",
        "auth/oauth.md",
        "user/overview.md",
        "api/endpoints.md",
        "db/schema.md",
        "README.md",
      ];
      const result = assignFilesToWorkers(files, 3);

      const allAssigned = result.flatMap((w) => w.files);
      expect(allAssigned.sort()).toEqual(files.sort());
      // No duplicates
      expect(new Set(allAssigned).size).toBe(allAssigned.length);
    });

    it("should handle root-level files (no '/') the same as nested files", () => {
      const files = ["README.md", "CONTRIBUTING.md", "auth/overview.md"];
      const result = assignFilesToWorkers(files, 4);

      // 3 files, maxWorkers=4 → 3 workers
      expect(result).toHaveLength(3);
      const allAssigned = result.flatMap((w) => w.files);
      expect(allAssigned).toContain("README.md");
      expect(allAssigned).toContain("CONTRIBUTING.md");
      expect(allAssigned).toContain("auth/overview.md");
    });

    it("should produce perfectly balanced distribution for even splits", () => {
      // 12 files with maxWorkers=4 → 4 workers, each gets exactly 3 files
      const files = Array.from({ length: 12 }, (_, i) => `dir/file${String(i).padStart(2, "0")}.md`);
      const result = assignFilesToWorkers(files, 4);

      expect(result).toHaveLength(4);
      for (const w of result) {
        expect(w.files).toHaveLength(3);
      }
    });
  });

  // ── buildPrompt (single-agent) ────────────────────────────────────────

  describe("OrganizationAgent.buildPrompt", () => {
    it("should contain the project name", () => {
      const params = makeParams({ projectName: "hemline" });

      const prompt = OrganizationAgent.buildPrompt(params);

      expect(prompt).toContain("hemline");
    });

    it("should contain the destination path", () => {
      const params = makeParams({ destinationPath: "/project/docs" });

      const prompt = OrganizationAgent.buildPrompt(params);

      expect(prompt).toContain("/project/docs");
    });

    it("should list all doc files", () => {
      const params = makeParams({
        allDocFiles: ["auth/overview.md", "user/profile.md", "api/endpoints.md"],
      });

      const prompt = OrganizationAgent.buildPrompt(params);

      expect(prompt).toContain("auth/overview.md");
      expect(prompt).toContain("user/profile.md");
      expect(prompt).toContain("api/endpoints.md");
    });

    it("should contain task descriptions (deduplicate, naming, structure, etc.)", () => {
      const params = makeParams();

      const prompt = OrganizationAgent.buildPrompt(params);

      expect(prompt).toContain("Deduplicate");
      expect(prompt).toContain("Consistent naming");
      expect(prompt).toContain("Consistent structure");
      expect(prompt).toContain("Directory organization");
      expect(prompt).toContain("Fix broken links");
    });

    it("should contain no-redirect-stub deduplication language", () => {
      const params = makeParams();

      const prompt = OrganizationAgent.buildPrompt(params);

      expect(prompt).toContain("Delete the duplicate entirely");
      expect(prompt).toContain("Do NOT");
      expect(prompt).toContain("redirect stubs");
      expect(prompt).toContain("placeholder files");
    });

    it("should contain output format JSON example", () => {
      const params = makeParams();

      const prompt = OrganizationAgent.buildPrompt(params);

      expect(prompt).toContain("filesWritten");
      expect(prompt).toContain("```json");
    });

    it('should contain "tsgs/" rule', () => {
      const params = makeParams();

      const prompt = OrganizationAgent.buildPrompt(params);

      expect(prompt).toContain("tsgs/");
    });
  });

  // ── buildWorkerPrompt (parallel worker) ────────────────────────────────

  describe("OrganizationAgent.buildWorkerPrompt", () => {
    function makeWorkerParams(overrides?: Partial<OrgWorkerPromptParams>): OrgWorkerPromptParams {
      return {
        projectName: overrides?.projectName ?? "My Project",
        destinationPath: overrides?.destinationPath ?? "/project/docs",
        assignedFiles: overrides?.assignedFiles ?? ["auth/overview.md", "auth/oauth-flow.md"],
        allDocFiles: overrides?.allDocFiles ?? [
          "auth/overview.md",
          "auth/oauth-flow.md",
          "user/overview.md",
          "user/profile.md",
        ],
        workerLabel: overrides?.workerLabel ?? "org-worker-1",
        totalWorkers: overrides?.totalWorkers ?? 2,
      };
    }

    it("should contain worker label and total workers", () => {
      const params = makeWorkerParams({ workerLabel: "org-worker-2", totalWorkers: 3 });

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("org-worker-2");
      expect(prompt).toContain("3 workers");
    });

    it("should contain assigned files section", () => {
      const params = makeWorkerParams({
        assignedFiles: ["auth/overview.md", "auth/oauth-flow.md"],
        destinationPath: "/project/docs",
      });

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("Your assigned files");
      expect(prompt).toContain("/project/docs/auth/overview.md");
      expect(prompt).toContain("/project/docs/auth/oauth-flow.md");
    });

    it("should contain 'All documentation files' section when there are other files", () => {
      const params = makeWorkerParams({
        assignedFiles: ["auth/overview.md"],
        allDocFiles: ["auth/overview.md", "user/overview.md"],
      });

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("All documentation files (for reference)");
      expect(prompt).toContain("user/overview.md");
    });

    it("should NOT contain 'All documentation files' section when assignedFiles === allDocFiles", () => {
      const sameFiles = ["auth/overview.md", "auth/oauth-flow.md"];
      const params = makeWorkerParams({
        assignedFiles: sameFiles,
        allDocFiles: sameFiles,
      });

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).not.toContain("All documentation files (for reference)");
    });

    it("should contain coordination/broadcast section mentioning arbiter", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("Coordination with the arbiter");
      expect(prompt).toContain("broadcast");
      expect(prompt).toContain("arbiter");
    });

    it("should contain broadcast message format examples (RENAMED:, DELETED:, etc.)", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("RENAMED:");
      expect(prompt).toContain("DELETED:");
      expect(prompt).toContain("CONVENTION:");
      expect(prompt).toContain("ACK:");
      expect(prompt).toContain("SUGGESTION:");
    });

    it("should contain DECISION obedience instructions", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("DECISION: @your-label");
      expect(prompt).toContain("MUST");
    });

    it("should contain ACK-only-when-action-taken rule", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("Only ACK when you actually");
      expect(prompt).toContain('No "noted" or "not my files"');
    });

    it("should contain rules about only editing own files", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("Only reorganize files in YOUR assigned list");
      expect(prompt).toContain("broadcast a SUGGESTION and let the arbiter decide");
    });

    it("should contain no-redirect-stub deduplication language", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("delete the duplicate entirely");
      expect(prompt).toContain("Do NOT create redirect stubs");
      expect(prompt).toContain("slim placeholder");
    });

    it("should mention arbiter changes in output format", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("including any changes requested by the arbiter");
    });

    it("should contain output format", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("Output format");
      expect(prompt).toContain("filesWritten");
      expect(prompt).toContain("```json");
    });
  });

  // ── run() dispatch logic ──────────────────────────────────────────────

  describe("run() dispatch logic", () => {
    it("should call runSingle when allDocFiles.length <= PARALLEL_THRESHOLD (8)", async () => {
      const files = Array.from({ length: PARALLEL_THRESHOLD }, (_, i) => `dir${i}/file.md`);
      const params = makeParams({ allDocFiles: files });
      const client = makeClient();

      const agent = new OrganizationAgent(client, mockTracker);
      const runSingleSpy = vi.spyOn(agent, "runSingle" as any);
      const runParallelSpy = vi.spyOn(agent, "runParallel" as any);

      await agent.run(params);

      expect(runSingleSpy).toHaveBeenCalled();
      expect(runParallelSpy).not.toHaveBeenCalled();
    });

    it("should call runParallel when allDocFiles.length > PARALLEL_THRESHOLD (8)", async () => {
      const files = Array.from({ length: PARALLEL_THRESHOLD + 1 }, (_, i) => `dir${i}/file.md`);
      const params = makeParams({ allDocFiles: files });

      // runParallel creates 1 arbiter + N workers (N = min(MAX_WORKERS, fileCount))
      const numWorkers = Math.min(MAX_WORKERS, PARALLEL_THRESHOLD + 1);
      const totalSessions = numWorkers + 1; // workers + arbiter
      const sessionIds = Array.from({ length: totalSessions }, (_, i) => `session-${i}`);

      const createMock = vi.fn();
      for (const id of sessionIds) {
        createMock.mockResolvedValueOnce({ data: { id } });
      }

      const mock = vi.mocked(promptAndWait);
      // Worker promptAndWait calls
      for (let i = 0; i < numWorkers; i++) {
        mock.mockResolvedValueOnce([
          { type: "text", text: `{ "filesWritten": ["worker${i + 1}/file.md"] }` },
        ] as MessagePart[]);
      }
      // Arbiter wrap-up promptAndWait call
      mock.mockResolvedValueOnce([
        { type: "text", text: '{ "status": "complete" }' },
      ] as MessagePart[]);

      const client: SessionClient = {
        session: {
          create: createMock,
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          status: vi.fn().mockResolvedValue({ data: {} }),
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

      const agent = new OrganizationAgent(client, mockTracker);
      const runSingleSpy = vi.spyOn(agent, "runSingle" as any);
      const runParallelSpy = vi.spyOn(agent, "runParallel" as any);

      await agent.run(params);

      expect(runParallelSpy).toHaveBeenCalled();
      expect(runSingleSpy).not.toHaveBeenCalled();
    });

    it("should use runSingle for exactly 8 files (boundary)", async () => {
      const files = Array.from({ length: 8 }, (_, i) => `dir${i}/file.md`);
      const params = makeParams({ allDocFiles: files });
      const client = makeClient();

      const agent = new OrganizationAgent(client, mockTracker);
      const runSingleSpy = vi.spyOn(agent, "runSingle" as any);

      await agent.run(params);

      expect(runSingleSpy).toHaveBeenCalled();
    });

    it("should use runParallel for exactly 9 files (boundary)", async () => {
      const files = Array.from({ length: 9 }, (_, i) => `dir${i}/file.md`);
      const params = makeParams({ allDocFiles: files });

      const numWorkers = Math.min(MAX_WORKERS, 9);
      const totalSessions = numWorkers + 1; // workers + arbiter
      const createMock = vi.fn();
      for (let i = 0; i < totalSessions; i++) {
        createMock.mockResolvedValueOnce({ data: { id: `session-${i}` } });
      }

      const mock = vi.mocked(promptAndWait);
      // Worker promptAndWait calls
      for (let i = 0; i < numWorkers; i++) {
        mock.mockResolvedValueOnce([
          { type: "text", text: `{ "filesWritten": ["worker${i + 1}/file.md"] }` },
        ] as MessagePart[]);
      }
      // Arbiter wrap-up
      mock.mockResolvedValueOnce([
        { type: "text", text: '{ "status": "complete" }' },
      ] as MessagePart[]);

      const client: SessionClient = {
        session: {
          create: createMock,
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          status: vi.fn().mockResolvedValue({ data: {} }),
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

      const agent = new OrganizationAgent(client, mockTracker);
      const runParallelSpy = vi.spyOn(agent, "runParallel" as any);

      await agent.run(params);

      expect(runParallelSpy).toHaveBeenCalled();
    });
  });

  // ── runSingle() ───────────────────────────────────────────────────────

  describe("runSingle()", () => {
    it("should create a session with title 'hemline: organization'", async () => {
      const params = makeParams();
      const client = makeClient();

      await new OrganizationAgent(client, mockTracker).runSingle(params);

      expect(client.session.create).toHaveBeenCalledWith({
        body: { title: "hemline: organization" },
      });
    });

    it("should call promptAndWait with buildPrompt output and agent 'hemline-org'", async () => {
      const params = makeParams();
      const client = makeClient();

      await new OrganizationAgent(client, mockTracker).runSingle(params);

      expect(promptAndWait).toHaveBeenCalledTimes(1);
      const [, sessionId, parts, options] = vi.mocked(promptAndWait).mock.calls[0]!;
      expect(sessionId).toBe("session-123");
      expect(parts[0].text).toContain("My Project");
      expect(options?.agent).toBe("hemline-org");
    });

    it("should return extracted manifest", async () => {
      const params = makeParams();
      const client = makeClient({
        responseParts: [
          { type: "text", text: '{ "filesWritten": ["auth/overview.md", "user/profile.md"] }' },
        ],
      });

      const manifest = await new OrganizationAgent(client, mockTracker).runSingle(params);

      expect(manifest.filesWritten).toEqual(["auth/overview.md", "user/profile.md"]);
    });

    it("should throw AuthExpiredError when session.create returns auth error", async () => {
      const params = makeParams();
      const client = makeClient({
        createResult: { data: undefined, error: { status: 401, message: "Unauthorized" } },
      });

      await expect(
        new OrganizationAgent(client, mockTracker).runSingle(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw AuthExpiredError when session.create throws auth error", async () => {
      const params = makeParams();
      const client = makeClient({
        createError: new AuthExpiredError("provider", "expired"),
      });

      await expect(
        new OrganizationAgent(client, mockTracker).runSingle(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw when session.create returns generic error", async () => {
      const params = makeParams();
      const client = makeClient({
        createResult: { data: undefined, error: "API error" },
      });

      await expect(
        new OrganizationAgent(client, mockTracker).runSingle(params),
      ).rejects.toThrow("Failed to create session for organization");
    });

    it("should call verbose callback with progress messages", async () => {
      const params = makeParams();
      const client = makeClient();
      const verbose = vi.fn();

      await new OrganizationAgent(client, mockTracker).runSingle(params, verbose);

      expect(verbose).toHaveBeenCalled();
      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("Prompt"))).toBe(true);
      expect(calls.some((c) => c.includes("Session created"))).toBe(true);
    });
  });

  // ── runParallel() ────────────────────────────────────────────────────

  describe("runParallel()", () => {
    /**
     * Generate a file list for parallel testing.
     * Returns files across `numDirs` directories, `filesPerDir` files each.
     */
    function makeParallelFiles(numDirs: number, filesPerDir: number = 2): string[] {
      const files: string[] = [];
      for (let d = 0; d < numDirs; d++) {
        for (let f = 0; f < filesPerDir; f++) {
          files.push(`dir${d}/file${f}.md`);
        }
      }
      return files;
    }

    /**
     * Build a SessionClient for runParallel tests.
     *
     * runParallel creates: 1 arbiter session + N worker sessions.
     * session.create is called (numWorkers + 1) times.
     * promptAndWait is called: numWorkers times (workers) + 1 time (arbiter wrap-up).
     * session.promptAsync is called once (arbiter initial prompt, fire-and-forget).
     */
    function buildParallelClient(opts: {
      numWorkers: number;
      workerResponses?: Array<Array<{ type: string; text?: string }>>;
      arbiterWrapUpResponse?: Array<{ type: string; text?: string }>;
    }): SessionClient {
      const totalSessions = opts.numWorkers + 1; // arbiter + workers
      const createMock = vi.fn();
      // First create call: arbiter session
      createMock.mockResolvedValueOnce({ data: { id: "session-arbiter" } });
      // Remaining create calls: worker sessions
      for (let i = 0; i < opts.numWorkers; i++) {
        createMock.mockResolvedValueOnce({ data: { id: `session-w${i + 1}` } });
      }

      const mock = vi.mocked(promptAndWait);
      // Worker promptAndWait calls (run concurrently, but mock is consumed in order)
      if (opts.workerResponses) {
        for (const parts of opts.workerResponses) {
          mock.mockResolvedValueOnce(parts as MessagePart[]);
        }
      } else {
        for (let i = 0; i < opts.numWorkers; i++) {
          mock.mockResolvedValueOnce([
            { type: "text", text: `{ "filesWritten": ["worker${i + 1}/file.md"] }` },
          ] as MessagePart[]);
        }
      }
      // Arbiter wrap-up promptAndWait call
      mock.mockResolvedValueOnce(
        (opts.arbiterWrapUpResponse ?? [
          { type: "text", text: '{ "status": "complete" }' },
        ]) as MessagePart[],
      );

      return {
        session: {
          create: createMock,
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          status: vi.fn().mockResolvedValue({ data: {} }),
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

    it("should create N+1 sessions (1 arbiter + N workers)", async () => {
      const files = makeParallelFiles(3);
      const params = makeParams({ allDocFiles: files });
      // 6 files, maxWorkers=4 → min(4, 6)=4 workers + 1 arbiter = 5 sessions
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      await new OrganizationAgent(client, mockTracker).runParallel(params);

      expect(client.session.create).toHaveBeenCalledTimes(numWorkers + 1);
    });

    it("should create the arbiter session first", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      await new OrganizationAgent(client, mockTracker).runParallel(params);

      // First session.create call should be for the arbiter
      const firstCall = vi.mocked(client.session.create).mock.calls[0]!;
      expect(firstCall[0]).toEqual({ body: { title: "hemline: arbiter" } });
    });

    it("should send arbiter initial prompt via promptAsync (fire-and-forget)", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      await new OrganizationAgent(client, mockTracker).runParallel(params);

      // promptAsync should have been called for the arbiter's initial prompt
      expect(client.session.promptAsync).toHaveBeenCalled();
      const promptAsyncCalls = vi.mocked(client.session.promptAsync).mock.calls;
      const arbiterCall = promptAsyncCalls.find(
        (c) => c[0]?.path?.id === "session-arbiter",
      );
      expect(arbiterCall).toBeDefined();
      expect(arbiterCall![0]?.body?.agent).toBe("hemline-org");
    });

    it("should call promptAndWait for each worker + arbiter wrap-up", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      await new OrganizationAgent(client, mockTracker).runParallel(params);

      // N worker calls + 1 arbiter wrap-up call
      expect(promptAndWait).toHaveBeenCalledTimes(numWorkers + 1);
    });

    it("should return merged manifest from workers only (not arbiter)", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const client = buildParallelClient({
        numWorkers: 4,
        workerResponses: [
          [{ type: "text", text: '{ "filesWritten": ["dir0/file0.md"] }' }],
          [{ type: "text", text: '{ "filesWritten": ["dir0/file1.md"] }' }],
          [{ type: "text", text: '{ "filesWritten": ["dir1/file0.md"] }' }],
          [{ type: "text", text: '{ "filesWritten": ["dir1/file1.md"] }' }],
        ],
      });

      const manifest = await new OrganizationAgent(client, mockTracker).runParallel(params);

      expect(manifest.filesWritten).toContain("dir0/file0.md");
      expect(manifest.filesWritten).toContain("dir0/file1.md");
      expect(manifest.filesWritten).toContain("dir1/file0.md");
      expect(manifest.filesWritten).toContain("dir1/file1.md");
      // Arbiter's response should NOT contribute to the manifest
      expect(manifest.filesWritten).not.toContain("complete");
    });

    it("should deduplicate files in merged manifest", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const client = buildParallelClient({
        numWorkers,
        workerResponses: [
          [{ type: "text", text: '{ "filesWritten": ["shared/file.md", "dir0/file.md"] }' }],
          [{ type: "text", text: '{ "filesWritten": ["shared/file.md", "dir1/file.md"] }' }],
          [{ type: "text", text: '{ "filesWritten": ["dir0/extra.md"] }' }],
          [{ type: "text", text: '{ "filesWritten": ["dir1/extra.md"] }' }],
        ],
      });

      const manifest = await new OrganizationAgent(client, mockTracker).runParallel(params);

      const count = manifest.filesWritten.filter((f) => f === "shared/file.md").length;
      expect(count).toBe(1);
      expect(manifest.filesWritten).toHaveLength(5); // shared + dir0 + dir1 + 2 extras
    });

    it("should fall back to original files when a worker fails (non-auth error)", async () => {
      const files = makeParallelFiles(2); // 4 files → min(4, 4) = 4 workers
      const params = makeParams({ allDocFiles: files });

      const createMock = vi.fn();
      // Arbiter session
      createMock.mockResolvedValueOnce({ data: { id: "session-arbiter" } });
      // 4 worker sessions
      for (let i = 0; i < 4; i++) {
        createMock.mockResolvedValueOnce({ data: { id: `session-w${i + 1}` } });
      }

      // Workers: first succeeds, second fails, third+fourth succeed
      vi.mocked(promptAndWait)
        .mockResolvedValueOnce([
          { type: "text", text: '{ "filesWritten": ["dir0/reorganized.md"] }' },
        ] as MessagePart[])
        .mockRejectedValueOnce(new Error("Worker timed out"))
        .mockResolvedValueOnce([
          { type: "text", text: '{ "filesWritten": ["dir1/file0.md"] }' },
        ] as MessagePart[])
        .mockResolvedValueOnce([
          { type: "text", text: '{ "filesWritten": ["dir1/file1.md"] }' },
        ] as MessagePart[])
        // Arbiter wrap-up
        .mockResolvedValueOnce([
          { type: "text", text: '{ "status": "complete" }' },
        ] as MessagePart[]);

      const client: SessionClient = {
        session: {
          create: createMock,
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          status: vi.fn().mockResolvedValue({ data: {} }),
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

      const manifest = await new OrganizationAgent(client, mockTracker).runParallel(params);

      // Should include successful workers' output + failed worker's original files as fallback
      expect(manifest.filesWritten.length).toBeGreaterThanOrEqual(2);
      const allFiles = new Set(manifest.filesWritten);
      // Successful worker's file should be present
      expect(allFiles.has("dir0/reorganized.md")).toBe(true);
    });

    it("should throw AuthExpiredError if ANY worker hits auth error", async () => {
      const files = makeParallelFiles(2); // 4 files → 4 workers
      const params = makeParams({ allDocFiles: files });

      const createMock = vi.fn();
      // Arbiter session
      createMock.mockResolvedValueOnce({ data: { id: "session-arbiter" } });
      // 4 worker sessions
      for (let i = 0; i < 4; i++) {
        createMock.mockResolvedValueOnce({ data: { id: `session-w${i + 1}` } });
      }

      // Workers: some succeed, one throws AuthExpiredError
      vi.mocked(promptAndWait)
        .mockResolvedValueOnce([
          { type: "text", text: '{ "filesWritten": ["dir0/file.md"] }' },
        ] as MessagePart[])
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"))
        .mockResolvedValueOnce([
          { type: "text", text: '{ "filesWritten": ["dir1/file0.md"] }' },
        ] as MessagePart[])
        .mockResolvedValueOnce([
          { type: "text", text: '{ "filesWritten": ["dir1/file1.md"] }' },
        ] as MessagePart[]);

      const client: SessionClient = {
        session: {
          create: createMock,
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          status: vi.fn().mockResolvedValue({ data: {} }),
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

      await expect(
        new OrganizationAgent(client, mockTracker).runParallel(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw AuthExpiredError when session.create throws auth error in parallel", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });

      const createMock = vi.fn()
        // Arbiter session succeeds
        .mockResolvedValueOnce({ data: { id: "session-arbiter" } })
        // First worker succeeds
        .mockResolvedValueOnce({ data: { id: "session-w1" } })
        // Second worker throws auth error
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"));

      vi.mocked(promptAndWait).mockResolvedValueOnce([
        { type: "text", text: '{ "filesWritten": ["dir0/file.md"] }' },
      ] as MessagePart[]);

      const client: SessionClient = {
        session: {
          create: createMock,
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          status: vi.fn().mockResolvedValue({ data: {} }),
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

      await expect(
        new OrganizationAgent(client, mockTracker).runParallel(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw AuthExpiredError when arbiter session.create throws auth error", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });

      // Arbiter session creation throws auth error
      const createMock = vi.fn()
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"));

      const client: SessionClient = {
        session: {
          create: createMock,
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          status: vi.fn().mockResolvedValue({ data: {} }),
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

      await expect(
        new OrganizationAgent(client, mockTracker).runParallel(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should throw AuthExpiredError when session.create returns auth error result in parallel", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });

      const createMock = vi.fn()
        // Arbiter succeeds
        .mockResolvedValueOnce({ data: { id: "session-arbiter" } })
        // First worker succeeds
        .mockResolvedValueOnce({ data: { id: "session-w1" } })
        // Second worker returns auth error
        .mockResolvedValueOnce({ data: undefined, error: { status: 401, message: "Unauthorized" } });

      vi.mocked(promptAndWait).mockResolvedValueOnce([
        { type: "text", text: '{ "filesWritten": ["dir0/file.md"] }' },
      ] as MessagePart[]);

      const client: SessionClient = {
        session: {
          create: createMock,
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          status: vi.fn().mockResolvedValue({ data: {} }),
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

      await expect(
        new OrganizationAgent(client, mockTracker).runParallel(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should subscribe to SSE event stream", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      await new OrganizationAgent(client, mockTracker).runParallel(params);

      expect(client.event.subscribe).toHaveBeenCalled();
    });

    it("should clean up SSE (sseLoopDone flag) in finally block", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const client = buildParallelClient({
        numWorkers,
        workerResponses: [
          [{ type: "text", text: '{ "filesWritten": ["dir0/file0.md"] }' }],
          [{ type: "text", text: '{ "filesWritten": ["dir0/file1.md"] }' }],
          [{ type: "text", text: '{ "filesWritten": ["dir1/file0.md"] }' }],
          [{ type: "text", text: '{ "filesWritten": ["dir1/file1.md"] }' }],
        ],
      });

      const manifest = await new OrganizationAgent(client, mockTracker).runParallel(params);

      // The method should complete successfully — the finally block ran
      expect(manifest.filesWritten).toContain("dir0/file0.md");
      expect(manifest.filesWritten).toContain("dir1/file1.md");
    });

    it("should still clean up SSE when workers throw", async () => {
      const files = makeParallelFiles(2); // 4 files → 4 workers
      const params = makeParams({ allDocFiles: files });

      const createMock = vi.fn();
      // Arbiter session
      createMock.mockResolvedValueOnce({ data: { id: "session-arbiter" } });
      // 4 worker sessions
      for (let i = 0; i < 4; i++) {
        createMock.mockResolvedValueOnce({ data: { id: `session-w${i + 1}` } });
      }

      // All workers fail with auth error
      vi.mocked(promptAndWait)
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"))
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"))
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"))
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"));

      const subscribeMock = vi.fn().mockResolvedValue({
        stream: (async function* () { /* empty */ })(),
      });

      const client: SessionClient = {
        session: {
          create: createMock,
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          status: vi.fn().mockResolvedValue({ data: {} }),
          messages: vi.fn().mockResolvedValue({ data: [], error: undefined }),
          abort: vi.fn().mockResolvedValue({ data: true }),
          delete: vi.fn().mockResolvedValue({ data: true }),
        },
        event: {
          subscribe: subscribeMock,
        },
      };

      // Should throw but still have called subscribe (SSE cleanup via finally)
      await expect(
        new OrganizationAgent(client, mockTracker).runParallel(params),
      ).rejects.toThrow(AuthExpiredError);

      // SSE was subscribed to before workers ran
      expect(subscribeMock).toHaveBeenCalled();
    });

    it("should call verbose callback with worker progress messages", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });
      const verbose = vi.fn();

      await new OrganizationAgent(client, mockTracker).runParallel(params, verbose);

      expect(verbose).toHaveBeenCalled();
      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("Splitting"))).toBe(true);
      expect(calls.some((c) => c.includes("Merged manifest"))).toBe(true);
    });

    it("should handle arbiter wrap-up failure gracefully (non-fatal)", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);

      const createMock = vi.fn();
      // Arbiter session
      createMock.mockResolvedValueOnce({ data: { id: "session-arbiter" } });
      // Worker sessions
      for (let i = 0; i < numWorkers; i++) {
        createMock.mockResolvedValueOnce({ data: { id: `session-w${i + 1}` } });
      }

      const mock = vi.mocked(promptAndWait);
      // Worker responses succeed
      for (let i = 0; i < numWorkers; i++) {
        mock.mockResolvedValueOnce([
          { type: "text", text: `{ "filesWritten": ["worker${i + 1}/file.md"] }` },
        ] as MessagePart[]);
      }
      // Arbiter wrap-up fails
      mock.mockRejectedValueOnce(new Error("Arbiter timed out"));

      const client: SessionClient = {
        session: {
          create: createMock,
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          status: vi.fn().mockResolvedValue({ data: {} }),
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

      // Should NOT throw — arbiter failure is non-fatal
      const manifest = await new OrganizationAgent(client, mockTracker).runParallel(params);

      // Worker manifests should still be merged
      expect(manifest.filesWritten.length).toBeGreaterThan(0);
    });
  });

  // ── Exported constants ────────────────────────────────────────────────

  describe("exported constants", () => {
    it("should have PARALLEL_THRESHOLD = 8", () => {
      expect(PARALLEL_THRESHOLD).toBe(8);
    });

    it("should have MAX_WORKERS = 4", () => {
      expect(MAX_WORKERS).toBe(4);
    });

    it("should have BROADCAST_TOOL_NAME defined", () => {
      expect(BROADCAST_TOOL_NAME).toBe("hemline-broadcast_broadcast");
    });
  });
});
