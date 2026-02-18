/**
 * LLM-assisted deduplication agent for hemline.
 *
 * Uses an OpenCode session to consolidate duplicate concepts across
 * documentation pages. For each duplicate cluster, the agent rewrites
 * affected pages to replace redundant explanations with cross-reference
 * links to a canonical page.
 *
 * The agent:
 *   1. Selects a canonical page per cluster (longest section content).
 *   2. Builds a consolidation prompt for affected pages.
 *   3. Sends the prompt to an OpenCode session.
 *   4. Parses rewritten pages from the response.
 *   5. Updates pages and writes them back to disk.
 */

import { writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { extractMarkdown, promptAndWait, type SessionClient } from "../session.js";
import { parseSections } from "../dedup.js";
import type {
  DocumentationPage,
  CrossReference,
} from "../types.js";
import type { DuplicateCluster } from "../dedup.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to consolidate duplicate concepts across
 * documentation pages.
 */
export class DeduplicationAgent {
  constructor(private client: SessionClient) {}

  /**
   * Run deduplication across all duplicate clusters.
   *
   * @param pages           - All documentation pages.
   * @param duplicates      - Duplicate clusters from `findDuplicates()`.
   * @param destinationPath - The absolute path to the output directory.
   * @param verbose         - Optional logging callback (writes to stderr).
   * @returns The updated pages array.
   */
  async run(
    pages: DocumentationPage[],
    duplicates: DuplicateCluster[],
    destinationPath: string,
    verbose?: (msg: string) => void,
  ): Promise<DocumentationPage[]> {
    const tag = "dedup-agent";

    // Build a lookup map: topicId → DocumentationPage
    const pageMap = new Map<string, DocumentationPage>();
    for (const page of pages) {
      pageMap.set(page.topicId, page);
    }

    // Track which pages were modified (for writing back to disk)
    const modifiedPageIds = new Set<string>();

    for (const cluster of duplicates) {
      if (verbose) {
        verbose(
          `[${tag}] Processing cluster: "${cluster.concept}" (${cluster.sections.length} sections)`,
        );
      }

      // 1. Select the canonical page: the page with the longest section
      //    content for this concept.
      let canonicalSection:
        | DuplicateCluster["sections"][number]
        | undefined;
      for (const section of cluster.sections) {
        if (
          !canonicalSection ||
          section.content.length > canonicalSection.content.length
        ) {
          canonicalSection = section;
        }
      }

      if (!canonicalSection) continue;

      const canonicalPage = pageMap.get(canonicalSection.pageId);
      if (!canonicalPage) continue;

      // Collect non-canonical pages that need rewriting
      const affectedPages = new Map<
        string,
        { content: string; outputPath: string }
      >();
      for (const section of cluster.sections) {
        if (section.pageId === canonicalSection.pageId) continue;
        const page = pageMap.get(section.pageId);
        if (!page) continue;
        if (!affectedPages.has(section.pageId)) {
          affectedPages.set(section.pageId, {
            content: page.content,
            outputPath: page.outputPath,
          });
        }
      }

      // Skip if no pages need rewriting
      if (affectedPages.size === 0) continue;

      // 2. Create an OpenCode session
      let createResult: Awaited<
        ReturnType<typeof this.client.session.create>
      >;
      try {
        createResult = await this.client.session.create({
          body: { title: `hemline: dedup — ${cluster.concept}` },
        });
      } catch (err: unknown) {
        if (err instanceof AuthExpiredError) throw err;
        if (isAuthExpired(err)) {
          throw new AuthExpiredError("the configured provider", err);
        }
        // Non-fatal — dedup is a best-effort enhancement
        if (verbose) {
          verbose(
            `[${tag}] Session creation failed for "${cluster.concept}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        continue;
      }

      if (createResult.error || !createResult.data) {
        if (isAuthExpired(createResult.error)) {
          throw new AuthExpiredError(
            "the configured provider",
            createResult.error,
          );
        }
        if (verbose) {
          verbose(
            `[${tag}] Session creation failed for "${cluster.concept}": ${String(createResult.error ?? "unknown")}`,
          );
        }
        continue;
      }

      const sessionId = createResult.data.id;
      if (verbose) {
        verbose(`[${tag}] Session created: ${sessionId}`);
      }

      // 3. Build and send the consolidation prompt
      const prompt = DeduplicationAgent.buildPrompt(
        cluster.concept,
        canonicalSection.pageId,
        canonicalPage.outputPath,
        canonicalSection.sectionId,
        affectedPages,
      );

      if (verbose) {
        verbose(
          `[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`,
        );
      }

      let responseParts: Array<{ type: string; text?: string }>;
      try {
        responseParts = await promptAndWait(
          this.client,
          sessionId,
          [{ type: "text" as const, text: prompt }],
          { verbose, agent: "hemline-dedup" },
        );
      } catch (err: unknown) {
        if (err instanceof AuthExpiredError) throw err;
        // Prompt failure is non-fatal
        if (verbose) {
          verbose(
            `[${tag}] Prompt failed for "${cluster.concept}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        continue;
      }

      // 4. Parse the LLM's response
      const responseText = extractMarkdown(responseParts);
      const rewrittenPages = DeduplicationAgent.parseResponse(responseText);

      if (verbose) {
        verbose(
          `[${tag}] Parsed ${rewrittenPages.size} rewritten pages for "${cluster.concept}"`,
        );
      }

      // 5. Update affected pages
      for (const [pageId, newContent] of rewrittenPages) {
        const page = pageMap.get(pageId);
        if (!page) continue;

        // Only update if we got non-empty content
        if (newContent.trim().length === 0) continue;

        page.content = newContent;
        page.status = "deduped";

        // Re-parse sections from the updated content
        page.sections = parseSections(page);

        // Add a CrossReference entry
        const crossRef: CrossReference = {
          fromPageId: pageId,
          toPageId: canonicalSection.pageId,
          concept: cluster.concept,
          anchor: `#${canonicalSection.sectionId}`,
        };

        // Avoid duplicate cross-reference entries
        const alreadyExists = page.crossReferences.some(
          (ref) =>
            ref.fromPageId === crossRef.fromPageId &&
            ref.toPageId === crossRef.toPageId &&
            ref.concept === crossRef.concept,
        );
        if (!alreadyExists) {
          page.crossReferences.push(crossRef);
        }

        modifiedPageIds.add(pageId);
      }
    }

    // 6. Write modified pages back to disk
    for (const pageId of modifiedPageIds) {
      const page = pageMap.get(pageId);
      if (!page) continue;

      const outputFilePath = join(destinationPath, page.outputPath);
      await mkdir(dirname(outputFilePath), { recursive: true });
      await writeFile(outputFilePath, page.content, "utf-8");
    }

    if (verbose) {
      verbose(
        `[${tag}] Done — ${modifiedPageIds.size} pages updated`,
      );
    }

    // 7. Return the updated pages array
    return pages;
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Builds the consolidation prompt for a single duplicate cluster.
   */
  static buildPrompt(
    concept: string,
    canonicalPageId: string,
    canonicalPath: string,
    sectionId: string,
    pagesContent: Map<string, { content: string; outputPath: string }>,
  ): string {
    const parts: string[] = [];

    parts.push("# Cross-Reference Consolidation Task");
    parts.push("");
    parts.push(
      `The concept "${concept}" is explained in detail on the canonical page ` +
        `"${canonicalPageId}" at section "#${sectionId}" (path: \`${canonicalPath}\`).`,
    );
    parts.push("");
    parts.push(
      "For each page below, rewrite it so that any duplicate explanation of this " +
        "concept is replaced with a brief summary (1-2 sentences) followed by a " +
        "cross-reference link. The link format should be:",
    );
    parts.push("");
    parts.push(
      `\`[See: ${concept}](${canonicalPath}#${sectionId})\``,
    );
    parts.push("");
    parts.push(
      "Keep ALL other content in the page unchanged. Only modify the " +
        "sections that duplicate the concept.",
    );
    parts.push("");
    parts.push("## Pages to rewrite");
    parts.push("");

    for (const [pageId, { content, outputPath }] of pagesContent) {
      parts.push(`### Page: ${pageId} (${outputPath})`);
      parts.push("");
      parts.push("```markdown");
      parts.push(content);
      parts.push("```");
      parts.push("");
    }

    parts.push("## Output Format");
    parts.push("");
    parts.push(
      "Respond with each rewritten page separated by a line containing " +
        "only `---PAGE: <pageId>---`. For example:",
    );
    parts.push("");
    parts.push("```");
    parts.push("---PAGE: page-a---");
    parts.push("(full rewritten markdown for page-a)");
    parts.push("---PAGE: page-b---");
    parts.push("(full rewritten markdown for page-b)");
    parts.push("```");
    parts.push("");
    parts.push(
      "Output ONLY the rewritten pages in this format. Do not include explanations.",
    );

    return parts.join("\n");
  }

  /**
   * Parses the LLM's consolidation response into a map of pageId → content.
   *
   * The response is expected to contain rewritten pages separated by
   * `---PAGE: <pageId>---` delimiters.
   */
  static parseResponse(response: string): Map<string, string> {
    const result = new Map<string, string>();
    const pagePattern = /---PAGE:\s*(\S+?)\s*---/g;

    // Find all page delimiter positions
    const delimiters: {
      pageId: string;
      index: number;
      fullMatch: string;
    }[] = [];
    let match: RegExpExecArray | null;
    while ((match = pagePattern.exec(response)) !== null) {
      delimiters.push({
        pageId: match[1]!,
        index: match.index,
        fullMatch: match[0],
      });
    }

    // Extract content between delimiters
    for (let i = 0; i < delimiters.length; i++) {
      const delimiter = delimiters[i]!;
      const contentStart = delimiter.index + delimiter.fullMatch.length;
      const contentEnd =
        i + 1 < delimiters.length
          ? delimiters[i + 1]!.index
          : response.length;

      let content = response.slice(contentStart, contentEnd).trim();

      // Strip wrapping ```markdown ... ``` fences if present
      const fencePattern = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/;
      const fenceMatch = content.match(fencePattern);
      if (fenceMatch) {
        content = fenceMatch[1]!;
      }

      result.set(delimiter.pageId, content);
    }

    return result;
  }
}
