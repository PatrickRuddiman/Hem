/**
 * Destination directory management and structural document generation
 * for hemline.
 *
 * Provides utilities for safely creating and resolving output paths
 * within the destination directory, plus generators for the navigation
 * documents that tie all documentation pages into a coherent hierarchy:
 *   - Table of contents (`index.md`)
 *   - Architecture overview (`architecture.md`) — see T039
 *   - Topic index (`topic-index.md`) — see T040
 *
 * All writes are strictly confined to the destination directory to
 * ensure source files are never modified (US2 safety guarantee).
 *
 * Reference: spec.md US2 & US6, data-model.md, FR-007, FR-010,
 *            contracts/cli-interface.md lines 44-63.
 */

import { resolve, join, normalize, relative, dirname } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { isPathWithin } from "./discovery.js";
import type {
  DocumentationPlan,
  DocumentationPage,
  HierarchyNode,
  PlannedTopic,
} from "./types.js";

// ── Output Subdirectory Constants ────────────────────────────────────────

/**
 * Maps a `PlannedTopic.level` value to its output subdirectory.
 *
 * The three documentation subdirectories are:
 *   - `features/` — feature-slice (vertical) documentation
 *   - `layers/` — architectural-layer (horizontal) documentation
 *   - `tsgs/` — troubleshooting guide documentation
 *
 * Topics with `level: "overview"` or `level: "module"` are routed to
 * either `features/` or `layers/` depending on their group type (which
 * is determined in the planner). TSG topics (`level: "tsg"`) are always
 * routed to `tsgs/`.
 */
const OUTPUT_SUBDIRECTORIES: Record<string, string> = {
  features: "features",
  layers: "layers",
  tsgs: "tsgs",
};

/**
 * Returns the output subdirectory name for a given `PlannedTopic.level`.
 *
 * @param level - The hierarchy level of the topic.
 * @returns The subdirectory name: `"features"`, `"layers"`, or `"tsgs"`.
 *
 * For `"tsg"` level, returns `"tsgs"`.
 * For `"overview"` and `"module"` levels, the subdirectory depends on
 * the group type — this function defaults to `"features"` for non-TSG
 * levels. Callers with access to the group type should use
 * `resolvePageOutputPath()` which handles all cases correctly.
 */
export function getOutputSubdirectory(
  level: PlannedTopic["level"],
  groupType?: "vertical" | "horizontal",
): string {
  if (level === "tsg") {
    return OUTPUT_SUBDIRECTORIES.tsgs;
  }
  if (groupType === "horizontal") {
    return OUTPUT_SUBDIRECTORIES.layers;
  }
  return OUTPUT_SUBDIRECTORIES.features;
}

/**
 * Converts a name to kebab-case for use in file naming.
 *
 * Problem-domain names (e.g., "Database Connectivity") are converted
 * to lowercase kebab-case (e.g., "database-connectivity") per the
 * output-structure contract naming convention.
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
 * Resolves the relative output path for a documentation page based on
 * its hierarchy level and group type.
 *
 * This is the canonical function for determining where a page should be
 * written within the destination directory. It handles all three output
 * subdirectories:
 *   - Feature pages → `features/{kebab-name}.md`
 *   - Layer pages → `layers/{kebab-name}.md`
 *   - TSG pages → `tsgs/{kebab-name}.md`
 *
 * The filename is derived from the provided `name` parameter (converted
 * to kebab-case) unless an explicit `filename` is provided.
 *
 * @param level - The hierarchy level of the topic (`"overview"`,
 *   `"module"`, `"component"`, or `"tsg"`).
 * @param name - The topic/page name (used for filename if no explicit
 *   filename is given).
 * @param groupType - The group type (`"vertical"` or `"horizontal"`).
 *   Required for non-TSG levels to determine `features/` vs `layers/`.
 * @param filename - Optional explicit filename (without directory).
 *   If provided, used as-is (should already include `.md` extension).
 * @returns Relative output path (e.g., `"tsgs/database-connectivity.md"`).
 */
