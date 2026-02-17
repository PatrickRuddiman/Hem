/**
 * File grouping module for hemline.
 *
 * Analyses discovered source files and groups them by feature vertical
 * (e.g., "user", "order") or architectural layer (e.g., controllers,
 * services). Each file appears in at most one group; feature grouping
 * takes priority over layer grouping.
 *
 * Reference: FR-003, data-model.md lines 93-108.
 */

import { dirname } from "node:path";
import type { FileInfo, FileGroup } from "./types.js";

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
 * Converts a string to kebab-case.
 *
 * @param input - The string to convert.
 * @returns kebab-cased string.
 */
export function toKebabCase(input: string): string {
  return input
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-zA-Z0-9-]/g, "")
    .toLowerCase()
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Finds the common parent directory for a set of file paths.
 *
 * @param files - Array of FileInfo objects.
 * @returns The common parent directory (relative path), or `"."` for root.
 */
export function commonDirectory(files: FileInfo[]): string {
  if (files.length === 0) return ".";
  if (files.length === 1) return dirname(files[0].path);

  const dirs = files.map((f) => dirname(f.path).split("/"));
  const minLen = Math.min(...dirs.map((d) => d.length));
  const common: string[] = [];

  for (let i = 0; i < minLen; i++) {
    const segment = dirs[0][i];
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
    const label = LAYER_DIRECTORIES.get(segments[i].toLowerCase());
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
    const seg = segments[i].toLowerCase();
    if (!LAYER_DIRECTORIES.has(seg)) {
      return segments[i]; // preserve original casing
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
 * Groups discovered files by feature vertical or architectural layer.
 *
 * Grouping strategy:
 *   1. Filter out binary files.
 *   2. Attempt to assign each file to a **feature vertical** group
 *      based on its directory structure (e.g., files under `user/` →
 *      "User" feature group).
 *   3. Files not assigned to a feature group are checked for
 *      **architectural layer** membership based on file name suffixes
 *      (e.g., `.controller.ts` → "Controllers" layer) or containing
 *      directory (e.g., `services/` → "Services").
 *   4. Remaining files go into a catch-all "Other" group.
 *   5. Each file appears in at most one group.
 *
 * @param files - Discovered files (may include binary files).
 * @returns Array of `FileGroup` objects.
 */
export function groupFiles(files: FileInfo[]): FileGroup[] {
  // Step 1: filter to non-binary files only
  const textFiles = files.filter((f) => !f.isBinary);

  if (textFiles.length === 0) return [];

  // Step 2: Build feature and layer buckets
  const featureBuckets = new Map<string, FileInfo[]>();
  const layerBuckets = new Map<string, FileInfo[]>();
  const ungrouped: FileInfo[] = [];
  const assigned = new Set<string>(); // track by relative path

  // First pass: try to assign every file to a feature vertical
  for (const file of textFiles) {
    const feature = extractFeatureName(file.path);
    if (feature) {
      const key = feature.toLowerCase();
      if (!featureBuckets.has(key)) {
        featureBuckets.set(key, []);
      }
      featureBuckets.get(key)!.push(file);
      assigned.add(file.path);
    }
  }

  // Promote single-file features back to unassigned — features with
  // only one file aren't meaningful groups by themselves. They'll get
  // a chance to be grouped by layer instead.
  for (const [key, bucket] of featureBuckets) {
    if (bucket.length < 2) {
      for (const file of bucket) {
        assigned.delete(file.path);
      }
      featureBuckets.delete(key);
    }
  }

  // Second pass: unassigned files → try layer grouping
  for (const file of textFiles) {
    if (assigned.has(file.path)) continue;

    const layer = detectLayer(file.path) ?? detectLayerByDirectory(file.path);
    if (layer) {
      if (!layerBuckets.has(layer)) {
        layerBuckets.set(layer, []);
      }
      layerBuckets.get(layer)!.push(file);
      assigned.add(file.path);
    }
  }

  // Promote single-file layers back to ungrouped
  for (const [key, bucket] of layerBuckets) {
    if (bucket.length < 2) {
      for (const file of bucket) {
        assigned.delete(file.path);
      }
      layerBuckets.delete(key);
    }
  }

  // Third pass: remaining → "Other"
  for (const file of textFiles) {
    if (!assigned.has(file.path)) {
      ungrouped.push(file);
    }
  }

  // Step 3: Convert buckets to FileGroup objects
  const groups: FileGroup[] = [];

  // Feature (vertical) groups
  for (const [key, bucket] of featureBuckets) {
    const displayLabel = toDisplayLabel(key);
    groups.push({
      id: toKebabCase(displayLabel) + "-feature",
      label: displayLabel,
      type: "vertical",
      files: bucket.sort((a, b) => a.path.localeCompare(b.path)),
      directory: commonDirectory(bucket),
    });
  }

  // Layer (horizontal) groups
  for (const [label, bucket] of layerBuckets) {
    groups.push({
      id: toKebabCase(label) + "-layer",
      label,
      type: "horizontal",
      files: bucket.sort((a, b) => a.path.localeCompare(b.path)),
      directory: commonDirectory(bucket),
    });
  }

  // Catch-all "Other" group
  if (ungrouped.length > 0) {
    groups.push({
      id: "other",
      label: "Other",
      type: "vertical",
      files: ungrouped.sort((a, b) => a.path.localeCompare(b.path)),
      directory: commonDirectory(ungrouped),
    });
  }

  // Sort groups: verticals first, then horizontals, alphabetically within
  groups.sort((a, b) => {
    if (a.type !== b.type) return a.type === "vertical" ? -1 : 1;
    // "Other" always last within its type
    if (a.id === "other") return 1;
    if (b.id === "other") return -1;
    return a.label.localeCompare(b.label);
  });

  return groups;
}
