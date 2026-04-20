/**
 * SQLite-backed search index for existing documentation files.
 *
 * Provides:
 *  - Full-text search (FTS5 with porter stemmer) over doc content
 *  - Incremental updates via SHA-256 hash comparison (re-index only changed docs)
 *  - Source-file → doc-file mapping for targeted regeneration
 *
 * Stored in `.hem/search-index.db` alongside the grouping cache.
 *
 * Architecture:
 *   - `doc_meta`: tracks path → content_hash for incremental update decisions
 *   - `doc_fts`: FTS5 virtual table for ranked keyword search
 *   - `source_doc_map`: many-to-many map from source code files to doc files
 *
 * The main process opens the index read-write to build/update it.
 * The optional `hem-search` MCP server opens it read-only for agent queries.
 */

import Database from "better-sqlite3";
import type { Database as DatabaseType } from "better-sqlite3";
import { createHash } from "node:crypto";
import { mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

// ── Schema DDL ────────────────────────────────────────────────────────

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS doc_meta (
  path         TEXT PRIMARY KEY,
  content_hash TEXT NOT NULL,
  indexed_at   INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS doc_fts USING fts5(
  path UNINDEXED,
  content,
  tokenize = 'porter ascii'
);

CREATE TABLE IF NOT EXISTS source_doc_map (
  source_path TEXT NOT NULL,
  doc_path    TEXT NOT NULL,
  PRIMARY KEY (source_path, doc_path)
);

CREATE INDEX IF NOT EXISTS idx_sdm_doc ON source_doc_map(doc_path);
`;

// ── SearchIndex ───────────────────────────────────────────────────────

export interface SearchResult {
  path: string;
  snippet: string;
}

export class SearchIndex {
  private constructor(private readonly db: DatabaseType) {}

  /**
   * Open (or create) the SQLite index at the given path.
   * The parent directory is created if it does not exist.
   *
   * @param dbPath   - Absolute path to the `.db` file.
   * @param readonly - When `true`, open in read-only mode (for MCP server).
   */
  static open(dbPath: string, readonly = false): SearchIndex {
    if (!readonly) {
      const dir = dirname(dbPath);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
    }

    const db = new Database(dbPath, { readonly });

    if (!readonly) {
      // Apply schema (idempotent)
      db.exec(SCHEMA_SQL);
    }

    return new SearchIndex(db);
  }

  /**
   * Upsert a document into the index.
   *
   * Computes SHA-256 of `content`. If the stored hash matches, skips the write
   * and returns `false`. Otherwise (re)indexes and returns `true`.
   */
  upsertDoc(path: string, content: string): boolean {
    const hash = sha256(content);

    const existing = this.db
      .prepare<[string], { content_hash: string }>("SELECT content_hash FROM doc_meta WHERE path = ?")
      .get(path);

    if (existing?.content_hash === hash) {
      return false;
    }

    const deleteFts = this.db.prepare("DELETE FROM doc_fts WHERE path = ?");
    const insertFts = this.db.prepare("INSERT INTO doc_fts(path, content) VALUES (?, ?)");
    const upsertMeta = this.db.prepare(
      "INSERT INTO doc_meta(path, content_hash, indexed_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(path) DO UPDATE SET content_hash = excluded.content_hash, indexed_at = excluded.indexed_at",
    );

    this.db.transaction(() => {
      deleteFts.run(path);
      insertFts.run(path, content);
      upsertMeta.run(path, hash, Date.now());
    })();

    return true;
  }

  /**
   * Remove a document from the index and its source mappings.
   */
  removeDoc(path: string): void {
    this.db.prepare("DELETE FROM doc_fts WHERE path = ?").run(path);
    this.db.prepare("DELETE FROM doc_meta WHERE path = ?").run(path);
    this.db.prepare("DELETE FROM source_doc_map WHERE doc_path = ?").run(path);
  }

  /**
   * Full-text search over indexed doc content.
   *
   * Returns up to `limit` results ranked by BM25 relevance, each with a
   * short snippet highlighting matching terms.
   *
   * Returns an empty array if the query is blank or produces no results.
   */
  search(query: string, limit = 5): SearchResult[] {
    const trimmed = query.trim();
    if (!trimmed) return [];

    // Build a safe FTS5 query: extract alphanumeric words and join with spaces.
    // FTS5 treats space-separated words as implicit AND, so each word must
    // appear in the document. Quoting the whole query as a phrase would require
    // exact adjacency, which is too strict for our use case.
    const words = trimmed
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1);

    if (words.length === 0) return [];

    const safeQuery = words.join(" ");

    try {
      const rows = this.db
        .prepare<[string, number], { path: string; snippet: string }>(
          `SELECT path,
                  snippet(doc_fts, 1, '<b>', '</b>', '…', 24) AS snippet
           FROM doc_fts
           WHERE doc_fts MATCH ?
           ORDER BY rank
           LIMIT ?`,
        )
        .all(safeQuery, limit);

      return rows.map((r) => ({ path: r.path, snippet: r.snippet }));
    } catch {
      // FTS5 syntax error (e.g., query is just punctuation) — return nothing
      return [];
    }
  }

  /**
   * Replace the source-file → doc-file mappings for a given doc.
   *
   * Any previously recorded source paths for `docPath` are removed first.
   */
  setSourceMappings(docPath: string, sourcePaths: string[]): void {
    const deleteExisting = this.db.prepare("DELETE FROM source_doc_map WHERE doc_path = ?");
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO source_doc_map(source_path, doc_path) VALUES (?, ?)",
    );
    this.db.transaction((paths: string[]) => {
      deleteExisting.run(docPath);
      for (const sp of paths) {
        insert.run(sp, docPath);
      }
    })(sourcePaths);
  }

  /**
   * Returns the paths of all docs that cover a given source file.
   */
  getDocsForSource(sourcePath: string): string[] {
    const rows = this.db
      .prepare<[string], { doc_path: string }>(
        "SELECT doc_path FROM source_doc_map WHERE source_path = ?",
      )
      .all(sourcePath);
    return rows.map((r) => r.doc_path);
  }

  /**
   * Returns a map of all indexed paths to their stored content hashes.
   * Used during startup to determine which docs are stale or deleted.
   */
  getAllHashes(): Map<string, string> {
    const rows = this.db
      .prepare<[], { path: string; content_hash: string }>("SELECT path, content_hash FROM doc_meta")
      .all();
    return new Map(rows.map((r) => [r.path, r.content_hash]));
  }

  /** Close the underlying database connection. */
  close(): void {
    this.db.close();
  }
}

// ── Helpers ───────────────────────────────────────────────────────────

function sha256(input: string): string {
  return createHash("sha256").update(input, "utf-8").digest("hex");
}
