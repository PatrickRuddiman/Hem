/**
 * Destination directory management and structural document generation
 * for docgen-ai.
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

import { resolve, join, normalize, relative } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { isPathWithin } from "./discovery.js";
import type { SessionClient } from "./session.js";
import type {
  DocumentationPlan,
  DocumentationPage,
  HierarchyNode,
  PlannedTopic,
} from "./types.js";

/**
 * Ensures the destination directory and its standard subdirectories
 * exist, creating them if necessary.
 *
 * Resolves `destinationPath` to an absolute path, then creates:
 *   - The destination directory itself
 *   - `features/` subdirectory (for feature-slice documentation)
 *   - `layers/` subdirectory (for architectural-layer documentation)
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

/**
 * Builds the prompt sent to the LLM for generating the architecture overview.
 *
 * The prompt includes:
 *   - List of all file groups with their labels and file paths
 *   - The documentation plan hierarchy
 *   - Summaries of generated pages (first 200 chars of each page's content)
 *   - Instructions for producing a coherent `architecture.md`
 *
 * Extracted as a pure function for testability.
 *
 * @param plan  - The documentation plan containing hierarchy and groups.
 * @param pages - All generated documentation pages.
 * @returns The prompt string to send to the LLM.
 */
export function buildArchitecturePrompt(
  plan: DocumentationPlan,
  pages: DocumentationPage[],
): string {
  const parts: string[] = [];

  // 1. System-level instructions
  parts.push(
    `You are a technical documentation writer.`,
    `Generate an architecture overview document in Markdown for the "${plan.title}" project.`,
    `Output ONLY the Markdown content — no preamble, no explanation, no code fences around the entire document.`,
    "",
  );

  // 2. File groups with labels and file paths
  parts.push("## File Groups", "");
  for (const group of plan.groups) {
    const filePaths = group.group.files.map((f) => f.path).join(", ");
    parts.push(`- **${group.title}** (${group.group.type}): ${filePaths}`);
  }
  parts.push("");

  // 3. Documentation plan hierarchy
  parts.push("## Documentation Hierarchy", "");
  parts.push(renderHierarchyForPrompt(plan.hierarchy, 0));
  parts.push("");

  // 4. Page summaries (first 200 chars of content)
  const successfulPages = pages.filter((p) => p.status !== "failed" && p.content.length > 0);
  if (successfulPages.length > 0) {
    parts.push("## Generated Page Summaries", "");
    for (const page of successfulPages) {
      const summary = page.content.slice(0, 200).replace(/\n/g, " ");
      parts.push(`- **${page.title}** (\`${page.outputPath}\`): ${summary}...`);
    }
    parts.push("");
  }

  // 5. Final instructions
  parts.push("## Instructions", "");
  parts.push(
    `Generate an \`architecture.md\` document that serves as the top-level entry point for this project's documentation.`,
    "",
    "The document MUST include:",
    "1. **System Overview** — A high-level description of what the project does and its purpose.",
    "2. **Key Components/Modules** — Describe each major component or module, what it does, and its responsibilities.",
    "3. **Component Interactions** — Explain how the components interact with each other (data flow, dependencies, communication patterns).",
    "4. **Links to Detailed Documentation** — Include relative Markdown links to the generated documentation pages (use `./` prefix for relative paths).",
    "",
    "Keep the document concise but comprehensive. Use Markdown headings (H1 for title, H2 for sections, H3 for subsections).",
    `The title should be: "# ${plan.title} — Architecture Overview"`,
  );

  return parts.join("\n");
}

/**
 * Renders a hierarchy tree as a plain-text representation for the LLM prompt.
 *
 * @param node   - The hierarchy node to render.
 * @param indent - Current indentation depth.
 * @returns A string representation of the hierarchy subtree.
 */
function renderHierarchyForPrompt(node: HierarchyNode, indent: number): string {
  const lines: string[] = [];
  const prefix = "  ".repeat(indent);

  if (node.outputPath) {
    lines.push(`${prefix}- ${node.label} → \`${node.outputPath}\``);
  } else {
    lines.push(`${prefix}- ${node.label}`);
  }

  for (const child of node.children) {
    lines.push(renderHierarchyForPrompt(child, indent + 1));
  }

  return lines.join("\n");
}

/**
 * Extracts Markdown content from an OpenCode session response.
 *
 * Concatenates all text parts, stripping any wrapping code fences if
 * the LLM returned the content inside a fenced block.
 *
 * @param parts - The response parts from `client.session.prompt()`.
 * @returns The extracted Markdown string.
 */
function extractArchitectureMarkdown(
  parts: Array<{ type: string; text?: string }>,
): string {
  const textParts = parts.filter(
    (p): p is { type: "text"; text: string } =>
      p.type === "text" && typeof p.text === "string",
  );

  let content = textParts.map((p) => p.text).join("\n");

  // Strip wrapping ```markdown ... ``` fences if present
  const fencePattern = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/;
  const match = content.match(fencePattern);
  if (match) {
    content = match[1]!;
  }

  return content.trim();
}

/**
 * Generates an architecture overview document via an OpenCode LLM session.
 *
 * Creates a session, sends a prompt containing the documentation plan,
 * file groups, hierarchy, and page summaries, then extracts the LLM's
 * generated Markdown response.
 *
 * @param client - The OpenCode SDK client (or compatible mock implementing `SessionClient`).
 * @param plan   - The documentation plan containing hierarchy and groups.
 * @param pages  - All generated documentation pages.
 * @returns The generated Markdown content for `architecture.md`.
 * @throws If session creation, prompting, or response extraction fails.
 *
 * Reference: FR-017, contracts/cli-interface.md lines 44-63.
 */
export async function generateArchitectureOverview(
  client: SessionClient,
  plan: DocumentationPlan,
  pages: DocumentationPage[],
): Promise<string> {
  // Build the prompt
  const prompt = buildArchitecturePrompt(plan, pages);

  // Create a new session
  const createResult = await client.session.create({
    body: { title: `docgen: Architecture Overview` },
  });

  if (createResult.error || !createResult.data) {
    throw new Error(
      `Failed to create session for architecture overview: ${String(createResult.error ?? "unknown error")}`,
    );
  }

  const sessionId = createResult.data.id;

  // Send prompt
  const promptResult = await client.session.prompt({
    path: { id: sessionId },
    body: {
      parts: [{ type: "text" as const, text: prompt }],
    },
  });

  if (promptResult.error || !promptResult.data) {
    throw new Error(
      `Failed to generate architecture overview: ${String(promptResult.error ?? "unknown error")}`,
    );
  }

  // Extract Markdown from response
  const content = extractArchitectureMarkdown(promptResult.data.parts);

  if (content.length === 0) {
    throw new Error(
      `Empty response received for architecture overview. The model did not generate any content.`,
    );
  }

  return content;
}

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
 * The generated Markdown includes:
 *   - H1 title "Topic Index"
 *   - An intro paragraph
 *   - An alphabetical list where each entry shows the concept name
 *     (bold) and links to all pages covering it
 *   - All links use relative paths (e.g., `./features/user.md`)
 *
 * @param pages - All generated documentation pages.
 * @returns The full Markdown content for `topic-index.md`.
 *
 * Reference: FR-010.
 */
export function generateTopicIndex(pages: DocumentationPage[]): string {
  // Map: concept name (lowercase key) → { displayName, pages set }
  const conceptMap = new Map<
    string,
    { displayName: string; pageEntries: Map<string, { title: string; outputPath: string }> }
  >();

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
      .map((p) => `[${p.title}](./${p.outputPath})`)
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
