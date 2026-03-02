/**
 * Comprehensive test suite for large-project multi-agent scaling.
 *
 * Covers five areas:
 *   1. Threshold detection (constants and boundary conditions)
 *   2. Chunked grouping merge (splitIntoChunks, mergeGroupingResults)
 *   3. Exploration findings merge (mergeExplorationFindings)
 *   4. Multi-agent orchestration logic (computeAgentsPerGroup, partitionGroupFiles, runExploration)
 *   5. Increased org worker scaling (computeOrgWorkers, PARALLEL_THRESHOLD, MAX_WORKERS)
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock node:os for deterministic resource limits
vi.mock("node:os", () => ({
  freemem: vi.fn().mockReturnValue(8 * 1024 * 1024 * 1024), // 8 GB
  cpus: vi.fn().mockReturnValue(
    new Array(8).fill({ model: "mock", speed: 2400, times: {} }),
  ),
  homedir: vi.fn().mockReturnValue("/home/test-user"),
}));

vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("file content"),
}));

import { freemem, cpus } from "node:os";

// ── Imports: orchestrator.ts ───────────────────────────────────────────
import {
  computeAgentsPerGroup as orchComputeAgentsPerGroup,
  partitionGroupFiles,
  mergeExplorationFindings,
  runExploration,
  LARGE_PROJECT_THRESHOLD as ORCH_THRESHOLD,
  MAX_EXPLORATION_AGENTS_PER_GROUP,
} from "../../../src/orchestrator.js";

// ── Imports: resources.ts ──────────────────────────────────────────────
import {
  computeAgentsPerGroup as resComputeAgentsPerGroup,
  computeOrgWorkers,
  LARGE_PROJECT_THRESHOLD as RES_THRESHOLD,
} from "../../../src/resources.js";

// ── Imports: grouping-agent.ts ─────────────────────────────────────────
import {
  GroupingAgent,
  GROUPING_CHUNK_THRESHOLD,
  FILES_PER_CHUNK,
} from "../../../src/agents/grouping-agent.js";

// ── Imports: organization-agent.ts ─────────────────────────────────────
import {
  PARALLEL_THRESHOLD,
  MAX_WORKERS,
} from "../../../src/agents/organization-agent.js";

// ── Imports: types + fixtures ──────────────────────────────────────────
import type { ExplorationFindings, ProgressState, GroupStatus } from "../../../src/types.js";
import {
  makeGroup,
  makeLargeGroup,
  makeCLIOptions,
  makeMockExplorationAgent,
  makeExplorationFindings,
} from "./_fixtures.js";

// ════════════════════════════════════════════════════════════════════════
// 1. THRESHOLD DETECTION
// ════════════════════════════════════════════════════════════════════════

describe("1 — Threshold detection", () => {
  describe("constant values", () => {
    it("LARGE_PROJECT_THRESHOLD in orchestrator.ts equals 200", () => {
      expect(ORCH_THRESHOLD).toBe(200);
    });

    it("LARGE_PROJECT_THRESHOLD in resources.ts equals 200", () => {
      expect(RES_THRESHOLD).toBe(200);
    });

    it("both modules agree on the threshold value", () => {
      expect(ORCH_THRESHOLD).toBe(RES_THRESHOLD);
    });

    it("GROUPING_CHUNK_THRESHOLD equals 200", () => {
      expect(GROUPING_CHUNK_THRESHOLD).toBe(200);
    });

    it("FILES_PER_CHUNK equals 100", () => {
      expect(FILES_PER_CHUNK).toBe(100);
    });

    it("PARALLEL_THRESHOLD for org workers equals 8", () => {
      expect(PARALLEL_THRESHOLD).toBe(8);
    });

    it("MAX_WORKERS for org workers equals 7", () => {
      expect(MAX_WORKERS).toBe(7);
    });

    it("MAX_EXPLORATION_AGENTS_PER_GROUP equals 8", () => {
      expect(MAX_EXPLORATION_AGENTS_PER_GROUP).toBe(8);
    });
  });

  describe("boundary behaviour — orchestrator computeAgentsPerGroup", () => {
    it("returns 1 for 0 files (below threshold)", () => {
      expect(orchComputeAgentsPerGroup(0)).toBe(1);
    });

    it("returns 1 for 199 files (just below threshold)", () => {
      expect(orchComputeAgentsPerGroup(199)).toBe(1);
    });

    it("returns 4 at exactly the threshold (200 files)", () => {
      expect(orchComputeAgentsPerGroup(200)).toBe(4);
    });

    it("returns > 1 for 201 files (just above threshold)", () => {
      expect(orchComputeAgentsPerGroup(201)).toBeGreaterThan(1);
    });
  });

  describe("boundary behaviour — resources computeAgentsPerGroup", () => {
    it("returns 1 for files at or below threshold", () => {
      expect(resComputeAgentsPerGroup(100, 10)).toBe(1);
      expect(resComputeAgentsPerGroup(200, 10)).toBe(1);
    });

    it("returns >= 4 just above threshold", () => {
      expect(resComputeAgentsPerGroup(201, 10)).toBeGreaterThanOrEqual(4);
    });
  });
});

// ════════════════════════════════════════════════════════════════════════
// 2. CHUNKED GROUPING MERGE
// ════════════════════════════════════════════════════════════════════════

describe("2 — Chunked grouping merge", () => {
  describe("GroupingAgent.splitIntoChunks", () => {
    const makeFileContent = (path: string) => ({
      path,
      content: `// ${path}`,
      size: 50,
    });

    it("returns a single chunk when files fit within chunkSize", () => {
      const files = Array.from({ length: 5 }, (_, i) =>
        makeFileContent(`file-${i}.ts`),
      );
      const chunks = GroupingAgent.splitIntoChunks(files, 100);
      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toHaveLength(5);
    });

    it("splits into correct number of chunks", () => {
      const files = Array.from({ length: 250 }, (_, i) =>
        makeFileContent(`file-${i}.ts`),
      );
      const chunks = GroupingAgent.splitIntoChunks(files, 100);
      expect(chunks).toHaveLength(3); // ceil(250/100) = 3
      expect(chunks[0]).toHaveLength(100);
      expect(chunks[1]).toHaveLength(100);
      expect(chunks[2]).toHaveLength(50);
    });

    it("preserves all files without loss or duplication", () => {
      const files = Array.from({ length: 350 }, (_, i) =>
        makeFileContent(`file-${i}.ts`),
      );
      const chunks = GroupingAgent.splitIntoChunks(files, 100);
      const allPaths = chunks.flat().map((f) => f.path);
      expect(allPaths).toHaveLength(350);
      expect(new Set(allPaths).size).toBe(350);
    });

    it("returns empty array for empty input", () => {
      const chunks = GroupingAgent.splitIntoChunks([], 100);
      expect(chunks).toHaveLength(0);
    });

    it("handles exact multiple of chunkSize", () => {
      const files = Array.from({ length: 200 }, (_, i) =>
        makeFileContent(`file-${i}.ts`),
      );
      const chunks = GroupingAgent.splitIntoChunks(files, 100);
      expect(chunks).toHaveLength(2);
      expect(chunks[0]).toHaveLength(100);
      expect(chunks[1]).toHaveLength(100);
    });

    it("handles chunkSize of 1", () => {
      const files = Array.from({ length: 3 }, (_, i) =>
        makeFileContent(`file-${i}.ts`),
      );
      const chunks = GroupingAgent.splitIntoChunks(files, 1);
      expect(chunks).toHaveLength(3);
      for (const chunk of chunks) {
        expect(chunk).toHaveLength(1);
      }
    });
  });

  describe("GroupingAgent.mergeGroupingResults", () => {
    it("merges groups with the same kebab-case id", () => {
      const results = [
        {
          id: "auth-module",
          label: "Auth Module",
          type: "vertical" as const,
          files: ["auth/login.ts", "auth/logout.ts"],
          rationale: "Handles login and logout",
        },
        {
          id: "auth-module",
          label: "Auth Module (chunk 2)",
          type: "vertical" as const,
          files: ["auth/register.ts"],
          rationale: "Handles registration",
        },
      ];
      const merged = GroupingAgent.mergeGroupingResults(results);
      expect(merged).toHaveLength(1);
      expect(merged[0]!.files).toHaveLength(3);
      expect(merged[0]!.files).toContain("auth/login.ts");
      expect(merged[0]!.files).toContain("auth/logout.ts");
      expect(merged[0]!.files).toContain("auth/register.ts");
    });

    it("deduplicates file paths when merging", () => {
      const results = [
        {
          id: "shared",
          label: "Shared",
          type: "horizontal" as const,
          files: ["utils.ts", "types.ts"],
          rationale: "Common utilities",
        },
        {
          id: "shared",
          label: "Shared (chunk 2)",
          type: "horizontal" as const,
          files: ["utils.ts", "helpers.ts"],
          rationale: "More utilities",
        },
      ];
      const merged = GroupingAgent.mergeGroupingResults(results);
      expect(merged).toHaveLength(1);
      expect(merged[0]!.files).toHaveLength(3); // utils.ts deduplicated
    });

    it("keeps label and type from first occurrence", () => {
      const results = [
        {
          id: "api",
          label: "API Layer",
          type: "vertical" as const,
          files: ["api/routes.ts"],
          rationale: "API routes",
        },
        {
          id: "api",
          label: "API Endpoints",
          type: "horizontal" as const,
          files: ["api/handlers.ts"],
          rationale: "API handlers",
        },
      ];
      const merged = GroupingAgent.mergeGroupingResults(results);
      expect(merged).toHaveLength(1);
      expect(merged[0]!.label).toBe("API Layer");
      expect(merged[0]!.type).toBe("vertical");
    });

    it("concatenates rationales with semicolon separator", () => {
      const results = [
        {
          id: "db",
          label: "Database",
          type: "vertical" as const,
          files: ["db/conn.ts"],
          rationale: "Connection management",
        },
        {
          id: "db",
          label: "Database",
          type: "vertical" as const,
          files: ["db/query.ts"],
          rationale: "Query execution",
        },
      ];
      const merged = GroupingAgent.mergeGroupingResults(results);
      expect(merged[0]!.rationale).toContain("Connection management");
      expect(merged[0]!.rationale).toContain("Query execution");
    });

    it("does not duplicate identical rationales", () => {
      const results = [
        {
          id: "cache",
          label: "Cache",
          type: "horizontal" as const,
          files: ["cache/redis.ts"],
          rationale: "Caching layer",
        },
        {
          id: "cache",
          label: "Cache",
          type: "horizontal" as const,
          files: ["cache/memory.ts"],
          rationale: "Caching layer",
        },
      ];
      const merged = GroupingAgent.mergeGroupingResults(results);
      // Same rationale string → should NOT be appended again
      expect(merged[0]!.rationale).toBe("Caching layer");
    });

    it("preserves distinct groups from different chunks", () => {
      const results = [
        {
          id: "auth",
          label: "Auth",
          type: "vertical" as const,
          files: ["auth/login.ts"],
          rationale: "Auth",
        },
        {
          id: "payments",
          label: "Payments",
          type: "vertical" as const,
          files: ["pay/process.ts"],
          rationale: "Payments",
        },
      ];
      const merged = GroupingAgent.mergeGroupingResults(results);
      expect(merged).toHaveLength(2);
    });

    it("handles empty input", () => {
      const merged = GroupingAgent.mergeGroupingResults([]);
      expect(merged).toHaveLength(0);
    });
  });
});

// ════════════════════════════════════════════════════════════════════════
// 3. EXPLORATION FINDINGS MERGE
// ════════════════════════════════════════════════════════════════════════

describe("3 — Exploration findings merge", () => {
  it("returns empty findings for empty input array", () => {
    const result = mergeExplorationFindings("group-x", []);
    expect(result.groupId).toBe("group-x");
    expect(result.questions).toEqual([]);
    expect(result.integrations).toEqual([]);
    expect(result.complexitySignals).toEqual([]);
    expect(result.crossGroupDependencies).toEqual([]);
    expect(result.styleGuides).toEqual([]);
    expect(result.summary).toBe("");
  });

  it("returns single finding with updated groupId for 1-element array", () => {
    const findings = makeExplorationFindings("sub-1");
    const result = mergeExplorationFindings("parent", [findings]);
    expect(result.groupId).toBe("parent");
    expect(result.questions).toEqual(findings.questions);
  });

  it("deduplicates questions by question text, keeping first occurrence", () => {
    const f1: ExplorationFindings = {
      groupId: "sub-1",
      questions: [
        { question: "How does auth work?", context: "ctx-A", category: "conceptual" },
      ],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "",
    };
    const f2: ExplorationFindings = {
      groupId: "sub-2",
      questions: [
        { question: "How does auth work?", context: "ctx-B", category: "conceptual" },
        { question: "Is it fast?", context: "ctx-C", category: "operational" },
      ],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "",
    };

    const merged = mergeExplorationFindings("g", [f1, f2]);
    expect(merged.questions).toHaveLength(2);
    // First occurrence's context is kept
    const authQ = merged.questions.find((q) => q.question === "How does auth work?");
    expect(authQ!.context).toBe("ctx-A");
  });

  it("deduplicates integrations by name, merging locations and questions", () => {
    const f1: ExplorationFindings = {
      groupId: "sub-1",
      questions: [],
      integrations: [
        {
          name: "Stripe",
          type: "other",
          sourceLocations: ["pay/stripe.ts"],
          operationalQuestions: ["How to refund?"],
        },
      ],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "",
    };
    const f2: ExplorationFindings = {
      groupId: "sub-2",
      questions: [],
      integrations: [
        {
          name: "Stripe",
          type: "other",
          sourceLocations: ["pay/webhook.ts"],
          operationalQuestions: ["How to handle disputes?"],
        },
      ],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "",
    };

    const merged = mergeExplorationFindings("g", [f1, f2]);
    expect(merged.integrations).toHaveLength(1);
    const stripe = merged.integrations[0]!;
    expect(stripe.sourceLocations).toContain("pay/stripe.ts");
    expect(stripe.sourceLocations).toContain("pay/webhook.ts");
    expect(stripe.operationalQuestions).toContain("How to refund?");
    expect(stripe.operationalQuestions).toContain("How to handle disputes?");
  });

  it("deduplicates integration sourceLocations across sub-findings", () => {
    const f1: ExplorationFindings = {
      groupId: "sub-1",
      questions: [],
      integrations: [
        {
          name: "Redis",
          type: "storage",
          sourceLocations: ["cache/redis.ts", "cache/common.ts"],
          operationalQuestions: ["How to flush?"],
        },
      ],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "",
    };
    const f2: ExplorationFindings = {
      groupId: "sub-2",
      questions: [],
      integrations: [
        {
          name: "Redis",
          type: "storage",
          sourceLocations: ["cache/redis.ts", "cache/cluster.ts"],
          operationalQuestions: ["How to flush?"],
        },
      ],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "",
    };

    const merged = mergeExplorationFindings("g", [f1, f2]);
    const redis = merged.integrations[0]!;
    // sourceLocations are deduplicated via Set
    expect(redis.sourceLocations).toHaveLength(3);
    expect(redis.operationalQuestions).toHaveLength(1); // deduped via Set
  });

  it("merges cross-group dependencies into unique set", () => {
    const f1: ExplorationFindings = {
      groupId: "sub-1",
      questions: [],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: ["dep-X", "dep-Y"],
      styleGuides: [],
      summary: "",
    };
    const f2: ExplorationFindings = {
      groupId: "sub-2",
      questions: [],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: ["dep-Y", "dep-Z"],
      styleGuides: [],
      summary: "",
    };

    const merged = mergeExplorationFindings("g", [f1, f2]);
    expect(merged.crossGroupDependencies).toHaveLength(3);
    expect(new Set(merged.crossGroupDependencies).size).toBe(3);
  });

  it("deduplicates style guides by filePath", () => {
    const f1: ExplorationFindings = {
      groupId: "sub-1",
      questions: [],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [
        { name: "ESLint", filePath: ".eslintrc.js", type: "linter", description: "Linter" },
      ],
      summary: "",
    };
    const f2: ExplorationFindings = {
      groupId: "sub-2",
      questions: [],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [
        { name: "ESLint v2", filePath: ".eslintrc.js", type: "linter", description: "Linter updated" },
        { name: "Prettier", filePath: ".prettierrc", type: "formatter", description: "Formatter" },
      ],
      summary: "",
    };

    const merged = mergeExplorationFindings("g", [f1, f2]);
    expect(merged.styleGuides).toHaveLength(2);
    // First occurrence by filePath wins
    const eslint = merged.styleGuides.find((g) => g.filePath === ".eslintrc.js");
    expect(eslint!.name).toBe("ESLint");
  });

  it("joins non-empty summaries with double newline, skipping empty", () => {
    const f1: ExplorationFindings = {
      groupId: "sub-1",
      questions: [],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "Auth module handles login.",
    };
    const f2: ExplorationFindings = {
      groupId: "sub-2",
      questions: [],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "",
    };
    const f3: ExplorationFindings = {
      groupId: "sub-3",
      questions: [],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "Payments process charges.",
    };

    const merged = mergeExplorationFindings("g", [f1, f2, f3]);
    expect(merged.summary).toBe("Auth module handles login.\n\nPayments process charges.");
  });

  it("deduplicates complexity signals by description", () => {
    const f1: ExplorationFindings = {
      groupId: "sub-1",
      questions: [],
      integrations: [],
      complexitySignals: [
        { type: "data-flow", description: "Complex pipeline", involvedFiles: ["a.ts"], diagramType: "flowchart" },
      ],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "",
    };
    const f2: ExplorationFindings = {
      groupId: "sub-2",
      questions: [],
      integrations: [],
      complexitySignals: [
        { type: "data-flow", description: "Complex pipeline", involvedFiles: ["b.ts"], diagramType: "flowchart" },
        { type: "state-machine", description: "Order state machine", involvedFiles: ["c.ts"], diagramType: "state" },
      ],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "",
    };

    const merged = mergeExplorationFindings("g", [f1, f2]);
    expect(merged.complexitySignals).toHaveLength(2);
    // First occurrence is kept (involvedFiles from f1)
    const pipeline = merged.complexitySignals.find((s) => s.description === "Complex pipeline");
    expect(pipeline!.involvedFiles).toEqual(["a.ts"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
// 4. MULTI-AGENT ORCHESTRATION LOGIC
// ════════════════════════════════════════════════════════════════════════

describe("4 — Multi-agent orchestration logic", () => {
  let progressUpdates: Array<Partial<ProgressState>>;
  let onProgress: (state: Partial<ProgressState>) => void;

  beforeEach(() => {
    vi.clearAllMocks();
    progressUpdates = [];
    onProgress = (state) => progressUpdates.push(state);
  });

  describe("orchestrator computeAgentsPerGroup scaling", () => {
    it("returns 1 for all values below threshold", () => {
      for (const n of [0, 1, 50, 100, 150, 199]) {
        expect(orchComputeAgentsPerGroup(n)).toBe(1);
      }
    });

    it("returns 4 at exactly 200 (threshold)", () => {
      expect(orchComputeAgentsPerGroup(200)).toBe(4);
    });

    it("scales proportionally: 300 files → round(4 * 1.5) = 6", () => {
      expect(orchComputeAgentsPerGroup(300)).toBe(6);
    });

    it("caps at MAX_EXPLORATION_AGENTS_PER_GROUP for large totals", () => {
      expect(orchComputeAgentsPerGroup(400)).toBe(MAX_EXPLORATION_AGENTS_PER_GROUP);
      expect(orchComputeAgentsPerGroup(1000)).toBe(MAX_EXPLORATION_AGENTS_PER_GROUP);
      expect(orchComputeAgentsPerGroup(10_000)).toBe(MAX_EXPLORATION_AGENTS_PER_GROUP);
    });

    it("never returns less than 4 at or above threshold", () => {
      for (const n of [200, 201, 250, 300, 400, 1000]) {
        expect(orchComputeAgentsPerGroup(n)).toBeGreaterThanOrEqual(4);
      }
    });
  });

  describe("partitionGroupFiles", () => {
    it("returns original group unchanged when agentCount <= 1", () => {
      const group = makeGroup("g", "G", "vertical", ["a.ts", "b.ts", "c.ts"]);
      const result = partitionGroupFiles(group, 0);
      expect(result).toHaveLength(1);
      expect(result[0]).toBe(group);

      const result1 = partitionGroupFiles(group, 1);
      expect(result1).toHaveLength(1);
      expect(result1[0]).toBe(group);
    });

    it("returns original group when too few files for splitting", () => {
      // MIN_FILES_PER_AGENT = 3, so need >= 3*2 = 6 files to split
      const group = makeGroup("g", "G", "vertical", ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]);
      const result = partitionGroupFiles(group, 4);
      expect(result).toHaveLength(1);
      expect(result[0]).toBe(group);
    });

    it("assigns sub-group IDs as {group.id}:sub-{n}", () => {
      const group = makeGroup("auth", "Auth", "vertical", [
        "a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts", "h.ts", "i.ts",
      ]);
      const result = partitionGroupFiles(group, 3);
      expect(result).toHaveLength(3);
      expect(result[0]!.id).toBe("auth:sub-1");
      expect(result[1]!.id).toBe("auth:sub-2");
      expect(result[2]!.id).toBe("auth:sub-3");
    });

    it("uses round-robin distribution on sorted files", () => {
      const group = makeGroup("g", "G", "vertical", [
        "c.ts", "a.ts", "b.ts", "f.ts", "e.ts", "d.ts",
      ]);
      const result = partitionGroupFiles(group, 2);
      expect(result).toHaveLength(2);
      // Sorted: a.ts, b.ts, c.ts, d.ts, e.ts, f.ts
      // Round-robin: sub-1=[a.ts, c.ts, e.ts], sub-2=[b.ts, d.ts, f.ts]
      expect(result[0]!.files.map((f) => f.path)).toEqual(["a.ts", "c.ts", "e.ts"]);
      expect(result[1]!.files.map((f) => f.path)).toEqual(["b.ts", "d.ts", "f.ts"]);
    });

    it("preserves all files — no loss, no duplication", () => {
      const paths = Array.from({ length: 30 }, (_, i) => `file-${String(i).padStart(2, "0")}.ts`);
      const group = makeGroup("g", "G", "vertical", paths);
      const result = partitionGroupFiles(group, 5);

      const allPaths = result.flatMap((sg) => sg.files.map((f) => f.path));
      expect(allPaths).toHaveLength(30);
      expect(new Set(allPaths).size).toBe(30);
    });

    it("reduces effective agents when files/MIN_FILES_PER_AGENT < agentCount", () => {
      // 7 files, agentCount=4 → floor(7/3) = 2 effective agents
      const group = makeGroup("g", "G", "vertical", [
        "a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts",
      ]);
      const result = partitionGroupFiles(group, 4);
      expect(result).toHaveLength(2);
    });

    it("preserves group type and directory in sub-groups", () => {
      const group = makeGroup("auth", "Auth", "horizontal", [
        "a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts",
      ]);
      const result = partitionGroupFiles(group, 2);
      for (const sg of result) {
        expect(sg.type).toBe("horizontal");
        expect(sg.directory).toBe(group.directory);
      }
    });
  });

  describe("runExploration — multi-agent path integration", () => {
    it("uses multi-agent path when total files >= 200", async () => {
      const group1 = makeLargeGroup("g1", "Group 1", 120);
      const group2 = makeLargeGroup("g2", "Group 2", 100);
      const groups = [group1, group2]; // total = 220
      const opts = makeCLIOptions();
      const agent = makeMockExplorationAgent();

      const findings = await runExploration(agent, groups, opts, onProgress);

      expect(findings).toHaveLength(2);
      // Multi-agent: more calls than groups
      expect(agent.run.mock.calls.length).toBeGreaterThan(2);
    });

    it("uses single-agent path when total files < 200", async () => {
      const group1 = makeGroup("g1", "G1", "vertical", ["a.ts", "b.ts"]);
      const group2 = makeGroup("g2", "G2", "vertical", ["c.ts"]);
      const groups = [group1, group2]; // total = 3
      const opts = makeCLIOptions();
      const agent = makeMockExplorationAgent();

      const findings = await runExploration(agent, groups, opts, onProgress);

      expect(findings).toHaveLength(2);
      // Single-agent: exactly one call per group
      expect(agent.run).toHaveBeenCalledTimes(2);
    });

    it("returns findings with original group IDs, not sub-group IDs", async () => {
      const group1 = makeLargeGroup("alpha", "Alpha", 150);
      const group2 = makeLargeGroup("beta", "Beta", 60);
      const groups = [group1, group2]; // total = 210
      const opts = makeCLIOptions();
      const agent = makeMockExplorationAgent();

      const findings = await runExploration(agent, groups, opts, onProgress);

      const groupIds = findings.map((f) => f.groupId);
      expect(groupIds).toContain("alpha");
      expect(groupIds).toContain("beta");
      // No sub-group IDs like "alpha:sub-1" in the final findings
      for (const id of groupIds) {
        expect(id).not.toContain(":sub-");
      }
    });

    it("invokes onGroupComplete for each group with merged findings", async () => {
      const group1 = makeLargeGroup("g1", "G1", 130);
      const group2 = makeLargeGroup("g2", "G2", 80);
      const groups = [group1, group2]; // total = 210
      const opts = makeCLIOptions();
      const agent = makeMockExplorationAgent();
      const onGroupComplete = vi.fn();

      await runExploration(agent, groups, opts, onProgress, onGroupComplete);

      expect(onGroupComplete).toHaveBeenCalledTimes(2);
      const callIds = onGroupComplete.mock.calls.map((c: unknown[]) => c[0]);
      expect(callIds).toContain("g1");
      expect(callIds).toContain("g2");
    });

    it("emits subAgentProgress in progress updates", async () => {
      const group1 = makeLargeGroup("big", "Big", 210);
      const groups = [group1]; // total = 210
      const opts = makeCLIOptions();
      const agent = makeMockExplorationAgent();

      await runExploration(agent, groups, opts, onProgress);

      const statusUpdates = progressUpdates.filter(
        (u) => u.explorationStatuses !== undefined,
      );
      expect(statusUpdates.length).toBeGreaterThan(0);

      // At least one update should contain subAgentProgress
      const hasSubProgress = statusUpdates.some((u) =>
        u.explorationStatuses!.some(
          (s: GroupStatus) => s.subAgentProgress !== undefined,
        ),
      );
      expect(hasSubProgress).toBe(true);
    });

    it("handles partial sub-agent failures gracefully", async () => {
      const group1 = makeLargeGroup("big", "Big", 220);
      const groups = [group1];
      const opts = makeCLIOptions();

      let callCount = 0;
      const runFn = vi.fn(async () => {
        callCount++;
        if (callCount % 3 === 0) {
          throw new Error("Sub-agent failure");
        }
        return makeExplorationFindings("sub");
      });
      const agent = { run: runFn } as any;

      const findings = await runExploration(agent, groups, opts, onProgress);
      // Not all sub-agents failed, so we should have results
      expect(findings.length).toBeGreaterThan(0);
    });

    it("reports group as failed when ALL sub-agents fail", async () => {
      const group1 = makeLargeGroup("doomed", "Doomed", 210);
      const groups = [group1];
      const opts = makeCLIOptions();

      const runFn = vi.fn(async () => {
        throw new Error("Always fails");
      });
      const agent = { run: runFn } as any;

      const findings = await runExploration(agent, groups, opts, onProgress);
      expect(findings).toHaveLength(0);

      const statusUpdates = progressUpdates.filter(
        (u) => u.explorationStatuses !== undefined,
      );
      const lastStatuses = statusUpdates[statusUpdates.length - 1]!.explorationStatuses!;
      const failed = lastStatuses.find((s: GroupStatus) => s.groupId === "doomed");
      expect(failed?.status).toBe("failed");
    });

    it("sets explorationComplete in progress after finishing", async () => {
      const group1 = makeLargeGroup("g1", "G1", 210);
      const groups = [group1];
      const opts = makeCLIOptions();
      const agent = makeMockExplorationAgent();

      await runExploration(agent, groups, opts, onProgress);

      const completionUpdate = progressUpdates.find(
        (u) => u.explorationComplete === true,
      );
      expect(completionUpdate).toBeDefined();
    });
  });
});

// ════════════════════════════════════════════════════════════════════════
// 5. INCREASED ORG WORKER SCALING
// ════════════════════════════════════════════════════════════════════════

describe("5 — Increased org worker scaling", () => {
  const mockedFreemem = vi.mocked(freemem);
  const mockedCpus = vi.mocked(cpus);

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset to defaults: 8 GB free, 8 cores
    mockedFreemem.mockReturnValue(8 * 1024 * 1024 * 1024);
    mockedCpus.mockReturnValue(
      new Array(8).fill({ model: "mock", speed: 2400, times: {} }) as ReturnType<typeof cpus>,
    );
  });

  describe("computeOrgWorkers", () => {
    it("returns 1 for file count <= PARALLEL_THRESHOLD (8)", () => {
      expect(computeOrgWorkers(1, 10)).toBe(1);
      expect(computeOrgWorkers(8, 10)).toBe(1);
    });

    it("returns MIN_ORG_WORKERS (4) at 9 files (just above threshold)", () => {
      expect(computeOrgWorkers(9, 10)).toBe(4);
    });

    it("returns MAX_ORG_WORKERS (7) at 50+ files", () => {
      expect(computeOrgWorkers(50, 10)).toBe(7);
      expect(computeOrgWorkers(100, 10)).toBe(7);
      expect(computeOrgWorkers(500, 10)).toBe(7);
    });

    it("scales monotonically between 9 and 50 files", () => {
      let prev = computeOrgWorkers(9, 10);
      for (let n = 10; n <= 50; n++) {
        const current = computeOrgWorkers(n, 10);
        expect(current).toBeGreaterThanOrEqual(prev);
        prev = current;
      }
    });

    it("respects resource ceiling", () => {
      // Ceiling of 3 should cap result at 3
      expect(computeOrgWorkers(50, 3)).toBe(3);
    });

    it("returns at least 1 even with tiny ceiling", () => {
      expect(computeOrgWorkers(50, 1)).toBe(1);
    });

    it("falls back to computeMaxConcurrency when no ceiling provided", () => {
      // With 8 cores / 8 GB → ceiling 8, 50 files → desired 7 → 7
      const result = computeOrgWorkers(50);
      expect(result).toBe(7);
    });

    it("handles edge case of 0 files", () => {
      expect(computeOrgWorkers(0, 10)).toBe(1);
    });
  });

  describe("resources computeAgentsPerGroup", () => {
    it("returns 1 at or below 200 files", () => {
      expect(resComputeAgentsPerGroup(0, 10)).toBe(1);
      expect(resComputeAgentsPerGroup(100, 10)).toBe(1);
      expect(resComputeAgentsPerGroup(200, 10)).toBe(1);
    });

    it("returns at least MIN_AGENTS_PER_GROUP (4) above threshold", () => {
      expect(resComputeAgentsPerGroup(201, 10)).toBeGreaterThanOrEqual(4);
      expect(resComputeAgentsPerGroup(500, 10)).toBeGreaterThanOrEqual(4);
    });

    it("returns at most MAX_AGENTS_PER_GROUP (8) for very large projects", () => {
      expect(resComputeAgentsPerGroup(5000, 10)).toBeLessThanOrEqual(8);
    });

    it("scales linearly from 4 to 8 over 800-file range above threshold", () => {
      // At threshold + 0 → 4 (just above)
      const low = resComputeAgentsPerGroup(201, 10);
      // At threshold + 800 → 8
      const high = resComputeAgentsPerGroup(1000, 10);
      expect(low).toBe(4);
      expect(high).toBe(8);
    });

    it("always returns at least 4 regardless of resource ceiling", () => {
      // Even with ceiling of 2, MIN_AGENTS_PER_GROUP = 4 takes precedence
      expect(resComputeAgentsPerGroup(500, 2)).toBe(4);
    });

    it("clamps to resource ceiling when ceiling < desired but >= 4", () => {
      // 1000 files → desired=8, ceiling=5 → clamped to 5
      expect(resComputeAgentsPerGroup(1000, 5)).toBe(5);
    });
  });

  describe("org worker constants", () => {
    it("PARALLEL_THRESHOLD is 8", () => {
      expect(PARALLEL_THRESHOLD).toBe(8);
    });

    it("MAX_WORKERS is 7", () => {
      expect(MAX_WORKERS).toBe(7);
    });

    it("MAX_WORKERS aligns with max computeOrgWorkers output", () => {
      // computeOrgWorkers at large file counts should not exceed MAX_WORKERS
      // (when ceiling is high enough)
      const maxComputed = computeOrgWorkers(1000, 100);
      expect(maxComputed).toBeLessThanOrEqual(MAX_WORKERS);
    });
  });
});
