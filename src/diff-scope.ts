/**
 * Diff-based scoping for incremental documentation generation.
 *
 * When a previous Hem run's commit SHA is available in `changelog.md`,
 * this module filters the discovered source files down to only those
 * that changed since the last run. This enables incremental generation
 * where only modified/added source files are re-documented.
 *
 * Reference: specs/004-changelog-diff-scope.
 */

import type { FileInfo } from "./types.js";

// ── Scope to Changed Files ────────────────────────────────────────────

/**
 * Filters discovered source files to only those that changed since the
 * last Hem run.
 *
 * Matches are performed by comparing `FileInfo.path` (relative to source
 * root) against the paths returned by `git diff --name-only`. The
 * comparison normalizes forward slashes for cross-platform consistency.
 *
 * @param allFiles      - All discovered source files from the discovery phase.
 * @param changedPaths  - Relative paths of changed files from `computeChangedFiles()`.
 * @returns The subset of `allFiles` whose paths appear in `changedPaths`.
 */
export function scopeToChangedFiles(
  allFiles: FileInfo[],
  changedPaths: string[],
): FileInfo[] {
  // Build a set for O(1) lookup, normalizing path separators
  const changedSet = new Set(
    changedPaths.map((p) => p.replace(/\\/g, "/")),
  );

  return allFiles.filter((f) =>
    changedSet.has(f.path.replace(/\\/g, "/")),
  );
}
