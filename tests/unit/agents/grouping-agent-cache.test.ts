import { describe, it, expect, vi, beforeEach } from "vitest";
import { GroupingAgent, GROUPING_CACHE_FILE } from "../../../src/agents/grouping-agent.js";
import type { FileInfo } from "../../../src/types.js";
import type { Provider } from "../../../src/providers/types.js";

/*
 * Tests for GroupingAgent cache helpers and cache integration in run().
 *
 * Covers:
 *   - computeFilesHash: deterministic, order-independent, sensitive to path/size
 *   - loadGroupingCache: returns null on missing/stale/invalid; cached results otherwise
 *   - saveGroupingCache: writes correct schema to disk
 *   - run() cache hit: skips LLM call and returns mapped groups
 *   - run() cache miss: no cacheDir → always calls LLM
 */

// ── Mock node:fs/promises ─────────────────────────────────────────────

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(),
  writeFile: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
}));

import { readFile, writeFile, mkdir } from "node:fs/promises";
const mockedReadFile = vi.mocked(readFile);
const mockedWriteFile = vi.mocked(writeFile);

// ── Helpers ──────────────────────────────────────────────────────────────

function makeFile(path: string, size = 100): FileInfo {
  return {
    path,
    absolutePath: `/project/${path}`,
    extension: "." + path.split(".").pop()!,
    size,
    isBinary: false,
  };
}

function makeProvider(promptResult: string | null = null): Provider {
  return {
    name: "test",
    model: undefined,
    createSession: vi.fn().mockResolvedValue("session-test"),
    prompt: vi.fn().mockResolvedValue(promptResult),
    cleanup: vi.fn().mockResolvedValue(undefined),
    session: {
      promptAsync: vi.fn().mockResolvedValue({ data: undefined }),
      abort: vi.fn().mockResolvedValue({ data: true }),
      delete: vi.fn().mockResolvedValue({ data: true }),
    },
    event: { subscribe: vi.fn().mockResolvedValue({ stream: (async function* () {})() }) },
    config: {
      model: { providerID: "opencode", modelID: "claude" },
      destinationPath: "/tmp/docs",
    },
  };
}

const SAMPLE_RESULTS = [
  { id: "auth", label: "Auth", type: "vertical" as const, rationale: "auth module", files: ["src/auth.ts", "src/auth/session.ts"] },
];

const VALID_RESPONSE = JSON.stringify(SAMPLE_RESULTS);

// ── computeFilesHash ──────────────────────────────────────────────────

describe("GroupingAgent.computeFilesHash", () => {
  it("returns a 64-char hex string (SHA-256)", () => {
    const hash = GroupingAgent.computeFilesHash([makeFile("src/a.ts")]);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic for the same input", () => {
    const files = [makeFile("src/a.ts"), makeFile("src/b.ts")];
    expect(GroupingAgent.computeFilesHash(files)).toBe(GroupingAgent.computeFilesHash(files));
  });

  it("is order-independent (same hash regardless of array order)", () => {
    const a = makeFile("src/a.ts");
    const b = makeFile("src/b.ts");
    expect(GroupingAgent.computeFilesHash([a, b])).toBe(
      GroupingAgent.computeFilesHash([b, a]),
    );
  });

  it("changes when a file path changes", () => {
    const hash1 = GroupingAgent.computeFilesHash([makeFile("src/a.ts")]);
    const hash2 = GroupingAgent.computeFilesHash([makeFile("src/b.ts")]);
    expect(hash1).not.toBe(hash2);
  });

  it("changes when a file size changes", () => {
    const hash1 = GroupingAgent.computeFilesHash([makeFile("src/a.ts", 100)]);
    const hash2 = GroupingAgent.computeFilesHash([makeFile("src/a.ts", 200)]);
    expect(hash1).not.toBe(hash2);
  });
});

// ── loadGroupingCache ─────────────────────────────────────────────────

