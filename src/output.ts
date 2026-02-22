/**
 * Destination directory management and structural document generation
 * for Hem.
 *
 * Provides utilities for:
 *   - Creating and resolving output paths within the destination directory
 *   - Scanning actual files on disk for TOC generation (no LLM)
 *   - Writing the table of contents (`index.md`)
 *   - Writing the architecture overview (`architecture.md`)
 *
 * Architecture (v2):
 *   - TOC is generated programmatically by scanning files on disk.
 *   - No more `DocumentationPlan`, `HierarchyNode`, or `PlannedTopic`.
 *   - Agents write files directly; this module only handles structural
 *     navigation documents and path utilities.
 *
 * All writes are strictly confined to the destination directory to
 * ensure source files are never modified (US2 safety guarantee).
 *
 * Reference: spec.md US2 & US6, FR-007, FR-010.
 */

import { resolve, join, normalize, relative, dirname } from "node:path";
import { mkdir, writeFile, readdir, rmdir } from "node:fs/promises";
import fg from "fast-glob";
import { isPathWithin } from "./discovery.js";

// ── Path Utilities ──────────────────────────────────────────────────────

/**
 * Converts a name to kebab-case for use in file naming.
 *
 * @param name - The name to convert.
 * @returns Kebab-cased string suitable for use as a filename stem.
 */
