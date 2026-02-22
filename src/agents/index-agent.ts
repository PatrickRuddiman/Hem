/**
 * LLM-assisted index page generation agent for Hem.
 *
 * Post-processing agent that runs AFTER the architecture agent.
 * Uses an OpenCode session to generate a rich `index.md` with a
 * narrative introduction, project overview, and reading guide.
 *
 * The agent writes `index.md` with a `<!-- TOC -->` placeholder
 * that the pipeline replaces with the procedurally generated
 * table of contents link list.
 *
 * Architecture:
 *   - Reuses the `hem-arch` agent permissions (no new agent entry).
 *   - The pipeline reads back `index.md`, replaces the placeholder,
 *     then writes the final version.
 *   - Falls back to procedural TOC if the agent fails.
 */

import {
  promptAndWait,
  type SessionClient,
  type SessionTracker,
} from "../session.js";
import type { ExplorationFindings } from "../types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";
import type { ArchGroupSummary } from "./architecture-agent.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Parameters for the index overview prompt. */
export interface IndexPromptParams {
  projectName: string;
  destinationPath: string;
  allDocFiles: string[];
  allFindings: ExplorationFindings[];
  allGroupSummaries: ArchGroupSummary[];
}

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to generate a rich index page (`index.md`)
 * for a project's documentation.
 *
 * Writes `index.md` with a `<!-- TOC -->` placeholder that the pipeline
 * replaces with the procedural table of contents link list.
 */
export class IndexAgent {
  constructor(
    private client: SessionClient,
    private tracker: SessionTracker,
  ) {}