export function resolvePageOutputPath(
  level: PlannedTopic["level"],
  name: string,
  groupType?: "vertical" | "horizontal",
  filename?: string,
): string {
  const subdir = getOutputSubdirectory(level, groupType);
  const file = filename ?? `${toKebabCase(name)}.md`;
  return `${subdir}/${file}`;
}

/**
 * Writes a `DocumentationPage` to the correct location within the
 * destination directory.
 *
 * Ensures the parent directory exists before writing. Uses
 * `resolveOutputPath()` for path-traversal safety.
 *
 * @param destinationPath - Path to the destination directory.
 * @param page - The documentation page to write.
 * @throws {Error} If the page's output path escapes the destination
 *   directory.
 */
export async function writeDocumentationPage(
  destinationPath: string,
  page: DocumentationPage,
): Promise<void> {
  const absolutePath = resolveOutputPath(destinationPath, page.outputPath);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, page.content, "utf-8");
}

/**
 * Ensures the destination directory and its standard subdirectories
 * exist, creating them if necessary.
 *
 * Resolves `destinationPath` to an absolute path, then creates:
 *   - The destination directory itself
 *   - `features/` subdirectory (for feature-slice documentation)
 *   - `layers/` subdirectory (for architectural-layer documentation)
 *   - `tsgs/` subdirectory (for troubleshooting guide documentation)
 *
 * @param destinationPath - Path to the destination directory (absolute
 *   or relative — will be resolved).
 */
export async function ensureDestinationDir(
  destinationPath: string,
): Promise<void> {
  const absoluteDestination = resolve(destinationPath);

  await mkdir(absoluteDestination, { recursive: true });
  await mkdir(join(absoluteDestination, "features"), { recursive: true });
  await mkdir(join(absoluteDestination, "layers"), { recursive: true });
  await mkdir(join(absoluteDestination, "tsgs"), { recursive: true });
}

/**
 * Resolves the full output path for a documentation page within the
 * destination directory.
 *
 * Safety: Rejects any `relativePath` that would escape the destination
 * directory (e.g., paths containing `..` segments that resolve outside
 * the destination). This prevents path traversal attacks.
 *
 * @param destinationPath - Path to the destination directory.
 * @param relativePath - Relative path for the output file within the
 *   destination (e.g., `features/user.md`).
 * @returns The resolved absolute output path.
 * @throws {Error} If the resolved path falls outside the destination
 *   directory.
 */
