/**
 * LLM-assisted architecture overview generation agent for hemline.
 *
 * Uses an OpenCode session to generate the top-level `architecture.md`
 * document from the documentation plan, file groups, and page summaries.
 *
 * The agent:
 *   1. Builds a prompt from the plan hierarchy and page summaries.
 *   2. Sends the prompt to an OpenCode session.
 *   3. Extracts and returns the generated Markdown.
 */

import { promptAndWait, type SessionClient } from "../session.js";
import type {
  DocumentationPlan,
  DocumentationPage,
  HierarchyNode,
} from "../types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to generate the architecture overview
 * document for a project's documentation.
 */
export class ArchitectureAgent {
  constructor(private client: SessionClient) {}

  /**
   * Run the architecture overview generation pipeline.
   *
   * @param plan    - The documentation plan containing hierarchy and groups.
   * @param pages   - All generated documentation pages.
   * @param verbose - Optional logging callback (writes to stderr).
   * @returns The generated Markdown content for `architecture.md`.
   * @throws If session creation, prompting, or response extraction fails.
   */
  async run(
    plan: DocumentationPlan,
    pages: DocumentationPage[],
    verbose?: (msg: string) => void,
  ): Promise<string> {
    const tag = "arch-agent";

    // 1. Build prompt
    const prompt = ArchitectureAgent.buildPrompt(plan, pages);
    if (verbose) {
      verbose(`[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`);
    }

    // 2. Create a new session
    let createResult: Awaited<
      ReturnType<typeof this.client.session.create>
    >;
    try {
      createResult = await this.client.session.create({
        body: { title: `hemline: architecture overview` },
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
        `Failed to create session for architecture overview: ${String(createResult.error ?? "unknown error")}`,
      );
    }

    const sessionId = createResult.data.id;
    if (verbose) {
      verbose(`[${tag}] Session created: ${sessionId}`);
    }

    // 3. Send prompt and wait for response
    const responseParts = await promptAndWait(
      this.client,
      sessionId,
      [{ type: "text" as const, text: prompt }],
      { verbose },
    );

    // 4. Extract Markdown from response
    const content = ArchitectureAgent.extractMarkdown(responseParts);

    if (verbose) {
      verbose(
        `[${tag}] Response: ${content.length.toLocaleString()} chars`,
      );
      verbose(`[${tag}] --- LLM output ---`);
      verbose(content);
      verbose(`[${tag}] --- end ---`);
    }

    if (content.length === 0) {
      throw new Error(
        `Empty response received for architecture overview. The model did not generate any content.`,
      );
    }

    return content;
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Builds the architecture overview prompt from the plan and pages.
   */
  static buildPrompt(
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
      parts.push(
        `- **${group.title}** (${group.group.type}): ${filePaths}`,
      );
    }
    parts.push("");

    // 3. Documentation plan hierarchy
    parts.push("## Documentation Hierarchy", "");
    parts.push(ArchitectureAgent.renderHierarchy(plan.hierarchy, 0));
    parts.push("");

    // 4. Page summaries (first 200 chars of content)
    const successfulPages = pages.filter(
      (p) => p.status !== "failed" && p.content.length > 0,
    );
    if (successfulPages.length > 0) {
      parts.push("## Generated Page Summaries", "");
      for (const page of successfulPages) {
        const summary = page.content.slice(0, 200).replace(/\n/g, " ");
        parts.push(
          `- **${page.title}** (\`${page.outputPath}\`): ${summary}...`,
        );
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
      '4. **Links to Detailed Documentation** — Include relative Markdown links to the generated documentation pages (use `./` prefix for relative paths).',
      "",
      "Keep the document concise but comprehensive. Use Markdown headings (H1 for title, H2 for sections, H3 for subsections).",
      `The title should be: "# ${plan.title} — Architecture Overview"`,
    );

    return parts.join("\n");
  }

  /**
   * Extracts Markdown content from an OpenCode session response.
   *
   * Concatenates all text parts, stripping any wrapping code fences if
   * the LLM returned the content inside a fenced block.
   */
  static extractMarkdown(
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
   * Renders a hierarchy tree as a plain-text representation for the
   * LLM prompt.
   */
  static renderHierarchy(
    node: HierarchyNode,
    indent: number,
  ): string {
    const lines: string[] = [];
    const prefix = "  ".repeat(indent);

    if (node.outputPath) {
      lines.push(`${prefix}- ${node.label} → \`${node.outputPath}\``);
    } else {
      lines.push(`${prefix}- ${node.label}`);
    }

    for (const child of node.children) {
      lines.push(ArchitectureAgent.renderHierarchy(child, indent + 1));
    }

    return lines.join("\n");
  }
}
