import { describe, it, expect } from "vitest";
import { mergeExplorationFindings } from "../../src/merge-utils.js";
import type {
  ExplorationFindings,
  CodeQuestion,
  IntegrationDiscovery,
  ComplexitySignal,
  StyleGuideReference,
} from "../../src/types.js";

function makeFindings(overrides?: Partial<ExplorationFindings>): ExplorationFindings {
  return {
    groupId: overrides?.groupId ?? "test-group",
    questions: overrides?.questions ?? [],
    integrations: overrides?.integrations ?? [],
    complexitySignals: overrides?.complexitySignals ?? [],
    crossGroupDependencies: overrides?.crossGroupDependencies ?? [],
    styleGuides: overrides?.styleGuides ?? [],
    summary: overrides?.summary ?? "Default summary.",
  };
}

describe("mergeExplorationFindings", () => {
  // ── Error handling ──────────────────────────────────────────────────

  it("should throw when findings array is empty", () => {
    expect(() => mergeExplorationFindings([], "g1")).toThrow("at least one");
  });

  // ── Single findings passthrough ─────────────────────────────────────

  it("should return the single findings with overridden groupId", () => {
    const single = makeFindings({
      groupId: "old",
      questions: [{ question: "Why?", context: "ctx", category: "conceptual" }],
      summary: "A summary.",
    });
    const result = mergeExplorationFindings([single], "new");

    expect(result.groupId).toBe("new");
    expect(result.questions).toEqual(single.questions);
    expect(result.summary).toBe("A summary.");
  });

  // ── Question deduplication ──────────────────────────────────────────

  it("should deduplicate questions by case-insensitive question text", () => {
    const f1 = makeFindings({
      questions: [{ question: "Where is data stored?", context: "ctx1", category: "operational" }],
    });
    const f2 = makeFindings({
      questions: [{ question: "where is data stored?", context: "ctx2", category: "operational" }],
    });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.questions).toHaveLength(1);
  });

  it("should keep distinct questions from multiple findings", () => {
    const f1 = makeFindings({
      questions: [{ question: "How does auth work?", context: "ctx1", category: "architectural" }],
    });
    const f2 = makeFindings({
      questions: [{ question: "How is data persisted?", context: "ctx2", category: "operational" }],
    });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.questions).toHaveLength(2);
  });

  it("should preserve the first occurrence when deduplicating questions", () => {
    const f1 = makeFindings({
      questions: [{ question: "Where is data stored?", context: "first-context", category: "operational" }],
    });
    const f2 = makeFindings({
      questions: [{ question: "where is data stored?", context: "second-context", category: "operational" }],
    });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.questions[0]!.context).toBe("first-context");
  });

  // ── Integration merging ─────────────────────────────────────────────

  it("should merge integrations by case-insensitive name", () => {
    const f1 = makeFindings({
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["src/cache.ts"], operationalQuestions: [] },
      ],
    });
    const f2 = makeFindings({
      integrations: [
        { name: "redis", type: "database", sourceLocations: ["src/session.ts"], operationalQuestions: [] },
      ],
    });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.integrations).toHaveLength(1);
    expect(result.integrations[0]!.sourceLocations).toContain("src/cache.ts");
    expect(result.integrations[0]!.sourceLocations).toContain("src/session.ts");
  });

  it("should union operationalQuestions across duplicate integrations", () => {
    const f1 = makeFindings({
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["a.ts"], operationalQuestions: ["How to scale?"] },
      ],
    });
    const f2 = makeFindings({
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["b.ts"], operationalQuestions: ["How to monitor?"] },
      ],
    });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.integrations[0]!.operationalQuestions).toContain("How to scale?");
    expect(result.integrations[0]!.operationalQuestions).toContain("How to monitor?");
  });

  it("should keep first non-undefined officialDocsUrl", () => {
    const f1 = makeFindings({
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["a.ts"], operationalQuestions: [] },
      ],
    });
    const f2 = makeFindings({
      integrations: [
        {
          name: "Redis",
          type: "database",
          sourceLocations: ["b.ts"],
          operationalQuestions: [],
          officialDocsUrl: "https://redis.io/docs",
        },
      ],
    });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.integrations[0]!.officialDocsUrl).toBe("https://redis.io/docs");
  });

  it("should keep distinct integrations from multiple findings", () => {
    const f1 = makeFindings({
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["a.ts"], operationalQuestions: [] },
      ],
    });
    const f2 = makeFindings({
      integrations: [
        { name: "PostgreSQL", type: "database", sourceLocations: ["b.ts"], operationalQuestions: [] },
      ],
    });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.integrations).toHaveLength(2);
  });

  it("should deduplicate sourceLocations within merged integrations", () => {
    const f1 = makeFindings({
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["src/cache.ts"], operationalQuestions: [] },
      ],
    });
    const f2 = makeFindings({
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["src/cache.ts"], operationalQuestions: [] },
      ],
    });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.integrations[0]!.sourceLocations).toHaveLength(1);
    expect(result.integrations[0]!.sourceLocations[0]).toBe("src/cache.ts");
  });

  // ── Complexity signal deduplication ─────────────────────────────────

  it("should deduplicate complexity signals by type and description", () => {
    const f1 = makeFindings({
      complexitySignals: [
        {
          type: "data-flow",
          description: "Complex ETL pipeline",
          involvedFiles: ["src/etl.ts"],
          diagramType: "flowchart",
        },
      ],
    });
    const f2 = makeFindings({
      complexitySignals: [
        {
          type: "data-flow",
          description: "complex etl pipeline",
          involvedFiles: ["src/transform.ts"],
          diagramType: "flowchart",
        },
      ],
    });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.complexitySignals).toHaveLength(1);
    expect(result.complexitySignals[0]!.involvedFiles).toContain("src/etl.ts");
    expect(result.complexitySignals[0]!.involvedFiles).toContain("src/transform.ts");
  });

  it("should keep distinct complexity signals", () => {
    const f1 = makeFindings({
      complexitySignals: [
        {
          type: "data-flow",
          description: "ETL pipeline",
          involvedFiles: ["src/etl.ts"],
          diagramType: "flowchart",
        },
      ],
    });
    const f2 = makeFindings({
      complexitySignals: [
        {
          type: "state-machine",
          description: "Order lifecycle",
          involvedFiles: ["src/order.ts"],
          diagramType: "state",
        },
      ],
    });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.complexitySignals).toHaveLength(2);
  });

  // ── Cross-group dependencies ────────────────────────────────────────

  it("should deduplicate cross-group dependencies", () => {
    const f1 = makeFindings({ crossGroupDependencies: ["auth-feature", "db-layer"] });
    const f2 = makeFindings({ crossGroupDependencies: ["auth-feature", "api-gateway"] });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.crossGroupDependencies).toHaveLength(3);
    expect(result.crossGroupDependencies).toContain("auth-feature");
    expect(result.crossGroupDependencies).toContain("db-layer");
    expect(result.crossGroupDependencies).toContain("api-gateway");
  });

  it("should combine unique dependencies from multiple findings", () => {
    const f1 = makeFindings({ crossGroupDependencies: ["dep-a"] });
    const f2 = makeFindings({ crossGroupDependencies: ["dep-b"] });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.crossGroupDependencies).toHaveLength(2);
    expect(result.crossGroupDependencies).toContain("dep-a");
    expect(result.crossGroupDependencies).toContain("dep-b");
  });

  // ── Style guide deduplication ───────────────────────────────────────

  it("should deduplicate style guides by filePath", () => {
    const sg: StyleGuideReference = {
      name: "ESLint config",
      filePath: ".eslintrc.json",
      type: "linter",
      description: "Linting rules",
    };
    const f1 = makeFindings({ styleGuides: [sg] });
    const f2 = makeFindings({ styleGuides: [{ ...sg, name: "ESLint" }] });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.styleGuides).toHaveLength(1);
    expect(result.styleGuides[0]!.name).toBe("ESLint config"); // first wins
  });

  it("should keep distinct style guides with different filePaths", () => {
    const sg1: StyleGuideReference = {
      name: "ESLint config",
      filePath: ".eslintrc.json",
      type: "linter",
      description: "Linting rules",
    };
    const sg2: StyleGuideReference = {
      name: "Prettier config",
      filePath: ".prettierrc",
      type: "formatter",
      description: "Formatting rules",
    };
    const f1 = makeFindings({ styleGuides: [sg1] });
    const f2 = makeFindings({ styleGuides: [sg2] });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.styleGuides).toHaveLength(2);
  });

  // ── Summary combination ─────────────────────────────────────────────

  it("should combine summaries with double newline separator", () => {
    const f1 = makeFindings({ summary: "First perspective." });
    const f2 = makeFindings({ summary: "Second perspective." });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.summary).toBe("First perspective.\n\nSecond perspective.");
  });

  it("should skip empty summaries when combining", () => {
    const f1 = makeFindings({ summary: "" });
    const f2 = makeFindings({ summary: "Only real summary." });

    const result = mergeExplorationFindings([f1, f2], "g1");
    expect(result.summary).toBe("Only real summary.");
  });

  // ── Does not mutate inputs ──────────────────────────────────────────

  it("should not mutate the input findings objects", () => {
    const f1 = makeFindings({
      questions: [{ question: "Q1?", context: "c1", category: "conceptual" }],
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["a.ts"], operationalQuestions: ["scale?"] },
      ],
      complexitySignals: [
        { type: "data-flow", description: "ETL", involvedFiles: ["etl.ts"], diagramType: "flowchart" },
      ],
      crossGroupDependencies: ["dep-a"],
      styleGuides: [{ name: "ESLint", filePath: ".eslintrc.json", type: "linter", description: "Lint" }],
      summary: "Summary 1.",
    });
    const f2 = makeFindings({
      questions: [{ question: "Q1?", context: "c2", category: "operational" }],
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["b.ts"], operationalQuestions: ["monitor?"] },
      ],
      complexitySignals: [
        { type: "data-flow", description: "ETL", involvedFiles: ["transform.ts"], diagramType: "flowchart" },
      ],
      crossGroupDependencies: ["dep-a", "dep-b"],
      styleGuides: [{ name: "Prettier", filePath: ".prettierrc", type: "formatter", description: "Format" }],
      summary: "Summary 2.",
    });

    // Deep clone for comparison
    const f1Clone = JSON.parse(JSON.stringify(f1)) as ExplorationFindings;
    const f2Clone = JSON.parse(JSON.stringify(f2)) as ExplorationFindings;

    mergeExplorationFindings([f1, f2], "merged");

    expect(f1).toEqual(f1Clone);
    expect(f2).toEqual(f2Clone);
  });

  // ── Merging more than two ───────────────────────────────────────────

  it("should merge three or more findings correctly", () => {
    const f1 = makeFindings({
      questions: [{ question: "What is X?", context: "ctx1", category: "conceptual" }],
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["a.ts"], operationalQuestions: ["q1"] },
      ],
      crossGroupDependencies: ["dep-a"],
      summary: "Part 1.",
    });
    const f2 = makeFindings({
      questions: [
        { question: "what is x?", context: "ctx2", category: "conceptual" },
        { question: "How does Y work?", context: "ctx3", category: "architectural" },
      ],
      integrations: [
        { name: "Redis", type: "database", sourceLocations: ["b.ts"], operationalQuestions: ["q2"] },
      ],
      crossGroupDependencies: ["dep-a", "dep-b"],
      summary: "Part 2.",
    });
    const f3 = makeFindings({
      questions: [{ question: "Where is Z?", context: "ctx4", category: "operational" }],
      integrations: [
        { name: "PostgreSQL", type: "database", sourceLocations: ["c.ts"], operationalQuestions: [] },
      ],
      crossGroupDependencies: ["dep-c"],
      summary: "Part 3.",
    });

    const result = mergeExplorationFindings([f1, f2, f3], "merged");

    // Questions: "What is X?" (deduped), "How does Y work?", "Where is Z?" = 3
    expect(result.questions).toHaveLength(3);

    // Integrations: Redis (merged), PostgreSQL = 2
    expect(result.integrations).toHaveLength(2);
    const redis = result.integrations.find((i) => i.name === "Redis")!;
    expect(redis.sourceLocations).toContain("a.ts");
    expect(redis.sourceLocations).toContain("b.ts");
    expect(redis.operationalQuestions).toContain("q1");
    expect(redis.operationalQuestions).toContain("q2");

    // Dependencies: dep-a, dep-b, dep-c = 3
    expect(result.crossGroupDependencies).toHaveLength(3);

    // Summary: all three combined
    expect(result.summary).toBe("Part 1.\n\nPart 2.\n\nPart 3.");

    expect(result.groupId).toBe("merged");
  });
});