export function resolveOutputPath(
  destinationPath: string,
  relativePath: string,
): string {
  const absoluteDestination = resolve(destinationPath);
  const resolved = resolve(absoluteDestination, normalize(relativePath));

  // Ensure the resolved path is within the destination directory.
  // Use relative() and check for `..` to handle all edge cases.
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
 * a note that destination files will be excluded from scanning. This
 * is not an error — the discovery module handles the exclusion — but
 * serves as an informational warning.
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

// ── Table of Contents ─────────────────────────────────────────────────

/**
 * Renders a hierarchy node and its children as a nested Markdown list.
 *
 * Each node with an `outputPath` is rendered as a link; nodes without
 * an `outputPath` are rendered as plain text headings. Failed/missing
 * pages are annotated with a "(not generated)" note.
 *
 * @param node - The hierarchy node to render.
 * @param pages - All generated documentation pages (for status lookup).
 * @param indent - Current indentation depth (0 = top level).
 * @returns Lines of Markdown text for this subtree.
 */
function renderHierarchyNode(
  node: HierarchyNode,
  pages: DocumentationPage[],
  indent: number,
): string[] {
  const lines: string[] = [];
  const prefix = "  ".repeat(indent);
  const page = pages.find((p) => p.outputPath === node.outputPath);

  if (node.outputPath) {
    const description = page?.title
      ? ` — ${page.title}`
      : "";
    const failedNote =
      page && page.status === "failed" ? " *(not generated)*" : "";
    const missingNote =
      !page && node.outputPath ? " *(not generated)*" : "";
    lines.push(
      `${prefix}- [${node.label}](./${node.outputPath})${description}${failedNote}${missingNote}`,
    );
  } else {
    // Non-leaf node with no doc page — render as bold text.
    lines.push(`${prefix}- **${node.label}**`);
  }

  for (const child of node.children) {
    lines.push(...renderHierarchyNode(child, pages, indent + 1));
  }

  return lines;
}

/**
 * Generates the Markdown content for the table of contents (`index.md`).
 *
 * Traverses the `HierarchyNode` tree from the `DocumentationPlan` and
 * produces a navigable index with:
 *   - H1 title (`{projectName} Documentation`)
 *   - Brief intro paragraph
 *   - Link to `architecture.md`
 *   - Link to `topic-index.md`
 *   - Nested list structure following the hierarchy tree:
 *     "Features" section with links to each feature page,
 *     "Layers" section with links to each layer page
 *   - Each link includes the page title and a brief one-line description
 *   - Failed/missing pages are marked with a note
 *   - All links use relative paths (e.g., `./features/user.md`)
 *
 * @param plan - The documentation plan containing the hierarchy tree.
 * @param pages - All generated documentation pages.
 * @returns The full Markdown content for `index.md`.
 *
 * Reference: FR-010, contracts/cli-interface.md lines 44-63.
 */
export function generateTableOfContents(
  plan: DocumentationPlan,
  pages: DocumentationPage[],
): string {
  const lines: string[] = [];

  // H1 title
  lines.push(`# ${plan.title} Documentation`);
  lines.push("");

  // Intro paragraph
  const successCount = pages.filter(
    (p) => p.status !== "failed",
  ).length;
  lines.push(
    `This documentation covers ${plan.totalFiles} source files across ${successCount} documentation pages.`,
  );
  lines.push("");

  // Navigation links to companion structural documents
  lines.push("## Quick Navigation");
  lines.push("");
  lines.push(
    "- [Architecture Overview](./architecture.md) — High-level system design and component interactions",
  );
  lines.push(
    "- [Topic Index](./topic-index.md) — Alphabetical index of all concepts and topics",
  );
  lines.push("");

  // Hierarchy tree
  lines.push("## Contents");
  lines.push("");

  // Render the root node's children (the root itself is just a container)
  const root = plan.hierarchy;
  if (root.children.length > 0) {
    for (const child of root.children) {
      lines.push(...renderHierarchyNode(child, pages, 0));
    }
  } else {
    // Flat fallback: if the hierarchy is flat, render topics directly
    for (const topic of plan.groups) {
      const page = pages.find((p) => p.topicId === topic.id);
      const failedNote =
        page && page.status === "failed" ? " *(not generated)*" : "";
      const missingNote = !page ? " *(not generated)*" : "";
      lines.push(
        `- [${topic.title}](./${topic.outputPath})${failedNote}${missingNote}`,
      );
    }
  }

  lines.push("");

  // Troubleshooting Guides section — render TSG topics from the plan
  const tsgTopics = plan.tsgTopics ?? [];
  if (tsgTopics.length > 0) {
    lines.push("## Troubleshooting Guides");
    lines.push("");
    for (const tsg of tsgTopics) {
      const page = pages.find((p) => p.topicId === tsg.id);
      const failedNote =
        page && page.status === "failed" ? " *(not generated)*" : "";
      const missingNote = !page ? " *(not generated)*" : "";
      const description = page?.title
        ? ` — ${page.title}`
        : "";
      lines.push(
        `- [${tsg.title}](./${tsg.outputPath})${description}${failedNote}${missingNote}`,
      );
    }
    lines.push("");
  }

  return lines.join("\n");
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
  await writeFile(outputPath, content, "utf-8");
}

// ── Architecture Overview ─────────────────────────────────────────────
// Prompt building and LLM interaction moved to ArchitectureAgent.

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

// ── Topic Index ───────────────────────────────────────────────────────

/**
 * Generates the Markdown content for the topic index (`topic-index.md`).
 *
 * Collects all concepts from every page's `PageSection.concepts` arrays
 * and `CrossReference` entries, then creates an alphabetically sorted
 * index mapping each concept to the page(s) that discuss it.
 *
 * TSG pages are tagged with a `[TSG]` suffix in the index so they are
 * visually distinguishable from feature/layer documentation pages.
 *
 * The generated Markdown includes:
 *   - H1 title "Topic Index"
 *   - An intro paragraph
 *   - An alphabetical list where each entry shows the concept name
 *     (bold) and links to all pages covering it
 *   - All links use relative paths (e.g., `./features/user.md`)
 *
 * @param pages - All generated documentation pages.
 * @param tsgTopics - Optional list of planned TSG topics (for tagging).
 * @returns The full Markdown content for `topic-index.md`.
 *
 * Reference: FR-010.
 */
export function generateTopicIndex(
  pages: DocumentationPage[],
  tsgTopics?: PlannedTopic[],
): string {
  // Map: concept name (lowercase key) → { displayName, pages set }
  const conceptMap = new Map<
    string,
    { displayName: string; pageEntries: Map<string, { title: string; outputPath: string; isTSG: boolean }> }
  >();

  // Build a set of TSG topic IDs for quick lookup
  const tsgTopicIds = new Set<string>(
    (tsgTopics ?? []).map((t) => t.id),
  );

  /**
   * Registers a concept–page association in the concept map.
   * Uses the first-seen casing as the display name.
   */
  function addConcept(concept: string, page: DocumentationPage): void {
    const trimmed = concept.trim();
    if (trimmed.length === 0) return;

    const key = trimmed.toLowerCase();
    let entry = conceptMap.get(key);
    if (!entry) {
      entry = { displayName: trimmed, pageEntries: new Map() };
      conceptMap.set(key, entry);
    }
    // Use topicId as the dedup key so a page only appears once per concept
    if (!entry.pageEntries.has(page.topicId)) {
      entry.pageEntries.set(page.topicId, {
        title: page.title,
        outputPath: page.outputPath,
        isTSG: tsgTopicIds.has(page.topicId) || page.outputPath.startsWith("tsgs/"),
      });
    }
  }

  // Collect concepts from sections
  for (const page of pages) {
    if (page.status === "failed") continue;

    for (const section of page.sections) {
      for (const concept of section.concepts) {
        addConcept(concept, page);
      }
    }

    // Collect concepts from cross-references (associate with the source page)
    for (const xref of page.crossReferences) {
      addConcept(xref.concept, page);
    }
  }

  // Also associate cross-reference concepts with the *target* page
  // if that page exists in the pages array
  for (const page of pages) {
    if (page.status === "failed") continue;
    for (const xref of page.crossReferences) {
      const targetPage = pages.find(
        (p) => p.topicId === xref.toPageId && p.status !== "failed",
      );
      if (targetPage) {
        addConcept(xref.concept, targetPage);
      }
    }
  }

  // Sort alphabetically by key (case-insensitive)
  const sortedKeys = [...conceptMap.keys()].sort((a, b) => a.localeCompare(b));

  // Build Markdown
  const lines: string[] = [];

  lines.push("# Topic Index");
  lines.push("");
  lines.push(
    "An alphabetical index of all concepts and topics covered in this documentation. " +
      "Each entry links to the documentation pages that discuss it.",
  );
  lines.push("");

  if (sortedKeys.length === 0) {
    lines.push("*No concepts were indexed.*");
    lines.push("");
    return lines.join("\n");
  }

  for (const key of sortedKeys) {
    const entry = conceptMap.get(key)!;
    const pageLinks = [...entry.pageEntries.values()]
      .map((p) => {
        const tag = p.isTSG ? " [TSG]" : "";
        return `[${p.title}](./${p.outputPath})${tag}`;
      })
      .join(", ");
    lines.push(`- **${entry.displayName}** — ${pageLinks}`);
  }

  lines.push("");

  return lines.join("\n");
}

/**
 * Writes the topic index to `{destinationPath}/topic-index.md`.
 *
 * @param destinationPath - Path to the destination directory.
 * @param content - The Markdown content to write.
 */
export async function writeTopicIndex(
  destinationPath: string,
  content: string,
): Promise<void> {
  const absoluteDestination = resolve(destinationPath);
  const outputPath = join(absoluteDestination, "topic-index.md");
  await writeFile(outputPath, content, "utf-8");
}
