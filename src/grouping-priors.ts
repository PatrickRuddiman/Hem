/**
 * Structural priors for the deterministic grouping phase.
 *
 * The grouping pipeline respects two priors before falling back to derived
 * clustering:
 *
 *   1. **Existing docs-folder scaffolding** — top-level subfolders of the
 *      destination directory (e.g. `docs/auth/`, `docs/api/`) become
 *      candidate group labels. Source files flow into the matching bucket.
 *   2. **Src top-level structure** — depth-1 directories in the source tree
 *      that contain enough files are promoted as group labels, preserving
 *      parent-child nesting.
 *
 * This module handles prior #1 (destination scan) and exports matching
 * utilities that `src/grouping.ts` uses for both priors.
 */

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

// ── Types ───────────────────────────────────────────────────────────────

/** A candidate group label derived from an existing docs-folder. */
export interface DocFolderPrior {
  /** Folder name as it appears on disk (display label, original casing). */
  name: string;
  /** Lowercased key used for matching source files. */
  key: string;
}

/** Collected priors from the destination directory. */
export interface GroupingPriors {
  /**
   * Top-level doc subfolders that should anchor grouping. Empty when the
   * destination doesn't exist yet or has no subfolders.
   */
  docFolders: DocFolderPrior[];
}

// ── Public API ──────────────────────────────────────────────────────────

/**
 * Scan the destination directory for top-level subfolders and return them
 * as grouping priors. When the destination doesn't exist or contains no
 * subdirectories, returns empty priors.
 *
 * Folders prefixed with `.` or `_` are ignored (treated as metadata).
 */
export async function loadGroupingPriors(
  destinationPath: string,
): Promise<GroupingPriors> {
  let entries: string[];
  try {
    entries = await readdir(destinationPath);
  } catch {
    return { docFolders: [] };
  }

  const docFolders: DocFolderPrior[] = [];
  for (const entry of entries) {
    if (entry.startsWith(".") || entry.startsWith("_")) continue;
    const entryPath = join(destinationPath, entry);
    let stats;
    try {
      stats = await stat(entryPath);
    } catch {
      continue;
    }
    if (!stats.isDirectory()) continue;
    docFolders.push({ name: entry, key: normalizeFolderKey(entry) });
  }

  // Stable ordering for reproducible runs.
  docFolders.sort((a, b) => a.key.localeCompare(b.key));
  return { docFolders };
}

/**
 * Test whether a file should be assigned to a doc-folder prior.
 *
 * Three match modes (any one counts as a hit):
 *   1. The folder key appears as a directory segment in the file's path.
 *   2. The file's stem contains the folder key as a word-boundary token.
 *   3. The file's deepest common directory matches the folder key.
 */
export function matchDocFolder(
  filePath: string,
  priors: readonly DocFolderPrior[],
): DocFolderPrior | null {
  if (priors.length === 0) return null;

  const segments = filePath.split("/").map((s) => s.toLowerCase());
  const fileStem = extractStem(segments[segments.length - 1] ?? "");

  // Prefer the prior with the longest key match to avoid `auth` stealing
  // files that should go to `authentication`.
  let best: { prior: DocFolderPrior; score: number } | null = null;

  for (const prior of priors) {
    const score = scoreMatch(segments, fileStem, prior.key);
    if (score > 0 && (!best || score > best.score)) {
      best = { prior, score };
    }
  }

  return best?.prior ?? null;
}

/**
 * Normalize a folder name to a matching key. Lowercases and collapses
 * underscores/spaces to hyphens so `User_Auth/` and `user-auth/` share a
 * key.
 */
export function normalizeFolderKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

// ── Internal helpers ────────────────────────────────────────────────────

function extractStem(basename: string): string {
  const dotIndex = basename.indexOf(".");
  return (dotIndex === -1 ? basename : basename.substring(0, dotIndex)).toLowerCase();
}

/**
 * Scoring:
 *   - 3 for a directory-segment match (strongest signal).
 *   - 2 for a word-boundary match in the file stem.
 *   - 1 for a loose prefix/suffix/containment match in the stem.
 *   - 0 for no match.
 *
 * Longer keys win on ties (handled by caller).
 */
function scoreMatch(
  segments: readonly string[],
  fileStem: string,
  key: string,
): number {
  if (key.length === 0) return 0;
  // 3: directory segment
  for (let i = 0; i < segments.length - 1; i++) {
    if (segments[i] === key) return 3 + key.length / 100;
  }
  // 2: word-boundary in stem
  const tokens = splitWordBoundaries(fileStem);
  if (tokens.includes(key)) return 2 + key.length / 100;
  // 1: substring with hyphen/underscore boundary
  const paddedStem = "-" + fileStem + "-";
  const paddedKey = "-" + key + "-";
  if (paddedStem.includes(paddedKey)) return 1 + key.length / 100;
  return 0;
}

function splitWordBoundaries(s: string): string[] {
  return s
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .split(/[-_]/)
    .filter((t) => t.length > 0);
}
