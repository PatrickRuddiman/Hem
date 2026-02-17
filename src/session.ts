/**
 * Session prompt construction module for hemline.
 *
 * Builds and sends prompts to an OpenCode session, then extracts the
 * generated Markdown documentation from the response.
 *
 * Each call to `generateDocForGroup()`:
 *   1. Reads file contents for every file in the topic's group.
 *   2. Constructs a structured prompt containing the template, file
 *      contents, cross-reference context, and generation instructions.
 *   3. Creates a new OpenCode session.
 *   4. Sends the prompt via `client.session.prompt()`.
 *   5. Extracts Markdown from the response text parts.
 *   6. Returns a `DocumentationPage` with parsed metadata.
 *
 * Reference: FR-008, plan.md lines 299-308.
 */

import { readFile } from "node:fs/promises";
import type {
  PlannedTopic,
  GenerationContext,
  DocumentationPage,
  PageSection,
  CrossReference,
} from "./types.js";
import { isAuthExpired, AuthExpiredError } from "./auth.js";

// ── Types ───────────────────────────────────────────────────────────────

/**
 * Minimal client interface required by `generateDocForGroup`.
 *
 * Mirrors the subset of `OpencodeClient` used for session creation and
 * prompting, making it easy to mock in tests without importing the SDK.
 */
