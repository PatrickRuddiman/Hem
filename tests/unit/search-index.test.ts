import { describe, it, expect, beforeEach } from "vitest";
import { SearchIndex } from "../../src/search-index.js";

/*
 * Tests for src/search-index.ts
 *
 * Uses an in-memory SQLite database (:memory:) so tests are fast and
 * isolated — no temp files, no disk I/O required.
 *
 * Covers:
 *   - upsertDoc: insert, skip on same hash, update on changed content
 *   - search: returns ranked results; respects limit; handles empty/invalid queries
 *   - removeDoc: removes from doc_meta and doc_fts; removes source mappings
 *   - setSourceMappings / getDocsForSource: round-trip correctness
 *   - getAllHashes: returns all indexed paths with correct hashes
 */

describe("SearchIndex", () => {
  let index: SearchIndex;

  beforeEach(() => {
    // Open a fresh in-memory DB for each test
    index = SearchIndex.open(":memory:");
  });

  // ── upsertDoc ─────────────────────────────────────────────────────────

  describe("upsertDoc", () => {
    it("returns true and indexes a new doc", () => {
      const updated = index.upsertDoc("auth/login.md", "# Login\n\nAuthentication flow.");
      expect(updated).toBe(true);
      const hashes = index.getAllHashes();
      expect(hashes.has("auth/login.md")).toBe(true);
    });

    it("returns false and skips write when content hash is unchanged", () => {
      const content = "# Same content";
      index.upsertDoc("docs/same.md", content);
      const secondCall = index.upsertDoc("docs/same.md", content);
      expect(secondCall).toBe(false);
    });

    it("returns true and re-indexes when content changes", () => {
      index.upsertDoc("docs/change.md", "Original content");
      const updated = index.upsertDoc("docs/change.md", "Updated content");
      expect(updated).toBe(true);
    });

    it("hash changes reflect updated content in search results", () => {
      index.upsertDoc("docs/token.md", "Nothing about tokens here");
      index.upsertDoc("docs/token.md", "JWT token authentication bearer");
      const results = index.search("JWT token");
      expect(results.some((r) => r.path === "docs/token.md")).toBe(true);
    });
  });

  // ── removeDoc ─────────────────────────────────────────────────────────

  describe("removeDoc", () => {
    it("removes the doc from the index", () => {
      index.upsertDoc("docs/remove-me.md", "# Removal Test\n\nSome content.");
      index.removeDoc("docs/remove-me.md");
      expect(index.getAllHashes().has("docs/remove-me.md")).toBe(false);
    });

    it("removed doc no longer appears in search", () => {
      index.upsertDoc("docs/gone.md", "# Unique phrase xyzzy quux\n\nContent.");
      index.removeDoc("docs/gone.md");
      const results = index.search("xyzzy quux");
      expect(results.some((r) => r.path === "docs/gone.md")).toBe(false);
    });

    it("removes associated source mappings", () => {
      index.upsertDoc("docs/mapped.md", "# Mapped doc");
      index.setSourceMappings("docs/mapped.md", ["src/foo.ts", "src/bar.ts"]);
      index.removeDoc("docs/mapped.md");
      expect(index.getDocsForSource("src/foo.ts")).toEqual([]);
    });

    it("is a no-op for a path that was never indexed", () => {
      expect(() => index.removeDoc("nonexistent/path.md")).not.toThrow();
    });
  });

  // ── search ────────────────────────────────────────────────────────────

  describe("search", () => {
    beforeEach(() => {
      index.upsertDoc("auth/overview.md", "# Authentication Overview\n\nThis covers OAuth2 token-based login flows.");
      index.upsertDoc("db/migrations.md", "# Database Migrations\n\nHow to run PostgreSQL schema migrations.");
      index.upsertDoc("api/rate-limiting.md", "# Rate Limiting\n\nRedis-backed rate limiter for HTTP endpoints.");
      index.upsertDoc("misc/readme.md", "# Project README\n\nGeneral project setup instructions.");
    });

    it("returns relevant results for a keyword query", () => {
      const results = index.search("authentication login");
      expect(results.length).toBeGreaterThan(0);
      expect(results.some((r) => r.path === "auth/overview.md")).toBe(true);
    });

    it("returns results in relevance order (best match first)", () => {
      const results = index.search("PostgreSQL migrations database");
      expect(results[0]?.path).toBe("db/migrations.md");
    });

    it("respects the limit parameter", () => {
      const results = index.search("the", 2);
      expect(results.length).toBeLessThanOrEqual(2);
    });

    it("returns empty array for empty query", () => {
      expect(index.search("")).toEqual([]);
      expect(index.search("   ")).toEqual([]);
    });

    it("returns empty array when no docs are indexed", () => {
      const emptyIndex = SearchIndex.open(":memory:");
      expect(emptyIndex.search("anything")).toEqual([]);
    });

    it("returns empty array gracefully for FTS syntax edge cases", () => {
      // Queries that might produce FTS5 syntax errors should not throw
      expect(() => index.search("*")).not.toThrow();
      expect(() => index.search("\"")).not.toThrow();
    });

    it("returns snippets for each result", () => {
      const results = index.search("Redis rate limiter");
      for (const r of results) {
        expect(typeof r.snippet).toBe("string");
      }
    });
  });

  // ── setSourceMappings / getDocsForSource ───────────────────────────────

  describe("setSourceMappings and getDocsForSource", () => {
    it("round-trips source → doc mapping", () => {
      index.upsertDoc("auth/guide.md", "# Auth Guide");
      index.setSourceMappings("auth/guide.md", ["src/auth/login.ts", "src/auth/session.ts"]);
      expect(index.getDocsForSource("src/auth/login.ts")).toContain("auth/guide.md");
      expect(index.getDocsForSource("src/auth/session.ts")).toContain("auth/guide.md");
    });

    it("multiple docs can map to the same source file", () => {
      index.upsertDoc("auth/login.md", "# Login");
      index.upsertDoc("auth/session.md", "# Session");
      index.setSourceMappings("auth/login.md", ["src/auth.ts"]);
      index.setSourceMappings("auth/session.md", ["src/auth.ts"]);
      const docs = index.getDocsForSource("src/auth.ts");
      expect(docs).toContain("auth/login.md");
      expect(docs).toContain("auth/session.md");
    });

    it("replaces existing mappings when called again for the same doc", () => {
      index.upsertDoc("docs/a.md", "# A");
      index.setSourceMappings("docs/a.md", ["src/old.ts"]);
      index.setSourceMappings("docs/a.md", ["src/new.ts"]);
      expect(index.getDocsForSource("src/old.ts")).not.toContain("docs/a.md");
      expect(index.getDocsForSource("src/new.ts")).toContain("docs/a.md");
    });

    it("returns empty array for a source file with no mappings", () => {
      expect(index.getDocsForSource("src/unmapped.ts")).toEqual([]);
    });
  });

  // ── getAllHashes ───────────────────────────────────────────────────────

  describe("getAllHashes", () => {
    it("returns empty map when no docs indexed", () => {
      expect(index.getAllHashes().size).toBe(0);
    });

    it("returns correct paths and hashes after upsert", () => {
      index.upsertDoc("a/b.md", "content A");
      index.upsertDoc("c/d.md", "content B");
      const hashes = index.getAllHashes();
      expect(hashes.size).toBe(2);
      expect(hashes.has("a/b.md")).toBe(true);
      expect(hashes.has("c/d.md")).toBe(true);
    });

    it("does not include removed docs", () => {
      index.upsertDoc("docs/temp.md", "temporary");
      index.removeDoc("docs/temp.md");
      expect(index.getAllHashes().has("docs/temp.md")).toBe(false);
    });

    it("reflects updated hash after content change", () => {
      index.upsertDoc("docs/versioned.md", "version 1");
      const hashV1 = index.getAllHashes().get("docs/versioned.md")!;
      index.upsertDoc("docs/versioned.md", "version 2");
      const hashV2 = index.getAllHashes().get("docs/versioned.md")!;
      expect(hashV1).not.toBe(hashV2);
    });
  });
});
