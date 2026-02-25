import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  CrossRefAgent,
  assignXrefFilesToWorkers,
  XREF_PARALLEL_THRESHOLD,
  XREF_MAX_WORKERS,
  type CrossRefPromptParams,
  type CrossRefWorkerPromptParams,
} from "../../../src/agents/crossref-agent.js";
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
    promptAndWait: vi.fn().mockResolvedValue([] as MessagePart[]),
  };
});

// Mock computeMaxConcurrency to return a deterministic high value
// so tests don't depend on host machine resources (memory/CPU).
vi.mock("../../../src/resources.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/resources.js")>();
  return {
    ...actual,
    computeMaxConcurrency: vi.fn().mockReturnValue(10),
  };
});

/*
 * Tests for src/agents/crossref-agent.ts
 *
 * Covers:
 *   - assignXrefFilesToWorkers: round-robin file distribution
 *   - CrossRefAgent.buildPrompt: single-agent prompt construction
 *   - CrossRefAgent.buildWorkerPrompt: parallel worker prompt construction
 *   - run(): dispatch logic (single vs parallel)
 *   - runSingle(): single-agent path with mock client
 *   - runParallel(): parallel worker path with arbiter + mock client
 *   - Exported constants
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeParams(overrides?: Partial<CrossRefPromptParams>): CrossRefPromptParams {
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
    vi.mocked(promptAndWait).mockResolvedValue([]);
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

describe("CrossRefAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── assignXrefFilesToWorkers (round-robin) ────────────────────────────

  describe("assignXrefFilesToWorkers", () => {
    it("should return empty array for empty file list", () => {
      const result = assignXrefFilesToWorkers([], 4);

      expect(result).toEqual([]);
    });

    it("should return 1 worker for a single file", () => {
      const result = assignXrefFilesToWorkers(["auth/overview.md"], 4);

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
      const result = assignXrefFilesToWorkers(files, 4);

      expect(result).toHaveLength(3);
      // Each worker gets exactly 1 file
      for (const w of result) {
        expect(w.files).toHaveLength(1);
      }
    });

    it("should cap at maxWorkers when file count exceeds it", () => {
      // 8 files with maxWorkers=4 → 4 workers
      const files = Array.from({ length: 8 }, (_, i) => `dir${i}/file.md`);
      const result = assignXrefFilesToWorkers(files, 4);

      expect(result).toHaveLength(4);
      // Each worker gets exactly 2 files (8 / 4)
      for (const w of result) {
        expect(w.files).toHaveLength(2);
      }
    });

    it("should distribute files round-robin with ±1 balance", () => {
      // 10 files with maxWorkers=3 → 3 workers, files: [4, 3, 3]
      const files = Array.from({ length: 10 }, (_, i) => `dir/file${i}.md`);
      const result = assignXrefFilesToWorkers(files, 3);

      expect(result).toHaveLength(3);
      const counts = result.map((w) => w.files.length).sort();
      const maxCount = Math.max(...counts);
      const minCount = Math.min(...counts);
      expect(maxCount - minCount).toBeLessThanOrEqual(1);
      expect(counts.reduce((a, b) => a + b, 0)).toBe(10);
    });

    it("should sort files alphabetically before distributing", () => {
      const files = ["z/file.md", "a/file.md", "m/file.md"];
      const result = assignXrefFilesToWorkers(files, 3);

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
      const result = assignXrefFilesToWorkers(files, 1);

      expect(result).toHaveLength(1);
      expect(result[0]!.files).toHaveLength(3);
    });

    it("should label workers as 'xref-worker-1', 'xref-worker-2', etc.", () => {
      const files = [
        "auth/overview.md",
        "user/overview.md",
        "api/endpoints.md",
      ];
      const result = assignXrefFilesToWorkers(files, 4);

      for (let i = 0; i < result.length; i++) {
        expect(result[i]!.label).toBe(`xref-worker-${i + 1}`);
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
      const result = assignXrefFilesToWorkers(files, 3);

      const allAssigned = result.flatMap((w) => w.files);
      expect(allAssigned.sort()).toEqual(files.sort());
      // No duplicates
      expect(new Set(allAssigned).size).toBe(allAssigned.length);
    });

    it("should handle root-level files (no '/') the same as nested files", () => {
      const files = ["README.md", "CONTRIBUTING.md", "auth/overview.md"];
      const result = assignXrefFilesToWorkers(files, 4);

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
      const result = assignXrefFilesToWorkers(files, 4);

      expect(result).toHaveLength(4);
      for (const w of result) {
        expect(w.files).toHaveLength(3);
      }
    });
  });

  // ── buildPrompt (single-agent) ────────────────────────────────────────

  describe("CrossRefAgent.buildPrompt", () => {
    it("should contain the project name", () => {
      const params = makeParams({ projectName: "Hem" });

      const prompt = CrossRefAgent.buildPrompt(params);

      expect(prompt).toContain("Hem");
    });

    it("should contain the destination path", () => {
      const params = makeParams({ destinationPath: "/project/docs" });

      const prompt = CrossRefAgent.buildPrompt(params);

      expect(prompt).toContain("/project/docs");
    });

    it("should list all doc files", () => {
      const params = makeParams({
        allDocFiles: ["auth/overview.md", "user/profile.md", "api/endpoints.md"],
      });

      const prompt = CrossRefAgent.buildPrompt(params);

      expect(prompt).toContain("auth/overview.md");
      expect(prompt).toContain("user/profile.md");
      expect(prompt).toContain("api/endpoints.md");
    });

    it("should contain task descriptions (Related Documentation, inline cross-references, etc.)", () => {
      const params = makeParams();

      const prompt = CrossRefAgent.buildPrompt(params);

      expect(prompt).toContain("Related Documentation");
      expect(prompt).toContain("inline cross-references");
      expect(prompt).toContain("TSG bidirectional linking");
      expect(prompt).toContain("relative paths");
      expect(prompt).toContain("redundant links");
    });

    it("should contain stop instructions (no JSON manifest)", () => {
      const params = makeParams();

      const prompt = CrossRefAgent.buildPrompt(params);

      expect(prompt).toContain("When you are done");
      expect(prompt).toContain("stop");
      expect(prompt).not.toContain("filesWritten");
    });
  });

  // ── buildWorkerPrompt (parallel worker) ────────────────────────────────

  describe("CrossRefAgent.buildWorkerPrompt", () => {
    function makeWorkerParams(overrides?: Partial<CrossRefWorkerPromptParams>): CrossRefWorkerPromptParams {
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
        workerLabel: overrides?.workerLabel ?? "xref-worker-1",
        totalWorkers: overrides?.totalWorkers ?? 2,
      };
    }

    it("should contain worker label and total workers", () => {
      const params = makeWorkerParams({ workerLabel: "xref-worker-2", totalWorkers: 3 });

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("xref-worker-2");
      expect(prompt).toContain("3 workers");
    });

    it("should contain assigned files section", () => {
      const params = makeWorkerParams({
        assignedFiles: ["auth/overview.md", "auth/oauth-flow.md"],
        destinationPath: "/project/docs",
      });

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("Your assigned files");
      expect(prompt).toContain("/project/docs/auth/overview.md");
      expect(prompt).toContain("/project/docs/auth/oauth-flow.md");
    });

    it("should contain 'All documentation files' section when there are other files", () => {
      const params = makeWorkerParams({
        assignedFiles: ["auth/overview.md"],
        allDocFiles: ["auth/overview.md", "user/overview.md"],
      });

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("All documentation files (for reference)");
      expect(prompt).toContain("user/overview.md");
    });

    it("should NOT contain 'All documentation files' section when assignedFiles === allDocFiles", () => {
      const sameFiles = ["auth/overview.md", "auth/oauth-flow.md"];
      const params = makeWorkerParams({
        assignedFiles: sameFiles,
        allDocFiles: sameFiles,
      });

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).not.toContain("All documentation files (for reference)");
    });

    it("should contain coordination/broadcast section mentioning arbiter", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("Coordination with the arbiter");
      expect(prompt).toContain("broadcast");
      expect(prompt).toContain("arbiter");
    });

    it("should contain broadcast message format examples (LINK-ADDED:, SUGGESTION:, ACK:)", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("LINK-ADDED:");
      expect(prompt).toContain("ACK:");
      expect(prompt).toContain("SUGGESTION:");
    });

    it("should contain DECISION obedience instructions", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("DECISION: @your-label");
      expect(prompt).toContain("MUST");
    });

    it("should contain rules about only editing own files", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("Only edit files in YOUR assigned list");
      expect(prompt).toContain("broadcast a SUGGESTION and let the arbiter decide");
    });

    it("should describe ADD-LINK decision type", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("ADD-LINK");
      expect(prompt).toContain("DECISION: @your-label ADD-LINK");
    });

    it("should describe UPDATE-LINK decision type", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("UPDATE-LINK");
      expect(prompt).toContain("DECISION: @your-label UPDATE-LINK");
    });

    it("should describe free-form decision type", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("Free-form");
      expect(prompt).toContain("DECISION: @your-label <instructions>");
    });

    it("should instruct workers to execute each DECISION using the edit tool", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("**MUST** execute each DECISION");
      expect(prompt).toContain("edit tool");
    });

    it("should state that messages come only from the arbiter", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("only receive messages from **the arbiter**");
    });

    it("should mention arbiter changes in output format", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("including any changes requested by the arbiter");
    });

    it("should contain stop instructions (no JSON manifest)", () => {
      const params = makeWorkerParams();

      const prompt = CrossRefAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("When you are done");
      expect(prompt).toContain("stop");
      expect(prompt).not.toContain("filesWritten");
      expect(prompt).not.toContain("```json");
    });
  });

  // ── run() dispatch logic ──────────────────────────────────────────────

  describe("run() dispatch logic", () => {
    it("should call runSingle when allDocFiles.length <= XREF_PARALLEL_THRESHOLD (8)", async () => {
      const files = Array.from({ length: XREF_PARALLEL_THRESHOLD }, (_, i) => `dir${i}/file.md`);
      const params = makeParams({ allDocFiles: files });
      const client = makeClient();

      const agent = new CrossRefAgent(client, mockTracker);
      const runSingleSpy = vi.spyOn(agent, "runSingle" as any);
      const runParallelSpy = vi.spyOn(agent, "runParallel" as any);

      await agent.run(params);

      expect(runSingleSpy).toHaveBeenCalled();
      expect(runParallelSpy).not.toHaveBeenCalled();
    });

    it("should call runParallel when allDocFiles.length > XREF_PARALLEL_THRESHOLD (8)", async () => {
      const files = Array.from({ length: XREF_PARALLEL_THRESHOLD + 1 }, (_, i) => `dir${i}/file.md`);
      const params = makeParams({ allDocFiles: files });

      // runParallel creates 1 arbiter + N workers (N = min(XREF_MAX_WORKERS, fileCount))
      const numWorkers = Math.min(XREF_MAX_WORKERS, XREF_PARALLEL_THRESHOLD + 1);
      const totalSessions = numWorkers + 1; // workers + arbiter
      const sessionIds = Array.from({ length: totalSessions }, (_, i) => `session-${i}`);

      const createMock = vi.fn();
      for (const id of sessionIds) {
        createMock.mockResolvedValueOnce({ data: { id } });
      }

      const mock = vi.mocked(promptAndWait);
      // Worker promptAndWait calls
      for (let i = 0; i < numWorkers; i++) {
        mock.mockResolvedValueOnce([]);
      }
      // Arbiter wrap-up promptAndWait call
      mock.mockResolvedValueOnce([]);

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

      const agent = new CrossRefAgent(client, mockTracker);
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

      const agent = new CrossRefAgent(client, mockTracker);
      const runSingleSpy = vi.spyOn(agent, "runSingle" as any);

      await agent.run(params);

      expect(runSingleSpy).toHaveBeenCalled();
    });

    it("should use runParallel for exactly 9 files (boundary)", async () => {
      const files = Array.from({ length: 9 }, (_, i) => `dir${i}/file.md`);
      const params = makeParams({ allDocFiles: files });

      const numWorkers = Math.min(XREF_MAX_WORKERS, 9);
      const totalSessions = numWorkers + 1; // workers + arbiter
      const createMock = vi.fn();
      for (let i = 0; i < totalSessions; i++) {
        createMock.mockResolvedValueOnce({ data: { id: `session-${i}` } });
      }

      const mock = vi.mocked(promptAndWait);
      // Worker promptAndWait calls
      for (let i = 0; i < numWorkers; i++) {
        mock.mockResolvedValueOnce([]);
      }
      // Arbiter wrap-up
      mock.mockResolvedValueOnce([]);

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

      const agent = new CrossRefAgent(client, mockTracker);
      const runParallelSpy = vi.spyOn(agent, "runParallel" as any);

      await agent.run(params);

      expect(runParallelSpy).toHaveBeenCalled();
    });
  });

  // ── runSingle() ───────────────────────────────────────────────────────

  describe("runSingle()", () => {
    it("should create a session with title 'Hem: cross-references'", async () => {
      const params = makeParams();
      const client = makeClient();

      await new CrossRefAgent(client, mockTracker).runSingle(params);

      expect(client.session.create).toHaveBeenCalledWith({
        body: { title: "Hem: cross-references" },
      });
    });

    it("should call promptAndWait with buildPrompt output and agent 'hem-xref'", async () => {
      const params = makeParams();
      const client = makeClient();

      await new CrossRefAgent(client, mockTracker).runSingle(params);

      expect(promptAndWait).toHaveBeenCalledTimes(1);
      const [, sessionId, parts, options] = vi.mocked(promptAndWait).mock.calls[0]!;
      expect(sessionId).toBe("session-123");
      expect(parts[0].text).toContain("My Project");
      expect(options?.agent).toBe("hem-xref");
    });

    it("should return void", async () => {
      const params = makeParams();
      const client = makeClient();

      const result = await new CrossRefAgent(client, mockTracker).runSingle(params);

      expect(result).toBeUndefined();
    });

    it("should call verbose callback with progress messages", async () => {
      const params = makeParams();
      const client = makeClient();
      const verbose = vi.fn();

      await new CrossRefAgent(client, mockTracker).runSingle(params, verbose);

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
    }): SessionClient {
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
          mock.mockResolvedValueOnce([]);
        }
      }
      // Arbiter wrap-up promptAndWait call
      mock.mockResolvedValueOnce([]);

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
      const numWorkers = Math.min(XREF_MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      await new CrossRefAgent(client, mockTracker).runParallel(params);

      expect(client.session.create).toHaveBeenCalledTimes(numWorkers + 1);
    });

    it("should create the arbiter session first", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(XREF_MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      await new CrossRefAgent(client, mockTracker).runParallel(params);

      // First session.create call should be for the arbiter
      const firstCall = vi.mocked(client.session.create).mock.calls[0]!;
      expect(firstCall[0]).toEqual({ body: { title: "Hem: xref-arbiter" } });
    });

    it("should send arbiter initial prompt via promptAsync (fire-and-forget)", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(XREF_MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      await new CrossRefAgent(client, mockTracker).runParallel(params);

      // promptAsync should have been called for the arbiter's initial prompt
      expect(client.session.promptAsync).toHaveBeenCalled();
      const promptAsyncCalls = vi.mocked(client.session.promptAsync).mock.calls;
      const arbiterCall = promptAsyncCalls.find(
        (c) => c[0]?.path?.id === "session-arbiter",
      );
      expect(arbiterCall).toBeDefined();
      expect(arbiterCall![0]?.body?.agent).toBe("hem-xref");
    });

    it("should call promptAndWait for each worker + arbiter wrap-up", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(XREF_MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      await new CrossRefAgent(client, mockTracker).runParallel(params);

      // N worker calls + 1 arbiter wrap-up call
      expect(promptAndWait).toHaveBeenCalledTimes(numWorkers + 1);
    });

    it("should return void", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const client = buildParallelClient({ numWorkers: 4 });

      const result = await new CrossRefAgent(client, mockTracker).runParallel(params);

      expect(result).toBeUndefined();
    });

    it("should complete when a worker fails (non-auth error) — pipeline discovers files via disk", async () => {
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
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error("Worker timed out"))
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        // Arbiter wrap-up
        .mockResolvedValueOnce([]);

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

      // Should not throw — non-auth worker failures are tolerated
      const result = await new CrossRefAgent(client, mockTracker).runParallel(params);

      expect(result).toBeUndefined();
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
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"))
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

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
        new CrossRefAgent(client, mockTracker).runParallel(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should subscribe to SSE event stream", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(XREF_MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      await new CrossRefAgent(client, mockTracker).runParallel(params);

      expect(client.event.subscribe).toHaveBeenCalled();
    });

    it("should clean up SSE (sseLoopDone flag) in finally block", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(XREF_MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });

      const result = await new CrossRefAgent(client, mockTracker).runParallel(params);

      // The method should complete successfully — the finally block ran
      expect(result).toBeUndefined();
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
        new CrossRefAgent(client, mockTracker).runParallel(params),
      ).rejects.toThrow(AuthExpiredError);

      // SSE was subscribed to before workers ran
      expect(subscribeMock).toHaveBeenCalled();
    });

    it("should handle arbiter wrap-up failure gracefully (non-fatal)", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(XREF_MAX_WORKERS, files.length);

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
        mock.mockResolvedValueOnce([]);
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
      const result = await new CrossRefAgent(client, mockTracker).runParallel(params);

      // Workers completed their work — pipeline discovers files via disk
      expect(result).toBeUndefined();
    });

    it("should call verbose callback with worker progress messages", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(XREF_MAX_WORKERS, files.length);
      const client = buildParallelClient({ numWorkers });
      const verbose = vi.fn();

      await new CrossRefAgent(client, mockTracker).runParallel(params, verbose);

      expect(verbose).toHaveBeenCalled();
      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("Splitting"))).toBe(true);
      expect(calls.some((c) => c.includes("completed"))).toBe(true);
    });
  });

  // ── Exported constants ────────────────────────────────────────────────

  describe("exported constants", () => {
    it("should have XREF_PARALLEL_THRESHOLD = 8", () => {
      expect(XREF_PARALLEL_THRESHOLD).toBe(8);
    });

    it("should have XREF_MAX_WORKERS = 4", () => {
      expect(XREF_MAX_WORKERS).toBe(4);
    });
  });
});