export function toKebabCase(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Ensures the destination directory and the `tsgs/` subdirectory exist,
 * creating them if necessary. All other subdirectories are created
 * dynamically by the doc agents — only `tsgs/` is prescribed.
 *
 * @param destinationPath - Path to the destination directory.
 */
export async function ensureDestinationDir(
  destinationPath: string,
): Promise<void> {
  const absoluteDestination = resolve(destinationPath);

  await mkdir(absoluteDestination, { recursive: true });
  await mkdir(join(absoluteDestination, "tsgs"), { recursive: true });
}

/**
 * Resolves the full output path for a file within the destination directory.
 *
 * Safety: Rejects any `relativePath` that would escape the destination
 * directory (e.g., paths containing `..` segments that resolve outside).
 *
 * @param destinationPath - Path to the destination directory.
 * @param relativePath    - Relative path for the output file.
 * @returns The resolved absolute output path.
 * @throws If the resolved path falls outside the destination directory.
 */
export function resolveOutputPath(
  destinationPath: string,
  relativePath: string,
): string {
  const absoluteDestination = resolve(destinationPath);
  const resolved = resolve(absoluteDestination, normalize(relativePath));

  const rel = relative(absoluteDestination, resolved);
  if (rel.startsWith("..") || resolve(absoluteDestination, rel) !== resolved) {
    throw new Error(
      `Output path "${relativePath}" escapes the destination directory "${absoluteDestination}".`,
    );
  }

  return resolved;
}

/**
 * Validates the relationship between destination and source paths.
 *
 * When the destination directory is inside the source directory, logs
 * a note that destination files will be excluded from scanning.
 *
 * @param destinationPath - Path to the destination directory.
 * @param sourcePath - Path to the source directory.
 */
export function validateDestinationPath(
  destinationPath: string,
  sourcePath: string,
): void {
  const absoluteDestination = resolve(destinationPath);
  const absoluteSource = resolve(sourcePath);

  if (isPathWithin(absoluteDestination, absoluteSource)) {
    console.log(
      `Note: Destination "${absoluteDestination}" is inside source "${absoluteSource}". ` +
        `Destination files will be excluded from scanning.`,
    );
  }
}

// ── Disk Scanning ──────────────────────────────────────────────────────

/**
 * Scans the destination directory for all `.md` files.
 *
 * Used by the TOC generator and post-processing agents to discover
 * what documentation files actually exist on disk.
 *
 * @param destinationPath - Absolute path to the destination directory.
 * @returns Array of relative paths (e.g., `["features/auth.md", "layers/services.md"]`).
 */
export async function scanDocFiles(
  destinationPath: string,
): Promise<string[]> {
  const absoluteDestination = resolve(destinationPath);

  try {
    const files = await fg("**/*.md", {
      cwd: absoluteDestination,
      absolute: false,
      onlyFiles: true,
      dot: false,
    });

    // Sort for deterministic output
    return files.sort();
  } catch {
    return [];
  }
}

// ── Table of Contents ─────────────────────────────────────────────────

/**
 * Generates the Markdown content for the table of contents (`index.md`).
 *
 * Scans the provided file list and produces a navigable index grouped by
 * subdirectory. Directory names are auto-converted to section headers
 * (e.g., `auth/` → "## Auth"). The `tsgs/` directory always renders as
 * "## Troubleshooting Guides". Top-level files (excluding `index.md` and
 * `architecture.md`) are listed under "## Overview" if present.
 *
 * @param projectName     - The project name for the title.
 * @param docFiles        - Relative paths of all documentation files.
 * @returns The full Markdown content for `index.md`.
 */
export function generateTableOfContents(
  projectName: string,
  docFiles: string[],
): string {
  const lines: string[] = [];

  // H1 title
  lines.push(`# ${projectName} Documentation`);
  lines.push("");

  // Intro paragraph
  const pageCount = docFiles.filter(
    (f) => f !== "index.md",
  ).length;
  lines.push(
    `This documentation covers ${pageCount} pages.`,
  );
  lines.push("");

  // Append the navigable link list
  lines.push(generateTocLinkList(projectName, docFiles));

  return lines.join("\n");
}

/**
 * Generates only the navigable link-list portion of the table of contents.
 *
 * This is the body that gets inserted into an AI-generated index.md via
 * the `<!-- TOC -->` placeholder, or appended to the procedural fallback
 * header by `generateTableOfContents()`.
 *
 * Produces:
 *   - Quick Navigation (link to architecture.md, if present)
 *   - Subdirectory sections (alphabetical)
 *   - Troubleshooting Guides section
 *   - Overview section (top-level non-special files)
 *
 * @param projectName - The project name (unused currently, reserved for future heading customization).
 * @param docFiles    - Relative paths of all documentation files.
 * @returns Markdown string containing only the sectioned link list.
 */
export function generateTocLinkList(
  _projectName: string,
  docFiles: string[],
): string {
  const lines: string[] = [];

  // Navigation links
  const hasArch = docFiles.includes("architecture.md");
  if (hasArch) {
    lines.push("## Quick navigation");
    lines.push("");
    lines.push(
      "- [Architecture Overview](./architecture.md) — High-level system design and component interactions",
    );
    lines.push("");
  }

  // Bucket files by top-level directory (or "" for root-level files)
  const buckets = new Map<string, string[]>();
  const reserved = new Set(["index.md", "architecture.md"]);

  for (const file of docFiles) {
    if (reserved.has(file)) continue;

    const slashIdx = file.indexOf("/");
    const bucket = slashIdx === -1 ? "" : file.slice(0, slashIdx);

    if (!buckets.has(bucket)) {
      buckets.set(bucket, []);
    }
    buckets.get(bucket)!.push(file);
  }

  // Sort each bucket's files
  for (const files of buckets.values()) {
    files.sort();
  }

  // Render TSGs first (dedicated section name), then other subdirectories
  // alphabetically, then top-level files last.
  const tsgFiles = buckets.get("tsgs") ?? [];
  const topLevel = buckets.get("") ?? [];
  const otherDirs = [...buckets.keys()]
    .filter((k) => k !== "tsgs" && k !== "")
    .sort();

  // Subdirectory sections (alphabetical)
  for (const dir of otherDirs) {
    const files = buckets.get(dir)!;
    lines.push(`## ${dirToHeading(dir)}`);
    lines.push("");
    for (const file of files) {
      const name = fileToTitle(file);
      lines.push(`- [${name}](./${file})`);
    }
    lines.push("");
  }

  // TSG section (always "Troubleshooting Guides")
  if (tsgFiles.length > 0) {
    lines.push("## Troubleshooting Guides");
    lines.push("");
    for (const file of tsgFiles) {
      const name = fileToTitle(file);
      lines.push(`- [${name}](./${file})`);
    }
    lines.push("");
  }

  // Top-level files
  if (topLevel.length > 0) {
    lines.push("## Overview");
    lines.push("");
    for (const file of topLevel) {
      const name = fileToTitle(file);
      lines.push(`- [${name}](./${file})`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Replaces the `<!-- TOC -->` placeholder in AI-generated index content
 * with the procedurally generated table of contents link list.
 *
 * If the placeholder is not found, the link list is appended at the end
 * as a safety fallback.
 *
 * @param agentContent - The AI-generated index.md content containing `<!-- TOC -->`.
 * @param tocLinkList  - The procedural link list from `generateTocLinkList()`.
 * @returns The final index.md content with the placeholder replaced.
 */
export function replaceTocPlaceholder(
  agentContent: string,
  tocLinkList: string,
): string {
  const placeholder = "<!-- TOC -->";
  if (agentContent.includes(placeholder)) {
    return agentContent.replace(placeholder, tocLinkList);
  }
  // Fallback: append TOC at the end
  return agentContent.trimEnd() + "\n\n" + tocLinkList;
}

/**
 * Converts a directory name to a section heading.
 *
 * Converts kebab-case directory names to Title Case:
 *   `user-auth` → `User Auth`
 *   `api` → `Api`
 *
 * @param dir - The directory name (without trailing slash).
 * @returns A human-readable heading string.
 */
export function dirToHeading(dir: string): string {
  return dir
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Known acronyms and special-cased words for title generation.
 *
 * When converting kebab-case filenames to Title Case, these words are
 * replaced with their canonical casing rather than naive first-letter
 * capitalization (e.g., `llm` → `LLM`, not `Llm`).
 */
const ACRONYM_MAP: Record<string, string> = {
  llm: "LLM",
  cli: "CLI",
  sdk: "SDK",
  sse: "SSE",
  mcp: "MCP",
  tsg: "TSG",
  tsgs: "TSGs",
  api: "API",
  ui: "UI",
  opencode: "OpenCode",
};

/**
 * Derives a display title from a file path.
 *
 * Converts kebab-case filenames to Title Case with acronym awareness:
 *   `features/user-authentication.md` → `User Authentication`
 *   `llm-grouping-agent.md`          → `LLM Grouping Agent`
 *   `sse-relay-lifecycle.md`          → `SSE Relay Lifecycle`
 *
 * @param filePath - Relative file path.
 * @returns A human-readable title.
 */
export function fileToTitle(filePath: string): string {
  // Extract filename without extension and directory
  const parts = filePath.split("/");
  const filename = parts[parts.length - 1] ?? filePath;
  const stem = filename.replace(/\.md$/, "");

  // Convert kebab-case to Title Case with acronym awareness
  return stem
    .split("-")
    .map((word) => {
      const lower = word.toLowerCase();
      if (ACRONYM_MAP[lower]) return ACRONYM_MAP[lower];
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

/**
 * Writes the table of contents to `{destinationPath}/index.md`.
 *
 * @param destinationPath - Path to the destination directory.
 * @param content - The Markdown content to write.
 */
export async function writeTableOfContents(
  destinationPath: string,
  content: string,
): Promise<void> {
  const absoluteDestination = resolve(destinationPath);
  const outputPath = join(absoluteDestination, "index.md");
  await mkdir(absoluteDestination, { recursive: true });
  await writeFile(outputPath, content, "utf-8");
}

// ── Architecture Overview ─────────────────────────────────────────────

/**
 * Writes the architecture overview to `{destinationPath}/architecture.md`.
 *
 * @param destinationPath - Path to the destination directory.
 * @param content - The Markdown content to write.
 */
export async function writeArchitectureOverview(
  destinationPath: string,
  content: string,
): Promise<void> {
  const absoluteDestination = resolve(destinationPath);
  const outputPath = join(absoluteDestination, "architecture.md");
  await writeFile(outputPath, content, "utf-8");
}

// ── Cleanup ───────────────────────────────────────────────────────────

/**
 * Recursively removes empty subdirectories within `destinationPath`.
 *
 * Walks bottom-up so that nested empty directories are pruned first,
 * allowing their parent to become empty and be pruned in turn.
 * The root `destinationPath` itself is never removed.
 *
 * Silently ignores errors (permission issues, race conditions, etc.).
 *
 * @param destinationPath - Absolute path to the destination directory.
 */
export async function removeEmptyDirs(
  destinationPath: string,
): Promise<void> {
  const root = resolve(destinationPath);

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    // Recurse into subdirectories first (bottom-up)
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await walk(join(dir, entry.name));
      }
    }

    // After recursing, try to remove this dir if it's now empty
    // (but never the root destination itself)
    if (dir !== root) {
      try {
        await rmdir(dir); // throws ENOTEMPTY if not empty
      } catch {
        // Not empty or other error — ignore
      }
    }
  }

  await walk(root);
}
