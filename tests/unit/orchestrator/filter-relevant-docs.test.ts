import { describe, it, expect } from "vitest";
import { filterRelevantDocs } from "../../../src/orchestrator.js";
import type { FileGroup, ExplorationFindings } from "../../../src/types.js";
import { makeGroup, makeExplorationFindings } from "./_fixtures.js";

/*
 * Tests for filterRelevantDocs() — per-group filtering of existing docs.
 *
 * Covers:
 *   - Pass-through when docs count <= MAX_RELEVANT_DOCS (10)
 *   - Scoring by path overlap with group directory/files
 *   - Scoring by group label/ID keywords in doc headings
 *   - Scoring by exploration findings topic keywords in doc content
 *   - Cap at 10 relevant docs + remainder as mentionedPaths
 *   - Edge cases: empty docs, no findings, no overlap
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeDoc(path: string, content: string): { path: string; content: string } {
  return { path, content };
}

function makeDocs(count: number, prefix = "doc"): Array<{ path: string; content: string }> {
  return Array.from({ length: count }, (_, i) =>
    makeDoc(`${prefix}/${prefix}-${i}.md`, `# Document ${i}\n\nGeneric content for doc ${i}.`),
  );
}

// ── Tests ────────────────────────────────────────────────────────────────

describe("filterRelevantDocs", () => {
  // ── Pass-through for small doc sets ──────────────────────────────────

  it("should return all docs as relevant when count <= 10", () => {
    const docs = makeDocs(5);
    const group = makeGroup("auth", "Authentication", "vertical", ["auth/login.ts"]);

    const result = filterRelevantDocs(docs, group, undefined);

    expect(result.relevantDocs).toEqual(docs);
    expect(result.mentionedPaths).toEqual([]);
  });

  it("should return all docs as relevant when count equals exactly 10", () => {
    const docs = makeDocs(10);
    const group = makeGroup("auth", "Authentication", "vertical", ["auth/login.ts"]);

    const result = filterRelevantDocs(docs, group, undefined);

    expect(result.relevantDocs).toEqual(docs);
    expect(result.mentionedPaths).toEqual([]);
  });

  it("should return empty arrays for empty input", () => {
    const group = makeGroup("auth", "Authentication", "vertical", ["auth/login.ts"]);

    const result = filterRelevantDocs([], group, undefined);

    expect(result.relevantDocs).toEqual([]);
    expect(result.mentionedPaths).toEqual([]);
  });

  // ── Cap at 10 when more than 10 docs ──────────────────────────────────

  it("should cap relevant docs at 10 and put rest in mentionedPaths", () => {
    const docs = makeDocs(15);
    const group = makeGroup("auth", "Authentication", "vertical", ["auth/login.ts"]);

    const result = filterRelevantDocs(docs, group, undefined);

    expect(result.relevantDocs).toHaveLength(10);
    expect(result.mentionedPaths).toHaveLength(5);
  });

  it("should put mentionedPaths as string paths only (no content)", () => {
    const docs = makeDocs(12);
    const group = makeGroup("auth", "Authentication", "vertical", ["auth/login.ts"]);

    const result = filterRelevantDocs(docs, group, undefined);

    for (const p of result.mentionedPaths) {
      expect(typeof p).toBe("string");
    }
    // Every mentioned path should be from the original docs
    for (const p of result.mentionedPaths) {
      expect(docs.some((d) => d.path === p)).toBe(true);
    }
  });

  // ── Path overlap scoring ──────────────────────────────────────────────

  it("should rank docs with matching directory segments higher", () => {
    const group = makeGroup("user-auth", "User Auth", "vertical", ["auth/login.ts", "auth/session.ts"]);

    // 11 docs: one shares "auth" path segment, rest are generic
    const docs = [
      ...makeDocs(10, "generic"),
      makeDoc("auth/overview.md", "# Auth Overview\n\nGeneral auth info."),
    ];

    const result = filterRelevantDocs(docs, group, undefined);

    // The auth doc should be in the relevant set (scored higher due to path overlap)
    expect(result.relevantDocs.some((d) => d.path === "auth/overview.md")).toBe(true);
  });

  it("should score multiple path segment matches cumulatively", () => {
    const group = makeGroup("db-migrations", "DB Migrations", "vertical", [
      "db/migrations/init.ts",
      "db/migrations/v2.ts",
    ]);

    // Docs: one matches "db" and "migrations", another matches nothing
    const docs = [
      ...makeDocs(10, "unrelated"),
      makeDoc("db/migrations/guide.md", "# Migration Guide\n\nHow to run migrations."),
    ];

    const result = filterRelevantDocs(docs, group, undefined);

    // The db/migrations doc should be in the relevant set
    expect(result.relevantDocs.some((d) => d.path === "db/migrations/guide.md")).toBe(true);
  });

  // ── Label/ID keyword scoring ──────────────────────────────────────────

  it("should rank docs with group label keywords in heading higher", () => {
    const group = makeGroup("payment-processing", "Payment Processing", "vertical", ["payments/charge.ts"]);

    const docs = [
      ...makeDocs(10, "filler"),
      makeDoc("billing/payments.md", "# Payment Processing\n\nHow payments work."),
    ];

    const result = filterRelevantDocs(docs, group, undefined);

    expect(result.relevantDocs.some((d) => d.path === "billing/payments.md")).toBe(true);
  });

  it("should rank docs with group ID segments in heading higher", () => {
    const group = makeGroup("user-auth", "Authentication", "vertical", ["auth/login.ts"]);

    // Doc heading contains "auth" from group ID "user-auth"
    const docs = [
      ...makeDocs(10, "noise"),
      makeDoc("security/auth-guide.md", "# Auth Security Guide\n\nSecurity overview."),
    ];

    const result = filterRelevantDocs(docs, group, undefined);

    expect(result.relevantDocs.some((d) => d.path === "security/auth-guide.md")).toBe(true);
  });

  // ── Topic keyword scoring (from exploration findings) ─────────────────

  it("should rank docs higher when they contain exploration topic keywords", () => {
    const group = makeGroup("api-layer", "API Layer", "vertical", ["api/routes.ts"]);
    const findings = makeExplorationFindings("api-layer", {
      summary: "The API layer handles HTTP routing, request validation, and JSON serialization.",
      questions: [
        {
          question: "How does rate limiting work?",
          context: "Rate limiter middleware in api/routes.ts",
          category: "operational",
        },
      ],
      integrations: [
        {
          name: "Redis",
          type: "database",
          sourceLocations: ["api/cache.ts"],
          operationalQuestions: ["How is the cache invalidated?"],
        },
      ],
    });

    const docs = [
      ...makeDocs(10, "irrelevant"),
      makeDoc("infrastructure/rate-limiting.md", "# Rate Limiting\n\nRedis-backed rate limiter for HTTP routing."),
    ];

    const result = filterRelevantDocs(docs, group, findings);

    // Doc about rate limiting + redis should score high due to topic keyword overlap
    expect(result.relevantDocs.some((d) => d.path === "infrastructure/rate-limiting.md")).toBe(true);
  });

  it("should work without exploration findings (no topic scoring)", () => {
    const group = makeGroup("core", "Core Module", "vertical", ["core/main.ts"]);

    const docs = makeDocs(15);

    // Should not throw and should still produce valid output
    const result = filterRelevantDocs(docs, group, undefined);

    expect(result.relevantDocs).toHaveLength(10);
    expect(result.mentionedPaths).toHaveLength(5);
  });

  // ── Combined scoring ──────────────────────────────────────────────────

  it("should prefer docs with multiple relevance signals", () => {
    const group = makeGroup("user-service", "User Service", "vertical", [
      "user/controller.ts",
      "user/repository.ts",
    ]);
    const findings = makeExplorationFindings("user-service", {
      summary: "The user service manages user registration, profile updates, and authentication.",
      integrations: [
        {
          name: "PostgreSQL",
          type: "database",
          sourceLocations: ["user/repository.ts"],
          operationalQuestions: ["How is the user table structured?"],
        },
      ],
    });

    // 12 docs: one is highly relevant (path + label + topic), rest are generic
    const docs = [
      ...makeDocs(11, "random"),
      // This doc matches: path "user" + heading "User" + topic "registration"
      makeDoc("user/getting-started.md", "# User Registration\n\nHow user registration and authentication work in PostgreSQL."),
    ];

    const result = filterRelevantDocs(docs, group, findings);

    // The highly relevant doc should definitely be in the top 10
    expect(result.relevantDocs.some((d) => d.path === "user/getting-started.md")).toBe(true);
    // And one of the generic docs should be in mentionedPaths
    expect(result.mentionedPaths).toHaveLength(2);
  });

  // ── Stability / ordering ──────────────────────────────────────────────

  it("should preserve relative order for equally-scored docs", () => {
    const group = makeGroup("misc", "Miscellaneous", "horizontal", ["misc/utils.ts"]);

    // All docs have zero relevance to "misc" — order should be stable
    const docs = makeDocs(12, "generic");

    const result = filterRelevantDocs(docs, group, undefined);

    // The relevant docs should be the first 10 (stable sort preserves insertion order)
    for (let i = 0; i < 10; i++) {
      expect(result.relevantDocs[i]!.path).toBe(docs[i]!.path);
    }
    // Mentioned should be the last 2
    expect(result.mentionedPaths).toEqual([docs[10]!.path, docs[11]!.path]);
  });

  // ── All docs go to relevant, none to mentioned ──────────────────────

  it("should not duplicate any doc between relevant and mentioned", () => {
    const group = makeGroup("auth", "Authentication", "vertical", ["auth/login.ts"]);
    const docs = makeDocs(20);

    const result = filterRelevantDocs(docs, group, undefined);

    const allPaths = [
      ...result.relevantDocs.map((d) => d.path),
      ...result.mentionedPaths,
    ];
    const uniquePaths = new Set(allPaths);
    expect(uniquePaths.size).toBe(allPaths.length);
    // Total should equal input count
    expect(allPaths.length).toBe(20);
  });
});