export interface SessionClient {
  session: {
    create(options?: {
      body?: { title?: string };
    }): Promise<{ data?: { id: string }; error?: unknown }>;
    prompt(options: {
      path: { id: string };
      body: {
        parts: Array<{ type: "text"; text: string }>;
        model?: { providerID: string; modelID: string };
      };
    }): Promise<{
      data?: {
        parts: Array<{ type: string; text?: string }>;
      };
      error?: unknown;
    }>;
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Reads the contents of all files in a planned topic's group.
 *
 * Files that cannot be read (e.g., permission errors, missing files) are
 * included with an error placeholder so the LLM is still aware of them.
 *
 * @param topic - The planned topic whose files to read.
 * @returns An array of `{ path, content }` for each file.
 */
export async function readGroupFiles(
  topic: PlannedTopic,
): Promise<Array<{ path: string; content: string }>> {
  const results: Array<{ path: string; content: string }> = [];

  for (const file of topic.group.files) {
    try {
      const content = await readFile(file.absolutePath, "utf-8");
      results.push({ path: file.path, content });
    } catch {
      results.push({
        path: file.path,
        content: `[Error: unable to read file]`,
      });
    }
  }

  return results;
}

/**
 * Builds the documentation generation prompt.
 *
 * The prompt contains:
 *   - The documentation template to follow
 *   - All file contents with their paths
 *   - A list of other groups being documented (cross-reference context)
 *   - Already-completed pages for context
 *   - Clear instructions to generate structured Markdown
 *
 * @param topic   - The planned topic to document.
 * @param context - Shared generation context.
 * @param fileContents - Pre-read file contents.
 * @returns The complete prompt string.
 */
export function buildPrompt(
  topic: PlannedTopic,
  context: GenerationContext,
  fileContents: Array<{ path: string; content: string }>,
): string {
  const parts: string[] = [];

  // 1. System-level instructions
  parts.push(
    `You are a technical documentation writer for the "${context.projectName}" project.`,
    `Generate documentation for the "${topic.title}" topic following the template below EXACTLY.`,
    `Output ONLY the Markdown content — no preamble, no explanation, no code fences around the entire document.`,
    "",
  );

  // 2. Template
  parts.push("## Documentation Template", "");
  parts.push("Follow this structure exactly:", "");
  parts.push("```", context.template, "```", "");

  // 3. File contents
  parts.push("## Source Files", "");
  for (const file of fileContents) {
    parts.push(`### File: \`${file.path}\``, "");
    parts.push("```", file.content, "```", "");
  }

  // 4. Cross-reference context: other groups being documented
  if (context.allGroups.length > 1) {
    parts.push("## Other Documentation Groups (for cross-references)", "");
    for (const group of context.allGroups) {
      if (group.id !== topic.id) {
        parts.push(
          `- **${group.label}**: ${group.files.join(", ")}`,
        );
      }
    }
    parts.push("");
  }

  // 5. Already-completed pages
  if (context.completedPages.length > 0) {
    parts.push("## Already Completed Pages (for context)", "");
    for (const page of context.completedPages) {
      parts.push(`- **${page.title}** → \`${page.path}\``);
    }
    parts.push("");
  }

  // 6. Final instructions
  parts.push("## Instructions", "");
  parts.push(
    `- Replace all placeholders in the template with actual content based on the source files above.`,
    `- The title should be "${topic.title}".`,
    `- In "Related Files", list each source file with a brief description of its purpose.`,
    `- In "Detailed Explanation", provide an in-depth explanation of the code, design patterns, and key behaviors.`,
    `- In "Usage Examples", provide practical TypeScript code examples showing how these modules are used.`,
    `- In "Cross-References", link to related documentation pages from the other groups listed above.`,
    `- Output path for this page: \`${topic.outputPath}\``,
  );

  return parts.join("\n");
}

/**
 * Extracts the Markdown content from the OpenCode prompt response.
 *
 * Concatenates all text parts from the response, stripping any wrapping
 * code fences if the LLM returned the content inside a fenced block.
 *
 * @param parts - The response parts from `client.session.prompt()`.
 * @returns The extracted Markdown string.
 */
export function extractMarkdown(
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
 * Parses `relatedFiles` from generated Markdown content.
 *
 * Looks for the "Related Files" section and extracts file paths from
 * backtick-quoted entries (e.g., `` `src/user/controller.ts` ``).
 *
 * @param content - The generated Markdown content.
 * @returns Array of relative file paths found in the Related Files section.
 */
export function parseRelatedFiles(content: string): string[] {
  const files: string[] = [];
  const lines = content.split("\n");
  let inSection = false;

  for (const line of lines) {
    // Detect start of Related Files section
    if (/^##\s+Related Files/i.test(line)) {
      inSection = true;
      continue;
    }
    // End section at next heading
    if (inSection && /^##\s+/.test(line)) {
      break;
    }
    // Extract file paths from backtick-quoted list items
    if (inSection) {
      const match = line.match(/`([^`]+)`/);
      if (match) {
        files.push(match[1]!);
      }
    }
  }

  return files;
}

// ── Main ────────────────────────────────────────────────────────────────

/**
 * Generates documentation for a single file group via an OpenCode session.
 *
 * Steps:
 *   1. Read all file contents for the topic's files.
 *   2. Build a prompt with template, files, and cross-reference context.
 *   3. Create a new OpenCode session.
 *   4. Send the prompt and wait for the response.
 *   5. Extract the Markdown content and parse metadata.
 *   6. Return a `DocumentationPage` with status "generated".
 *
 * @param client  - The OpenCode SDK client (or compatible mock).
 * @param topic   - The planned documentation topic.
 * @param context - Shared generation context.
 * @returns A `DocumentationPage` with the generated content.
 * @throws If session creation or prompting fails.
 */
export async function generateDocForGroup(
  client: SessionClient,
  topic: PlannedTopic,
  context: GenerationContext,
  verbose?: (msg: string) => void,
): Promise<DocumentationPage> {
  const tag = `session:${topic.outputPath}`;

  // 1. Read file contents
  const fileContents = await readGroupFiles(topic);
  if (verbose) {
    const totalBytes = fileContents.reduce((sum, f) => sum + f.content.length, 0);
    verbose(`[${tag}] Read ${fileContents.length} files (${totalBytes.toLocaleString()} bytes) for "${topic.title}"`);
  }

  // 2. Build prompt
  const prompt = buildPrompt(topic, context, fileContents);
  if (verbose) {
    verbose(`[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`);
  }

  // 3. Create a new session
  let createResult: Awaited<ReturnType<typeof client.session.create>>;
  try {
    createResult = await client.session.create({
      body: { title: `docgen: ${topic.title}` },
    });
  } catch (err: unknown) {
    // T046: Detect auth expiry during session creation.
    if (isAuthExpired(err)) {
      throw new AuthExpiredError("the configured provider", err);
    }
    throw err;
  }

  if (createResult.error || !createResult.data) {
    // T046: Also check auth expiry in the error response object.
    if (isAuthExpired(createResult.error)) {
      throw new AuthExpiredError("the configured provider", createResult.error);
    }
    throw new Error(
      `Failed to create session for topic "${topic.id}": ${String(createResult.error ?? "unknown error")}`,
    );
  }

  const sessionId = createResult.data.id;
  if (verbose) {
    verbose(`[${tag}] Session created: ${sessionId}`);
  }

  // 4. Send prompt
  let promptResult: Awaited<ReturnType<typeof client.session.prompt>>;
  try {
    promptResult = await client.session.prompt({
      path: { id: sessionId },
      body: {
        parts: [{ type: "text" as const, text: prompt }],
      },
    });
  } catch (err: unknown) {
    // T046: Detect auth expiry during prompt sending.
    if (isAuthExpired(err)) {
      throw new AuthExpiredError("the configured provider", err);
    }
    throw err;
  }

  if (promptResult.error || !promptResult.data) {
    // T046: Also check auth expiry in the prompt error response.
    if (isAuthExpired(promptResult.error)) {
      throw new AuthExpiredError("the configured provider", promptResult.error);
    }
    throw new Error(
      `Failed to generate documentation for topic "${topic.id}": ${String(promptResult.error ?? "unknown error")}`,
    );
  }

  // 5. Extract Markdown from response
  const content = extractMarkdown(promptResult.data.parts);

  if (verbose) {
    verbose(`[${tag}] Response: ${content.length.toLocaleString()} chars`);
    verbose(`[${tag}] --- LLM output ---`);
    verbose(content);
    verbose(`[${tag}] --- end ---`);
  }

  if (content.length === 0) {
    throw new Error(
      `Empty response received for topic "${topic.id}". The model did not generate any content.`,
    );
  }

  // 6. Parse related files from the generated content
  const relatedFiles = parseRelatedFiles(content);

  // Build the DocumentationPage
  const page: DocumentationPage = {
    topicId: topic.id,
    title: topic.title,
    content,
    outputPath: topic.outputPath,
    sections: parseSections(content),
    relatedFiles,
    crossReferences: parseCrossReferences(content, topic.id),
    status: "generated",
    error: undefined,
  };

  return page;
}

/**
 * Parses sections from generated Markdown for dedup analysis.
 *
 * Identifies H2 headings and captures the content between them.
 *
 * @param content - The full Markdown content.
 * @returns An array of `PageSection` objects.
 */
export function parseSections(content: string): PageSection[] {
  const sections: PageSection[] = [];
  const lines = content.split("\n");
  let currentHeading = "";
  let currentId = "";
  let currentLines: string[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^##\s+(.+)$/);
    if (headingMatch) {
      // Save the previous section (if any)
      if (currentHeading) {
        sections.push({
          id: currentId,
          heading: currentHeading,
          content: currentLines.join("\n").trim(),
          concepts: extractConcepts(currentLines.join("\n")),
          vectorId: undefined,
        });
      }
      currentHeading = headingMatch[1]!;
      currentId = toSlug(currentHeading);
      currentLines = [];
    } else if (currentHeading) {
      currentLines.push(line);
    }
  }

  // Flush the last section
  if (currentHeading) {
    sections.push({
      id: currentId,
      heading: currentHeading,
      content: currentLines.join("\n").trim(),
      concepts: extractConcepts(currentLines.join("\n")),
      vectorId: undefined,
    });
  }

  return sections;
}

/**
 * Converts a heading string to a URL-friendly slug.
 *
 * @param heading - The heading text.
 * @returns A kebab-case slug (e.g., "Related Files" → "related-files").
 */
export function toSlug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Extracts key concept names from section content.
 *
 * Looks for backtick-quoted identifiers as a heuristic for concepts.
 *
 * @param content - The section body text.
 * @returns Array of unique concept strings.
 */
export function extractConcepts(content: string): string[] {
  const matches = content.match(/`([^`]+)`/g);
  if (!matches) return [];

  const unique = new Set(
    matches
      .map((m) => m.slice(1, -1))
      .filter((c) => c.length > 0 && !/^\s|\s$/.test(c) && !c.includes("  ")),
  );
  return Array.from(unique);
}

/**
 * Parses cross-references from the generated Markdown.
 *
 * Looks for links in the "Cross-References" section and creates
 * `CrossReference` objects from them.
 *
 * @param content - The full Markdown content.
 * @param fromPageId - The topic ID of the current page.
 * @returns Array of parsed cross-references.
 */
export function parseCrossReferences(
  content: string,
  fromPageId: string,
): CrossReference[] {
  const refs: CrossReference[] = [];
  const lines = content.split("\n");
  let inSection = false;

  for (const line of lines) {
    if (/^##\s+Cross-References/i.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && /^##\s+/.test(line)) {
      break;
    }
    if (inSection) {
      // Match markdown links: [Title](path) — description
      const match = line.match(
        /\[([^\]]+)\]\(([^)]+)\)\s*(?:—|-)\s*(.*)/,
      );
      if (match) {
        const title = match[1]!;
        const path = match[2]!;
        const concept = match[3]!.trim() || title;

        // Extract anchor if present
        const anchorMatch = path.match(/#(.+)$/);
        const anchor = anchorMatch ? `#${anchorMatch[1]}` : "";

        // Derive target page ID from path (e.g., features/user.md → user)
        // Strip anchor and .md extension first
        const cleanPath = path.replace(/#.+$/, "").replace(/\.md$/, "");
        const pathParts = cleanPath.split("/");
        const toPageId = pathParts[pathParts.length - 1] ?? path;

        refs.push({
          fromPageId,
          toPageId,
          concept,
          anchor,
        });
      }
    }
  }

  return refs;
}
