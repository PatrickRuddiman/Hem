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

import { dirname } from "node:path";
import type { FileInfo, FileGroup } from "./types.js";
import { toKebabCase } from "./helpers/strings.js";
import { connectedComponents } from "./import-graph.js";
import {
  matchDocFolder,
  type GroupingPriors,
} from "./grouping-priors.js";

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
 * Extracts the file stem (name without the final extension).
 * For multi-part suffixes like `user.controller.ts`, the stem is `user`.
 */
function fileStem(relativePath: string): string {
  const base = relativePath.split("/").pop() ?? "";
  const dotIndex = base.indexOf(".");
  return dotIndex === -1 ? base : base.substring(0, dotIndex);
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

/** Minimum files a top-level src directory needs before it's promoted. */
const TOP_LEVEL_PROMOTION_THRESHOLD = 3;
/** Minimum size of an import-graph connected component to become a group. */
const MIN_COMPONENT_SIZE = 2;
/** Components larger than this split along directory boundaries. */
const MAX_COMPONENT_SIZE = 6;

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

  // ── Pass 2: src top-level promotion (≥3 files) ──
  const topLevelCounts = countTopLevelDirs(textFiles);
  for (const file of textFiles) {
    if (assigned.has(file.path)) continue;
    const top = topLevelDir(file.path);
    if (!top) continue;
    if (LAYER_DIRECTORIES.has(top.toLowerCase())) continue;
    const count = topLevelCounts.get(top) ?? 0;
    if (count < TOP_LEVEL_PROMOTION_THRESHOLD) continue;
    addFeature(top.toLowerCase(), toDisplayLabel(top), file);
  }

  // ── Pass 3: legacy feature extraction (deepest non-layer dir) ──
  for (const file of textFiles) {
    if (assigned.has(file.path)) continue;
    const feature = extractFeatureName(file.path);
    if (!feature) continue;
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

  // ── Build FileGroup objects ──
  const groups: FileGroup[] = [];

  for (const [key, bucket] of featureBuckets) {
    const label = featureLabels.get(key) ?? toDisplayLabel(key);
    groups.push({
      id: toKebabCase(label) + "-feature",
      label,
      type: "vertical",
      files: bucket.sort((a, b) => a.path.localeCompare(b.path)),
      directory: commonDirectory(bucket),
    });
  }

  for (const [label, bucket] of layerBuckets) {
    groups.push({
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
      out.push(componentToGroup(files));
      continue;
    }

    for (const sub of bisectByDirectory(files)) {
      if (sub.length < MIN_COMPONENT_SIZE) continue;
      out.push(componentToGroup(sub));
    }
  }
  return out;
}

function componentToGroup(
  files: FileInfo[],
): { key: string; label: string; files: FileInfo[] } {
  const commonDir = commonDirectory(files);
  const basename = commonDir.split("/").filter((s) => s.length > 0).pop() ?? "cluster";
  const label = toDisplayLabel(basename);
  // Append a stable short hash of paths to avoid collisions with other buckets.
  const key = basename.toLowerCase() + "-cluster";
  return { key, label, files };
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
