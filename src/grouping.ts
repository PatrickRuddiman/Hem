/**
 * File grouping module for Hem.
 *
 * Analyses discovered source files and groups them in this priority order:
 *
 *   1. Existing docs-folder priors — folders already present in the
 *      destination directory anchor matching files (stable across runs).
 *   2. Src top-level promotion — depth-1 source directories with ≥3 files
 *      become vertical groups, preserving parent-child nesting.
 *   3. Legacy feature extraction — deepest non-layer directory as a label.
 *   4. Architectural layer heuristic — suffix/dir pattern matching.
 *   5. Import-graph connected components — clusters for files the above
 *      passes miss.
 *   6. Catch-all "Other" group.
 *
 * Each file appears in exactly one group.
 */

import { readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { FileInfo, FileGroup } from "./types.js";
import { toKebabCase } from "./helpers/strings.js";
import { connectedComponents } from "./import-graph.js";

// ── Structural priors ───────────────────────────────────────────────────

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
 * The helpers below cover prior #1 (destination scan) and the matching
 * utilities that the grouping pipeline below uses for both priors.
 */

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

// ── Layer detection ─────────────────────────────────────────────────────

/**
 * Maps well-known file name suffixes to their architectural layer label.
 * Order matters: first match wins.
 */
const LAYER_SUFFIXES: readonly { suffix: string; label: string }[] = [
  { suffix: ".controller", label: "Controllers" },
  { suffix: ".controllers", label: "Controllers" },
  { suffix: ".service", label: "Services" },
  { suffix: ".services", label: "Services" },
  { suffix: ".repository", label: "Repositories" },
  { suffix: ".repositories", label: "Repositories" },
  { suffix: ".repo", label: "Repositories" },
  { suffix: ".model", label: "Models" },
  { suffix: ".models", label: "Models" },
  { suffix: ".entity", label: "Models" },
  { suffix: ".middleware", label: "Middleware" },
  { suffix: ".guard", label: "Guards" },
  { suffix: ".pipe", label: "Pipes" },
  { suffix: ".interceptor", label: "Interceptors" },
  { suffix: ".filter", label: "Filters" },
  { suffix: ".decorator", label: "Decorators" },
  { suffix: ".dto", label: "DTOs" },
  { suffix: ".schema", label: "Schemas" },
  { suffix: ".migration", label: "Migrations" },
  { suffix: ".seed", label: "Seeds" },
  { suffix: ".test", label: "Tests" },
  { suffix: ".spec", label: "Tests" },
  { suffix: ".util", label: "Utilities" },
  { suffix: ".utils", label: "Utilities" },
  { suffix: ".helper", label: "Utilities" },
  { suffix: ".helpers", label: "Utilities" },
  { suffix: ".config", label: "Configuration" },
  { suffix: ".route", label: "Routes" },
  { suffix: ".routes", label: "Routes" },
  { suffix: ".router", label: "Routes" },
  { suffix: ".component", label: "Components" },
  { suffix: ".hook", label: "Hooks" },
  { suffix: ".context", label: "Contexts" },
  { suffix: ".provider", label: "Providers" },
  { suffix: ".resolver", label: "Resolvers" },
  { suffix: ".module", label: "Modules" },
];

/**
 * Well-known directory names that indicate an architectural layer.
 */
const LAYER_DIRECTORIES: ReadonlyMap<string, string> = new Map([
  ["controllers", "Controllers"],
  ["controller", "Controllers"],
  ["services", "Services"],
  ["service", "Services"],
  ["repositories", "Repositories"],
  ["repository", "Repositories"],
  ["repos", "Repositories"],
  ["models", "Models"],
  ["model", "Models"],
  ["entities", "Models"],
  ["entity", "Models"],
  ["middleware", "Middleware"],
  ["middlewares", "Middleware"],
  ["guards", "Guards"],
  ["pipes", "Pipes"],
  ["interceptors", "Interceptors"],
  ["filters", "Filters"],
  ["decorators", "Decorators"],
  ["dtos", "DTOs"],
  ["dto", "DTOs"],
  ["schemas", "Schemas"],
  ["migrations", "Migrations"],
  ["seeds", "Seeds"],
  ["tests", "Tests"],
  ["test", "Tests"],
  ["__tests__", "Tests"],
  ["spec", "Tests"],
  ["utils", "Utilities"],
  ["util", "Utilities"],
  ["helpers", "Utilities"],
  ["lib", "Utilities"],
  ["config", "Configuration"],
  ["configs", "Configuration"],
  ["routes", "Routes"],
  ["router", "Routes"],
  ["routers", "Routes"],
  ["components", "Components"],
  ["hooks", "Hooks"],
  ["contexts", "Contexts"],
  ["providers", "Providers"],
  ["resolvers", "Resolvers"],
  ["modules", "Modules"],
]);

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Finds the common parent directory for a set of file paths.
 *
 * @param files - Array of FileInfo objects.
 * @returns The common parent directory (relative path), or `"."` for root.
 */
export function commonDirectory(files: FileInfo[]): string {
  if (files.length === 0) return ".";
  const first = files[0];
  if (files.length === 1) return dirname(first!.path);

  const dirs = files.map((f) => dirname(f.path).split("/"));
  const minLen = Math.min(...dirs.map((d) => d.length));
  const common: string[] = [];
  const head = dirs[0]!;

  for (let i = 0; i < minLen; i++) {
    const segment = head[i]!;
    if (dirs.every((d) => d[i] === segment)) {
      common.push(segment);
    } else {
      break;
    }
  }

  return common.length === 0 ? "." : common.join("/");
}

/**
 * Returns the "name" portion of the file without known layer suffixes
 * and without the actual file extension.
 * E.g. `user.controller.ts` → the layer suffix is `.controller` → stem `user`.
 * `helpers.ts` → no layer suffix → stem `helpers`.
 */
function fileNameWithoutExtension(relativePath: string): string {
  const base = relativePath.split("/").pop() ?? "";
  // Remove the last extension (.ts, .js, etc.)
  const lastDot = base.lastIndexOf(".");
  return lastDot === -1 ? base : base.substring(0, lastDot);
}

/**
 * Detects the architectural layer for a file by checking its name
 * against known suffixes.
 *
 * @returns The layer label (e.g., "Controllers") or `undefined`.
 */
function detectLayer(relativePath: string): string | undefined {
  const nameNoExt = fileNameWithoutExtension(relativePath).toLowerCase();

  for (const { suffix, label } of LAYER_SUFFIXES) {
    if (nameNoExt.endsWith(suffix)) {
      return label;
    }
  }

  return undefined;
}

/**
 * Detects the architectural layer for a file by checking its containing
 * directory name against known layer directories.
 *
 * @returns The layer label or `undefined`.
 */
function detectLayerByDirectory(relativePath: string): string | undefined {
  const segments = dirname(relativePath).split("/");
  // Check from innermost to outermost directory
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i];
    if (!segment) continue;
    const label = LAYER_DIRECTORIES.get(segment.toLowerCase());
    if (label) return label;
  }
  return undefined;
}

