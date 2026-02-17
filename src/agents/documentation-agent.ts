/**
 * LLM-assisted documentation generation agent for hemline.
 *
 * Uses an OpenCode session to generate a documentation page for a
 * single file group. Falls back with an error throw so the caller
 * can mark the page as failed.
 *
 * The agent:
 *   1. Reads file contents for the topic's group.
 *   2. Builds a structured prompt with template, files, and cross-refs.
 *   3. Sends the prompt to an OpenCode session.
 *   4. Extracts Markdown and parses metadata.
 *   5. Returns a `DocumentationPage` with status "generated".
 */

import { readFile } from "node:fs/promises";
import {
  promptAndWait,
  extractMarkdown,
  parseSections,
  parseCrossReferences,
  parseRelatedFiles,
  type SessionClient,
} from "../session.js";
import type {
  PlannedTopic,
  GenerationContext,
  DocumentationPage,
} from "../types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to generate documentation for a single
 * file group (planned topic).
 */
export class DocumentationAgent {
  constructor(private client: SessionClient) {}

  /**
   * Run the full documentation pipeline: read → prompt → send → parse.
   *
   * @param topic   - The planned topic to document.
   * @param context - Shared generation context.
   * @param verbose - Optional logging callback (writes to stderr).
   * @returns A `DocumentationPage` with the generated content.
   * @throws If session creation, prompting, or response extraction fails.
   */
  async run(
    topic: PlannedTopic,
    context: GenerationContext,
    verbose?: (msg: string) => void,
  ): Promise<DocumentationPage> {
    const tag = `doc-agent:${topic.outputPath}`;

    // 1. Read file contents
    const fileContents = await DocumentationAgent.readGroupFiles(topic);
    if (verbose) {
      const totalBytes = fileContents.reduce(
        (sum, f) => sum + f.content.length,
        0,
      );
      verbose(
        `[${tag}] Read ${fileContents.length} files (${totalBytes.toLocaleString()} bytes) for "${topic.title}"`,
      );
    }

    // 2. Build prompt
    const prompt = DocumentationAgent.buildPrompt(topic, context, fileContents);
    if (verbose) {
      verbose(`[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`);
    }

    // 3. Create a new session
    let createResult: Awaited<
      ReturnType<typeof this.client.session.create>
    >;
    try {
      createResult = await this.client.session.create({
        body: { title: `hemline: doc — ${topic.title}` },
      });
    } catch (err: unknown) {
      if (isAuthExpired(err)) {
        throw new AuthExpiredError("the configured provider", err);
      }
      throw err;
    }

    if (createResult.error || !createResult.data) {
      if (isAuthExpired(createResult.error)) {
        throw new AuthExpiredError(
          "the configured provider",
          createResult.error,
        );
      }
      throw new Error(
        `Failed to create session for topic "${topic.id}": ${String(createResult.error ?? "unknown error")}`,
      );
    }

    const sessionId = createResult.data.id;
    if (verbose) {
      verbose(`[${tag}] Session created: ${sessionId}`);
    }

    // 4. Send prompt and wait for response
    const responseParts = await promptAndWait(
      this.client,
      sessionId,
      [{ type: "text" as const, text: prompt }],
      { verbose },
    );

    // 5. Extract Markdown from response
    const content = extractMarkdown(responseParts);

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

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Read file contents for all files in a topic's group.
   * Files that fail to read get an error placeholder.
   */
  static async readGroupFiles(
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
   * Contains the template, file contents, cross-reference context,
   * already-completed pages, and generation instructions.
   */
  static buildPrompt(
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
      parts.push(
        "## Other Documentation Groups (for cross-references)",
        "",
      );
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
}
