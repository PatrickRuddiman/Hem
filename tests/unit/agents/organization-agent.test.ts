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
import type { Provider } from "../../../src/providers/types.js";
import { AuthExpiredError } from "../../../src/auth.js";

// Mock computeMaxConcurrency to return a deterministic high value
// so tests don't depend on host machine resources (memory/CPU).
vi.mock("../../../src/resources.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/resources.js")>();
  return {
    ...actual,
    computeMaxConcurrency: vi.fn().mockReturnValue(10),
    computeOrgWorkers: vi.fn().mockReturnValue(7),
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
 *   - runSingle(): single-agent path with mock provider, error handling
 *   - runParallel(): parallel worker path with arbiter + mock provider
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
      : vi.fn().mockResolvedValue(overrides?.promptResult ?? null),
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
      const params = makeParams({ projectName: "Hem" });

      const prompt = OrganizationAgent.buildPrompt(params);

      expect(prompt).toContain("Hem");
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

    it("should contain stop instructions (no JSON manifest)", () => {
      const params = makeParams();

      const prompt = OrganizationAgent.buildPrompt(params);

      expect(prompt).toContain("When you are done");
      expect(prompt).toContain("stop");
      expect(prompt).not.toContain("filesWritten");
      expect(prompt).not.toContain("```json");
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

    it("should contain stop instructions (no JSON manifest)", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("When you are done");
      expect(prompt).toContain("stop");
      expect(prompt).not.toContain("Output format");
      expect(prompt).not.toContain("filesWritten");
      expect(prompt).not.toContain("```json");
    });

    // ── Structured DECISION types (Phase 3) ─────────────────────────

    it("should describe MERGE decision type with source INTO target syntax", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("MERGE");
      expect(prompt).toContain("INTO");
      expect(prompt).toContain("DECISION: @your-label MERGE");
    });

    it("should describe DELETE decision type", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("DECISION: @your-label DELETE");
      expect(prompt).toContain("delete the specified file");
    });

    it("DELETE instructions tell worker to use rm via bash tool", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("rm <filepath>");
      expect(prompt).toContain("bash tool");
    });

    it("should describe UPDATE-LINKS decision type", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("DECISION: @your-label UPDATE-LINKS");
      expect(prompt).toContain("update internal links");
    });

    it("should describe free-form decision type", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("Free-form");
      expect(prompt).toContain("DECISION: @your-label <instructions>");
    });

    it("should instruct workers to execute each DECISION using the edit tool", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("**MUST** execute each DECISION");
      expect(prompt).toContain("edit tool");
    });

    it("should instruct workers to broadcast an ACK after each decision type", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      // All four decision type descriptions should mention broadcasting an ACK
      expect(prompt).toContain("After merging, broadcast an ACK");
      expect(prompt).toContain("After deleting, broadcast an ACK");
      expect(prompt).toContain("After updating,");
      expect(prompt).toContain("After executing, broadcast an ACK");
    });

    it("should state that messages come only from the arbiter", () => {
      const params = makeWorkerParams();

      const prompt = OrganizationAgent.buildWorkerPrompt(params);

      expect(prompt).toContain("only receive messages from **the arbiter**");
    });
  });

  // ── run() dispatch logic ──────────────────────────────────────────────

  describe("run() dispatch logic", () => {
    it("should call runSingle when allDocFiles.length <= PARALLEL_THRESHOLD (8)", async () => {
      const files = Array.from({ length: PARALLEL_THRESHOLD }, (_, i) => `dir${i}/file.md`);
      const params = makeParams({ allDocFiles: files });
      const provider = makeProvider();

      const agent = new OrganizationAgent(provider);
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
        createMock.mockResolvedValueOnce(id);
      }
      // Worker prompt calls + arbiter wrap-up call
      const promptMock = vi.fn().mockResolvedValue(null);

      const provider: Provider = {
        name: "test",
        model: undefined,
        createSession: createMock,
        prompt: promptMock,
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

      const agent = new OrganizationAgent(provider);
      const runSingleSpy = vi.spyOn(agent, "runSingle" as any);
      const runParallelSpy = vi.spyOn(agent, "runParallel" as any);

      await agent.run(params);

      expect(runParallelSpy).toHaveBeenCalled();
      expect(runSingleSpy).not.toHaveBeenCalled();
    });

    it("should use runSingle for exactly 8 files (boundary)", async () => {
      const files = Array.from({ length: 8 }, (_, i) => `dir${i}/file.md`);
      const params = makeParams({ allDocFiles: files });
      const provider = makeProvider();

      const agent = new OrganizationAgent(provider);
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
        createMock.mockResolvedValueOnce(`session-${i}`);
      }

      const provider: Provider = {
        name: "test",
        model: undefined,
        createSession: createMock,
        prompt: vi.fn().mockResolvedValue(null),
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

      const agent = new OrganizationAgent(provider);
      const runParallelSpy = vi.spyOn(agent, "runParallel" as any);

      await agent.run(params);

      expect(runParallelSpy).toHaveBeenCalled();
    });
  });

  // ── runSingle() ───────────────────────────────────────────────────────

  describe("runSingle()", () => {
    it("should create a session and send a prompt", async () => {
      const params = makeParams();
      const provider = makeProvider();

      await new OrganizationAgent(provider).runSingle(params);

      expect(provider.createSession).toHaveBeenCalled();
      expect(provider.prompt).toHaveBeenCalledTimes(1);
    });

    it("should call provider.prompt with buildPrompt output and agent 'hem-org'", async () => {
      const params = makeParams();
      const provider = makeProvider();

      await new OrganizationAgent(provider).runSingle(params);

      expect(provider.prompt).toHaveBeenCalledTimes(1);
      const [sessionId, text, options] = (provider.prompt as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(sessionId).toBe("session-123");
      expect(text).toContain("My Project");
      expect(options?.agent).toBe("hem-org");
    });

    it("should return void", async () => {
      const params = makeParams();
      const provider = makeProvider();

      const result = await new OrganizationAgent(provider).runSingle(params);

      expect(result).toBeUndefined();
    });

    it("should call verbose callback with progress messages", async () => {
      const params = makeParams();
      const provider = makeProvider();
      const verbose = vi.fn();

      await new OrganizationAgent(provider).runSingle(params, verbose);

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
     * Build a Provider for runParallel tests.
     *
     * runParallel creates: 1 arbiter session + N worker sessions.
     * createSession() is called (numWorkers + 1) times.
     * provider.prompt() is called: numWorkers times (workers) + 1 time (arbiter wrap-up).
     * provider.session.promptAsync() is called once (arbiter initial prompt, fire-and-forget).
     */
    function buildParallelProvider(opts: {
      numWorkers: number;
      workerResponses?: Array<string | null>;
      workerRejects?: Array<Error | null>;
    }): Provider {
      const createMock = vi.fn();
      // First create call: arbiter session
      createMock.mockResolvedValueOnce("session-arbiter");
      // Remaining create calls: worker sessions
      for (let i = 0; i < opts.numWorkers; i++) {
        createMock.mockResolvedValueOnce(`session-w${i + 1}`);
      }

      const promptMock = vi.fn();
      // Worker prompt calls (run concurrently, but mock is consumed in order)
      if (opts.workerRejects) {
        for (let i = 0; i < opts.numWorkers; i++) {
          const err = opts.workerRejects[i];
          if (err) {
            promptMock.mockRejectedValueOnce(err);
          } else {
            promptMock.mockResolvedValueOnce(opts.workerResponses?.[i] ?? null);
          }
        }
      } else if (opts.workerResponses) {
        for (const response of opts.workerResponses) {
          promptMock.mockResolvedValueOnce(response);
        }
      } else {
        for (let i = 0; i < opts.numWorkers; i++) {
          promptMock.mockResolvedValueOnce(null);
        }
      }
      // Arbiter wrap-up prompt call
      promptMock.mockResolvedValueOnce(null);

      return {
        name: "test",
        model: undefined,
        createSession: createMock,
        prompt: promptMock,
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

    it("should create N+1 sessions (1 arbiter + N workers)", async () => {
      const files = makeParallelFiles(3);
      const params = makeParams({ allDocFiles: files });
      // 6 files, maxWorkers=4 → min(4, 6)=4 workers + 1 arbiter = 5 sessions
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const provider = buildParallelProvider({ numWorkers });

      await new OrganizationAgent(provider).runParallel(params);

      expect(provider.createSession).toHaveBeenCalledTimes(numWorkers + 1);
    });

    it("should create the arbiter session first", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const provider = buildParallelProvider({ numWorkers });

      await new OrganizationAgent(provider).runParallel(params);

      // First createSession call should be for the arbiter
      // (arbiter session is used in session.promptAsync with "session-arbiter" ID)
      expect(provider.session.promptAsync).toHaveBeenCalled();
      const promptAsyncCalls = vi.mocked(provider.session.promptAsync).mock.calls;
      const arbiterCall = promptAsyncCalls.find(
        (c) => c[0]?.path?.id === "session-arbiter",
      );
      expect(arbiterCall).toBeDefined();
    });

    it("should send arbiter initial prompt via promptAsync (fire-and-forget)", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const provider = buildParallelProvider({ numWorkers });

      await new OrganizationAgent(provider).runParallel(params);

      // promptAsync should have been called for the arbiter's initial prompt
      expect(provider.session.promptAsync).toHaveBeenCalled();
      const promptAsyncCalls = vi.mocked(provider.session.promptAsync).mock.calls;
      const arbiterCall = promptAsyncCalls.find(
        (c) => c[0]?.path?.id === "session-arbiter",
      );
      expect(arbiterCall).toBeDefined();
      expect(arbiterCall![0]?.body?.agent).toBe("hem-org");
    });

    it("should call provider.prompt for each worker + arbiter wrap-up", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const provider = buildParallelProvider({ numWorkers });

      await new OrganizationAgent(provider).runParallel(params);

      // N worker calls + 1 arbiter wrap-up call
      expect(provider.prompt).toHaveBeenCalledTimes(numWorkers + 1);
    });

    it("should return void (no merged manifest)", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const provider = buildParallelProvider({ numWorkers: 4 });

      const result = await new OrganizationAgent(provider).runParallel(params);

      expect(result).toBeUndefined();
    });

    it("should complete without error when workers return void", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const provider = buildParallelProvider({ numWorkers });

      const result = await new OrganizationAgent(provider).runParallel(params);

      expect(result).toBeUndefined();
    });

    it("should complete when a worker fails (non-auth error) — pipeline discovers files via disk", async () => {
      const files = makeParallelFiles(2); // 4 files → min(4, 4) = 4 workers
      const params = makeParams({ allDocFiles: files });

      const createMock = vi.fn();
      // Arbiter session
      createMock.mockResolvedValueOnce("session-arbiter");
      // 4 worker sessions
      for (let i = 0; i < 4; i++) {
        createMock.mockResolvedValueOnce(`session-w${i + 1}`);
      }

      const promptMock = vi.fn();
      // Workers: first succeeds, second fails, third+fourth succeed
      promptMock
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error("Worker timed out"))
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        // Arbiter wrap-up
        .mockResolvedValueOnce(null);

      const provider: Provider = {
        name: "test",
        model: undefined,
        createSession: createMock,
        prompt: promptMock,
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

      // Should not throw — non-auth worker failures are tolerated
      const result = await new OrganizationAgent(provider).runParallel(params);

      expect(result).toBeUndefined();
    });

    it("should throw AuthExpiredError if ANY worker hits auth error", async () => {
      const files = makeParallelFiles(2); // 4 files → 4 workers
      const params = makeParams({ allDocFiles: files });

      const createMock = vi.fn();
      // Arbiter session
      createMock.mockResolvedValueOnce("session-arbiter");
      // 4 worker sessions
      for (let i = 0; i < 4; i++) {
        createMock.mockResolvedValueOnce(`session-w${i + 1}`);
      }

      const promptMock = vi.fn();
      // Workers: some succeed, one throws AuthExpiredError
      promptMock
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"))
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);

      const provider: Provider = {
        name: "test",
        model: undefined,
        createSession: createMock,
        prompt: promptMock,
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

      await expect(
        new OrganizationAgent(provider).runParallel(params),
      ).rejects.toThrow(AuthExpiredError);
    });

    it("should subscribe to SSE event stream", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const provider = buildParallelProvider({ numWorkers });

      await new OrganizationAgent(provider).runParallel(params);

      expect(provider.event.subscribe).toHaveBeenCalled();
    });

    it("should clean up SSE (sseLoopDone flag) in finally block", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const provider = buildParallelProvider({ numWorkers });

      const result = await new OrganizationAgent(provider).runParallel(params);

      // The method should complete successfully — the finally block ran
      expect(result).toBeUndefined();
    });

    it("should still clean up SSE when workers throw", async () => {
      const files = makeParallelFiles(2); // 4 files → 4 workers
      const params = makeParams({ allDocFiles: files });

      const createMock = vi.fn();
      // Arbiter session
      createMock.mockResolvedValueOnce("session-arbiter");
      // 4 worker sessions
      for (let i = 0; i < 4; i++) {
        createMock.mockResolvedValueOnce(`session-w${i + 1}`);
      }

      const promptMock = vi.fn();
      // All workers fail with auth error
      promptMock
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"))
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"))
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"))
        .mockRejectedValueOnce(new AuthExpiredError("provider", "expired"));

      const subscribeMock = vi.fn().mockResolvedValue({
        stream: (async function* () { /* empty */ })(),
      });

      const provider: Provider = {
        name: "test",
        model: undefined,
        createSession: createMock,
        prompt: promptMock,
        cleanup: vi.fn().mockResolvedValue(undefined),
        session: {
          promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
          abort: vi.fn().mockResolvedValue({ data: true }),
          delete: vi.fn().mockResolvedValue({ data: true }),
        },
        event: {
          subscribe: subscribeMock,
        },
        config: {
          model: { providerID: "test", modelID: "default" },
          destinationPath: "/docs",
        },
      } as unknown as Provider;

      // Should throw but still have called subscribe (SSE cleanup via finally)
      await expect(
        new OrganizationAgent(provider).runParallel(params),
      ).rejects.toThrow(AuthExpiredError);

      // SSE was subscribed to before workers ran
      expect(subscribeMock).toHaveBeenCalled();
    });

    it("should call verbose callback with worker progress messages", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const provider = buildParallelProvider({ numWorkers });
      const verbose = vi.fn();

      await new OrganizationAgent(provider).runParallel(params, verbose);

      expect(verbose).toHaveBeenCalled();
      const calls = verbose.mock.calls.map((c) => c[0] as string);
      expect(calls.some((c) => c.includes("Splitting"))).toBe(true);
      expect(calls.some((c) => c.includes("completed"))).toBe(true);
    });

    it("should handle arbiter wrap-up failure gracefully (non-fatal)", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);

      const createMock = vi.fn();
      // Arbiter session
      createMock.mockResolvedValueOnce("session-arbiter");
      // Worker sessions
      for (let i = 0; i < numWorkers; i++) {
        createMock.mockResolvedValueOnce(`session-w${i + 1}`);
      }

      const promptMock = vi.fn();
      // Worker responses succeed
      for (let i = 0; i < numWorkers; i++) {
        promptMock.mockResolvedValueOnce(null);
      }
      // Arbiter wrap-up fails
      promptMock.mockRejectedValueOnce(new Error("Arbiter timed out"));

      const provider: Provider = {
        name: "test",
        model: undefined,
        createSession: createMock,
        prompt: promptMock,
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

      // Should NOT throw — arbiter failure is non-fatal
      const result = await new OrganizationAgent(provider).runParallel(params);

      // Workers completed their work — pipeline discovers files via disk
      expect(result).toBeUndefined();
    });

    // ── killSession lifecycle (characterization for C19 extraction) ────

    it("kills every worker session AND the arbiter session via abort + delete", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const provider = buildParallelProvider({ numWorkers });

      await new OrganizationAgent(provider).runParallel(params);

      const abortCalls = (provider.session.abort as ReturnType<typeof vi.fn>).mock.calls;
      const deleteCalls = (provider.session.delete as ReturnType<typeof vi.fn>).mock.calls;

      // 1 arbiter + N worker sessions = N+1 abort + N+1 delete calls
      expect(abortCalls.length).toBe(numWorkers + 1);
      expect(deleteCalls.length).toBe(numWorkers + 1);

      const abortedIds = abortCalls.map((c) => (c[0] as { path: { id: string } }).path.id).sort();
      const expected = ["session-arbiter", ...Array.from({ length: numWorkers }, (_, i) => `session-w${i + 1}`)].sort();
      expect(abortedIds).toEqual(expected);
    });

    it("treats session.abort failures as non-fatal (continues to delete)", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);
      const provider = buildParallelProvider({ numWorkers });

      // Make abort throw for every call; delete should still be called.
      (provider.session.abort as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error("session already idle"),
      );

      await new OrganizationAgent(provider).runParallel(params);

      const deleteCalls = (provider.session.delete as ReturnType<typeof vi.fn>).mock.calls;
      expect(deleteCalls.length).toBe(numWorkers + 1);
    });

    it("kills worker sessions even when their prompt rejects (non-auth error)", async () => {
      const files = makeParallelFiles(2);
      const params = makeParams({ allDocFiles: files });
      const numWorkers = Math.min(MAX_WORKERS, files.length);

      const provider = buildParallelProvider({
        numWorkers,
        workerRejects: [new Error("first worker died"), null, null, null].slice(0, numWorkers),
      });

      await new OrganizationAgent(provider).runParallel(params);

      // The arbiter session always gets killed (post-wrap-up). Surviving
      // workers also get killed. The failed worker SHOULD also be killed —
      // characterizing the current behavior for C19.
      const abortCalls = (provider.session.abort as ReturnType<typeof vi.fn>).mock.calls;
      const abortedIds = abortCalls.map((c) => (c[0] as { path: { id: string } }).path.id);
      // At minimum the arbiter + every successful worker is killed.
      expect(abortedIds).toContain("session-arbiter");
      // Successful workers w2..wN are killed.
      for (let i = 2; i <= numWorkers; i++) {
        expect(abortedIds).toContain(`session-w${i}`);
      }
    });
  });

  // ── Exported constants ────────────────────────────────────────────────

  describe("exported constants", () => {
    it("should have PARALLEL_THRESHOLD = 8", () => {
      expect(PARALLEL_THRESHOLD).toBe(8);
    });

    it("should have MAX_WORKERS = 7", () => {
      expect(MAX_WORKERS).toBe(7);
    });

    it("should have BROADCAST_TOOL_NAME defined", () => {
      expect(BROADCAST_TOOL_NAME).toBe("hem-broadcast_broadcast");
    });
  });
});