/**
 * Extracts a feature name from a file's path by looking at directory
 * segments. Returns the most specific (deepest) non-layer directory
 * segment, or `undefined` if the file is at root level or only in
 * layer directories.
 */
function extractFeatureName(relativePath: string): string | undefined {
  const dir = dirname(relativePath);
  if (dir === ".") return undefined;

  const segments = dir.split("/");

  // Walk from deepest to shallowest, find first segment that is NOT
  // a known layer directory
  for (let i = segments.length - 1; i >= 0; i--) {
    const original = segments[i];
    if (!original) continue;
    if (!LAYER_DIRECTORIES.has(original.toLowerCase())) {
      return original; // preserve original casing
    }
  }

  return undefined;
}

/**
 * Capitalises the first letter and replaces hyphens/underscores with
 * spaces for display labels. E.g., `user-auth` → `User Auth`.
 */
function toDisplayLabel(name: string): string {
  return name
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

// ── Main ────────────────────────────────────────────────────────────────

/**
 * Minimum files a top-level src directory needs before it's promoted.
 *
 * Raised from 3 to 6 after a real-world run produced 71 groups on a
 * Next.js monorepo — every tiny infrastructure directory (heartbeat/,
 * ngrok/, caddy/) was auto-promoted. A higher bar keeps those files
 * flowing through to layer/component passes or "Other".
 */
const TOP_LEVEL_PROMOTION_THRESHOLD = 6;
/** Minimum size of an import-graph connected component to become a group. */
const MIN_COMPONENT_SIZE = 2;
/** Components larger than this split along directory boundaries. */
const MAX_COMPONENT_SIZE = 6;
/**
 * Maximum number of vertical groups before consolidation kicks in. When
 * exceeded, the smallest non-pinned groups are merged into "Other" until
 * the count drops back under this cap.
 */
const MAX_VERTICAL_GROUPS = 20;

/** Optional inputs that steer deterministic grouping. */
export interface GroupingOptions {
  /** Priors derived from the destination directory (if it exists). */
  priors?: GroupingPriors;
  /**
   * Local-import adjacency map produced by `buildImportGraph`. When
   * provided, files left unassigned after heuristic passes are clustered
   * by connected components.
   */
  localEdges?: Map<string, string[]>;
}

/**
 * Groups discovered files. See module docstring for the priority order.
 *
 * @param files   - Discovered files (may include binary files).
 * @param options - Optional priors and precomputed import graph.
 */
export function groupFiles(
  files: FileInfo[],
  options: GroupingOptions = {},
): FileGroup[] {
  const textFiles = files.filter((f) => !f.isBinary);
  if (textFiles.length === 0) return [];

  const priors = options.priors?.docFolders ?? [];
  const localEdges = options.localEdges;

  /** Key → display label for vertical groups. */
  const featureLabels = new Map<string, string>();
  /** Key → bucket of FileInfo for vertical groups. */
  const featureBuckets = new Map<string, FileInfo[]>();
  /** Keys that came from priors and should not be demoted. */
  const pinnedKeys = new Set<string>();
  /** Layer buckets, keyed by display label. */
  const layerBuckets = new Map<string, FileInfo[]>();
  /** Paths that already belong to a bucket. */
  const assigned = new Set<string>();

  const addFeature = (key: string, label: string, file: FileInfo): void => {
    if (!featureBuckets.has(key)) {
      featureBuckets.set(key, []);
      featureLabels.set(key, label);
    }
    featureBuckets.get(key)!.push(file);
    assigned.add(file.path);
  };

  // ── Pass 1: existing docs-folder priors ──
  for (const file of textFiles) {
    const match = matchDocFolder(file.path, priors);
    if (!match) continue;
    addFeature(match.key, toDisplayLabel(match.name), file);
    pinnedKeys.add(match.key);
  }

  // ── Pass 2: src top-level promotion (≥TOP_LEVEL_PROMOTION_THRESHOLD files) ──
  const topLevelCounts = countTopLevelDirs(textFiles);
  for (const file of textFiles) {
    if (assigned.has(file.path)) continue;
    const top = topLevelDir(file.path);
    if (!top) continue;
    if (LAYER_DIRECTORIES.has(top.toLowerCase())) continue;
    if (!isValidLabelCandidate(top)) continue;
    const count = topLevelCounts.get(top) ?? 0;
    if (count < TOP_LEVEL_PROMOTION_THRESHOLD) continue;
    addFeature(top.toLowerCase(), toDisplayLabel(top), file);
  }

  // ── Pass 3: legacy feature extraction (deepest non-layer dir) ──
  for (const file of textFiles) {
    if (assigned.has(file.path)) continue;
    const feature = extractFeatureName(file.path);
    if (!feature) continue;
    if (!isValidLabelCandidate(feature)) continue;
    addFeature(feature.toLowerCase(), toDisplayLabel(feature), file);
  }

  // Demote single-file feature buckets (unless pinned by a prior).
  for (const [key, bucket] of featureBuckets) {
    if (pinnedKeys.has(key)) continue;
    if (bucket.length < 2) {
      for (const file of bucket) assigned.delete(file.path);
      featureBuckets.delete(key);
      featureLabels.delete(key);
    }
  }

  // ── Pass 4: architectural layers ──
  for (const file of textFiles) {
    if (assigned.has(file.path)) continue;
    const layer = detectLayer(file.path) ?? detectLayerByDirectory(file.path);
    if (!layer) continue;
    if (!layerBuckets.has(layer)) layerBuckets.set(layer, []);
    layerBuckets.get(layer)!.push(file);
    assigned.add(file.path);
  }

  // Demote single-file layer buckets.
  for (const [key, bucket] of layerBuckets) {
    if (bucket.length < 2) {
      for (const file of bucket) assigned.delete(file.path);
      layerBuckets.delete(key);
    }
  }

  // ── Pass 5: import-graph connected components ──
  if (localEdges) {
    const remaining = textFiles.filter((f) => !assigned.has(f.path));
    const remainingPaths = remaining.map((f) => f.path);
    const byPath = new Map(remaining.map((f) => [f.path, f]));
    const components = connectedComponents(remainingPaths, localEdges);
    const componentGroups = buildComponentGroups(components, byPath);
    for (const cg of componentGroups) {
      const key = cg.key;
      if (!featureBuckets.has(key)) {
        featureBuckets.set(key, []);
        featureLabels.set(key, cg.label);
      }
      for (const file of cg.files) {
        featureBuckets.get(key)!.push(file);
        assigned.add(file.path);
      }
    }
  }

  // ── Pass 6: catch-all "Other" ──
  const ungrouped = textFiles.filter((f) => !assigned.has(f.path));

  // ── Pass 7: consolidate if too many vertical groups ──
  // Monorepos with many top-level feature dirs produce too many verticals
  // to be useful. Fold the smallest non-pinned ones into "Other" until
  // we're back under the cap. Priors stay pinned regardless.
  // If consolidation runs, "Other" will exist afterward, so we target
  // one fewer bucket to keep the total (buckets + Other) at the cap.
  if (featureBuckets.size > MAX_VERTICAL_GROUPS - 1) {
    const candidates = [...featureBuckets.entries()]
      .filter(([key]) => !pinnedKeys.has(key))
      .sort(([, a], [, b]) => a.length - b.length);
    let excess = featureBuckets.size - (MAX_VERTICAL_GROUPS - 1);
    for (const [key, bucket] of candidates) {
      if (excess <= 0) break;
      ungrouped.push(...bucket);
      featureBuckets.delete(key);
      featureLabels.delete(key);
      excess--;
    }
  }

  // ── Build FileGroup objects ──
  const groups: FileGroup[] = [];

  for (const [key, bucket] of featureBuckets) {
    const label = featureLabels.get(key) ?? toDisplayLabel(key);
    groups.push({
      id: toKebabCase(label),
      label,
      type: "vertical",
      files: bucket.sort((a, b) => a.path.localeCompare(b.path)),
      directory: commonDirectory(bucket),
    });
  }

  for (const [label, bucket] of layerBuckets) {
    groups.push({
      // Layer groups keep the `-layer` suffix because they're a different
      // architectural concept than feature verticals, and without it an
      // "Auth" feature + "Controllers" layer + "Controllers" feature prior
      // could collide on ID.
      id: toKebabCase(label) + "-layer",
      label,
      type: "horizontal",
      files: bucket.sort((a, b) => a.path.localeCompare(b.path)),
      directory: commonDirectory(bucket),
    });
  }

  if (ungrouped.length > 0) {
    groups.push({
      id: "other",
      label: "Other",
      type: "vertical",
      files: ungrouped.sort((a, b) => a.path.localeCompare(b.path)),
      directory: commonDirectory(ungrouped),
    });
  }

  groups.sort((a, b) => {
    if (a.type !== b.type) return a.type === "vertical" ? -1 : 1;
    if (a.id === "other") return 1;
    if (b.id === "other") return -1;
    return a.label.localeCompare(b.label);
  });

  return groups;
}

// ── Internal pass helpers ───────────────────────────────────────────────

/**
 * Returns the first path segment of a file's directory, or `null` when the
 * file sits at the source root.
 */
function topLevelDir(relativePath: string): string | null {
  const dir = dirname(relativePath);
  if (dir === "." || dir === "") return null;
  const [head] = dir.split("/");
  return head && head.length > 0 ? head : null;
}

function countTopLevelDirs(files: readonly FileInfo[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of files) {
    const top = topLevelDir(file.path);
    if (!top) continue;
    counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  return counts;
}

/**
 * Turn connected components into groups suitable for the vertical buckets.
 * Small components (2-6) stay intact; larger components bisect by
 * directory prefix.
 */
function buildComponentGroups(
  components: readonly string[][],
  byPath: ReadonlyMap<string, FileInfo>,
): Array<{ key: string; label: string; files: FileInfo[] }> {
  const out: Array<{ key: string; label: string; files: FileInfo[] }> = [];
  for (const component of components) {
    if (component.length < MIN_COMPONENT_SIZE) continue;
    const files = component
      .map((p) => byPath.get(p))
      .filter((f): f is FileInfo => Boolean(f));
    if (files.length < MIN_COMPONENT_SIZE) continue;

    if (files.length <= MAX_COMPONENT_SIZE) {
      const group = componentToGroup(files);
      if (group) out.push(group);
      continue;
    }

    for (const sub of bisectByDirectory(files)) {
      if (sub.length < MIN_COMPONENT_SIZE) continue;
      const group = componentToGroup(sub);
      if (group) out.push(group);
    }
  }
  return out;
}

/**
 * Build a vertical group from an import-graph component.
 *
 * Returns `null` when the component has no meaningful shared directory
 * (root-level files) or when the derived basename would produce a
 * degenerate label (leading dot, hash-only, empty). Rejected components
 * fall through to the "Other" bucket rather than inventing a group name
 * from a filename.
 */
function componentToGroup(
  files: FileInfo[],
): { key: string; label: string; files: FileInfo[] } | null {
  const commonDir = commonDirectory(files);
  if (commonDir === "." || commonDir === "") return null;

  const basename = commonDir.split("/").filter((s) => s.length > 0).pop() ?? "";
  if (!isValidLabelCandidate(basename)) return null;

  const label = toDisplayLabel(basename);
  const key = basename.toLowerCase() + "-cluster";
  return { key, label, files };
}

/**
 * Reject directory/label candidates that would produce junk group IDs:
 *   - leading dot (`.next`, `.turbo`, `.vite`) — build-output leaks.
 *   - empty string.
 *   - hash-like strings (≥12 consecutive lowercase-alnum chars with no
 *     vowels or separators) — Next.js dev-cache hash dirs.
 */
function isValidLabelCandidate(name: string): boolean {
  if (!name) return false;
  if (name.startsWith(".")) return false;
  const lower = name.toLowerCase();
  if (/^[a-z0-9]{12,}$/.test(lower) && !/[aeiou]/.test(lower)) return false;
  return true;
}

/**
 * Split a large component into sub-groups by directory prefix. Files are
 * bucketed by their first directory segment; singletons collapse back into
 * a "mixed" bucket to avoid proliferation.
 */
function bisectByDirectory(files: FileInfo[]): FileInfo[][] {
  const byTop = new Map<string, FileInfo[]>();
  for (const file of files) {
    const dir = dirname(file.path);
    const top = dir === "." ? "" : dir.split("/")[0] ?? "";
    if (!byTop.has(top)) byTop.set(top, []);
    byTop.get(top)!.push(file);
  }
  const buckets: FileInfo[][] = [];
  const mixed: FileInfo[] = [];
  for (const bucket of byTop.values()) {
    if (bucket.length >= MIN_COMPONENT_SIZE) buckets.push(bucket);
    else mixed.push(...bucket);
  }
  if (mixed.length >= MIN_COMPONENT_SIZE) buckets.push(mixed);
  return buckets;
}