describe("GroupingAgent.loadGroupingCache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null when the cache file does not exist", async () => {
    mockedReadFile.mockRejectedValue(new Error("ENOENT"));
    const result = await GroupingAgent.loadGroupingCache("/hem", "abc123");
    expect(result).toBeNull();
  });

  it("returns null when the JSON is invalid", async () => {
    mockedReadFile.mockResolvedValue("not-json" as any);
    const result = await GroupingAgent.loadGroupingCache("/hem", "abc123");
    expect(result).toBeNull();
  });

  it("returns null when the version does not match", async () => {
    const stale = JSON.stringify({ version: 2, filesHash: "abc123", results: [] });
    mockedReadFile.mockResolvedValue(stale as any);
    const result = await GroupingAgent.loadGroupingCache("/hem", "abc123");
    expect(result).toBeNull();
  });

  it("returns null when the filesHash does not match", async () => {
    const stale = JSON.stringify({ version: 1, filesHash: "different", results: SAMPLE_RESULTS });
    mockedReadFile.mockResolvedValue(stale as any);
    const result = await GroupingAgent.loadGroupingCache("/hem", "abc123");
    expect(result).toBeNull();
  });

  it("returns cached results when version and hash both match", async () => {
    const cache = JSON.stringify({ version: 1, filesHash: "abc123", results: SAMPLE_RESULTS });
    mockedReadFile.mockResolvedValue(cache as any);
    const result = await GroupingAgent.loadGroupingCache("/hem", "abc123");
    expect(result).toEqual(SAMPLE_RESULTS);
  });

  it("reads from the correct file path", async () => {
    mockedReadFile.mockRejectedValue(new Error("ENOENT"));
    await GroupingAgent.loadGroupingCache("/custom/hem", "hash");
    expect(mockedReadFile).toHaveBeenCalledWith(
      expect.stringContaining(GROUPING_CACHE_FILE),
      "utf-8",
    );
  });
});

// ── saveGroupingCache ─────────────────────────────────────────────────

describe("GroupingAgent.saveGroupingCache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes a valid cache file with version=1, filesHash, and results", async () => {
    await GroupingAgent.saveGroupingCache("/hem", "myhash", SAMPLE_RESULTS);
    expect(mockedWriteFile).toHaveBeenCalledOnce();
    const [, content] = mockedWriteFile.mock.calls[0]!;
    const parsed = JSON.parse(content as string);
    expect(parsed.version).toBe(1);
    expect(parsed.filesHash).toBe("myhash");
    expect(parsed.results).toEqual(SAMPLE_RESULTS);
  });

  it("creates the cache directory before writing", async () => {
    await GroupingAgent.saveGroupingCache("/hem", "hash", SAMPLE_RESULTS);
    expect(vi.mocked(mkdir)).toHaveBeenCalledWith("/hem", { recursive: true });
  });
});

// ── run() cache integration ───────────────────────────────────────────

describe("GroupingAgent.run() cache integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("skips LLM call and returns groups on cache hit", async () => {
    const files = [makeFile("src/auth.ts"), makeFile("src/auth/session.ts")];
    const hash = GroupingAgent.computeFilesHash(files);
    const cache = JSON.stringify({ version: 1, filesHash: hash, results: SAMPLE_RESULTS });
    mockedReadFile.mockResolvedValue(cache as any);

    const provider = makeProvider();
    const agent = new GroupingAgent(provider, "myproject");
    const result = await agent.run(files, undefined, "/hem");

    expect(provider.prompt).not.toHaveBeenCalled();
    expect(result).not.toBeNull();
    expect(result!.length).toBeGreaterThan(0);
  });

  it("calls LLM when no cacheDir is provided", async () => {
    const files = [makeFile("src/auth.ts")];
    const provider = makeProvider(VALID_RESPONSE);
    const agent = new GroupingAgent(provider, "myproject");

    // No cacheDir → always calls LLM (don't pass a cacheDir)
    await agent.run(files, undefined, undefined);

    expect(provider.prompt).toHaveBeenCalled();
  });

  it("calls LLM on cache miss (hash mismatch)", async () => {
    mockedReadFile.mockResolvedValue(
      JSON.stringify({ version: 1, filesHash: "wrong-hash", results: SAMPLE_RESULTS }) as any,
    );

    const files = [makeFile("src/auth.ts")];
    const provider = makeProvider(VALID_RESPONSE);
    const agent = new GroupingAgent(provider, "myproject");
    await agent.run(files, undefined, "/hem");

    expect(provider.prompt).toHaveBeenCalled();
  });
});