  /**
   * Run the index page generation pipeline.
   *
   * @param params  - All inputs needed for the index prompt.
   * @param verbose - Optional logging callback (writes to stderr).
   * @throws If session creation or prompting fails.
   */
  async run(
    params: IndexPromptParams,
    verbose?: (msg: string) => void,
  ): Promise<void> {
    const tag = "index-agent";

    // 1. Build prompt
    const prompt = IndexAgent.buildPrompt(params);
    if (verbose) {
      verbose(`[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`);
    }

    // 2. Create a new session
    let createResult: Awaited<
      ReturnType<typeof this.client.session.create>
    >;
    try {
      createResult = await this.client.session.create({
        body: { title: `Hem: index overview` },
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
        `Failed to create session for index overview: ${String(createResult.error ?? "unknown error")}`,
      );
    }

    const sessionId = createResult.data.id;
    if (verbose) {
      verbose(`[${tag}] Session created: ${sessionId}`);
    }

    // 3. Send prompt and wait for response — reuse hem-arch agent
    await promptAndWait(
      this.client,
      sessionId,
      [{ type: "text" as const, text: prompt }],
      { verbose, agent: "hem-arch", tracker: this.tracker, label: "index-overview" },
    );

    if (verbose) {
      verbose(`[${tag}] Agent completed`);
    }
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Builds the index page prompt from exploration findings, group
   * summaries, and the list of generated documentation files.
   */
  static buildPrompt(params: IndexPromptParams): string {
    const {
      projectName,
      destinationPath,
      allFindings,
      allGroupSummaries,
      allDocFiles,
    } = params;

    const parts: string[] = [];

    // 1. System-level instructions
    parts.push(
      `You are a documentation index page agent. Your job is to generate a rich,`,
      `narrative \`index.md\` that serves as the landing page for the project's`,
      `documentation. It should orient readers with a project description, explain`,
      `what the documentation covers, and provide a reading guide.`,
      "",
      `**You write files directly using the edit tool.** Do NOT return Markdown content`,
      `in your response text. Instead, use the edit tool to create \`index.md\``,
      `in the destination directory. When you are done, stop.`,
      "",
    );

    // 2. Where to write
    parts.push(
      "## Destination",
      "",
      `Write the index page to: \`${destinationPath}/index.md\``,
      "",
    );

    // 3. TOC placeholder instruction
    parts.push(
      "## Table of contents placeholder",
      "",
      `Your \`index.md\` MUST include the exact placeholder \`<!-- TOC -->\` on its`,
      `own line. The pipeline will replace this placeholder with an auto-generated,`,
      `navigable table of contents linking to every documentation page. Do NOT`,
      `generate your own links to individual doc pages — the placeholder handles that.`,
      "",
      "Example:",
      "",
      "```markdown",
      `# ${projectName} Documentation`,
      "",
      "Brief project description...",
      "",
      "## Reading guide",
      "",
      "How to navigate this documentation...",
      "",
      "<!-- TOC -->",
      "```",
      "",
    );

    // 4. Content guidelines
    parts.push(
      "## What to include",
      "",
      `1. **Project title as H1**: \`# ${projectName} Documentation\``,
      "",
      `2. **Project description**: 1-3 paragraphs explaining what ${projectName} is,`,
      `   what problem it solves, and who its audience is. Derive this from the`,
      `   exploration findings and generated documentation.`,
      "",
      `3. **Key concepts / terminology**: If the project uses domain-specific terms,`,
      `   briefly define the most important ones.`,
      "",
      `4. **Reading guide**: Help readers navigate the documentation. For example:`,
      `   - "New to the project? Start with [Architecture Overview](./architecture.md)."`,
      `   - "Looking for troubleshooting? See the Troubleshooting Guides section below."`,
      `   - Group documentation into logical themes and explain what each covers.`,
      "",
      `5. **The \`<!-- TOC -->\` placeholder**: Place this where you want the`,
      `   auto-generated table of contents to appear. Typically after your narrative`,
      `   content and before any closing remarks.`,
      "",
    );

    // 5. Quality standards
    parts.push(
      "## Quality standards",
      "",
      `- **Google Markdown style guide**: ATX headings, single H1, informative links.`,
      `- **No verbatim source code**: This is a documentation index, not a code reference.`,
      `- **Concise but informative**: Aim for a landing page that can be read in under 2 minutes.`,
      `- **Link to architecture.md**: If it exists, reference it in your reading guide.`,
      "",
    );

    // 6. Generated doc files for context
    if (allDocFiles.length > 0) {
      parts.push("## Generated documentation files", "");
      parts.push(
        "These documentation files have already been generated. Read them using tools",
        "to understand what the project is about and what content exists. Use this to",
        "write an informed project description and reading guide.",
        "",
      );
      for (const docFile of allDocFiles) {
        parts.push(`- \`${destinationPath}/${docFile}\``);
      }
      parts.push("");
    }

    // 7. Exploration findings
    parts.push("## Exploration findings", "");
    if (allFindings.length > 0) {
      parts.push(
        "The exploration phase discovered these findings across all file groups.",
        "Use them to understand what the project does:",
        "",
      );
      for (const findings of allFindings) {
        parts.push(`### Group: ${findings.groupId}`);
        parts.push("");
        parts.push(`**Summary**: ${findings.summary}`);
        parts.push("");
      }
    } else {
      parts.push(
        "No exploration findings available. Use tools to read the generated",
        "documentation files for context.",
        "",
      );
    }

    // 8. File groups
    parts.push("## File groups in this project", "");
    if (allGroupSummaries.length > 0) {
      for (const group of allGroupSummaries) {
        parts.push(`- **${group.label}** (${group.id})`);
      }
    } else {
      parts.push("No file groups defined.");
    }
    parts.push("");

    // 9. How to work
    parts.push("## How to work", "");
    parts.push(
      `1. **Read generated docs**: Use tools to read the generated documentation files`,
      `   to understand what the project is about.`,
      `2. **Read architecture.md**: If it exists, read it for the system overview.`,
      `3. **Write index.md**: Use the edit tool to write the index page.`,
      `4. **Include the TOC placeholder**: Remember to include \`<!-- TOC -->\` exactly once.`,
      "",
    );

    // 10. Done
    parts.push("## When you are done", "");
    parts.push(
      `After writing \`index.md\` using the edit tool, simply stop.`,
      `Do NOT return a JSON manifest or any other structured output.`,
      `The pipeline will read back \`index.md\` and replace the \`<!-- TOC -->\``,
      `placeholder with the auto-generated table of contents.`,
    );

    return parts.join("\n");
  }
}
