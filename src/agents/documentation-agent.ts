/**
 * LLM-assisted documentation generation agent for Hem.
 *
 * Uses an OpenCode session to generate documentation for a single file
 * group. The agent writes documentation files directly via the edit tool.
 * The pipeline discovers what was written by scanning disk afterward.
 *
 * Architecture (v2):
 *   - The agent has full autonomy over file naming, structure, and how
 *     many files to create per group.
 *   - The agent writes files directly — Hem does NOT write files.
 *   - If existing docs are provided, the agent merges inline.
 *   - If troubleshooting-worthy patterns are found, the agent writes
 *     TSG files inline.
 */

import {
  promptAndWait,
  type SessionClient,
  type SessionTracker,
} from "../session.js";
import type {
  FileGroup,
  GenerationContext,
  ExplorationFindings,
} from "../types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to generate documentation for a single
 * file group. The agent writes files directly via the edit tool.
 */
export class DocumentationAgent {
  constructor(
    private client: SessionClient,
    private tracker: SessionTracker,
  ) {}

  /**
   * Run the documentation generation pipeline for a single group.
   *
   * @param group   - The file group to document.
   * @param context - Shared generation context (includes exploration findings,
   *                  existing docs for merge, destination path).
   * @param verbose - Optional logging callback (writes to stderr).
   * @throws If session creation or prompting fails.
   */
  async run(
    group: FileGroup,
    context: GenerationContext,
    verbose?: (msg: string) => void,
  ): Promise<void> {
    const tag = `doc-agent:${group.id}`;

    // 1. Build prompt (file contents are NOT embedded — agent reads via tools)
    const prompt = DocumentationAgent.buildPrompt(group, context);
    if (verbose) {
      verbose(`[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`);
    }

    // 2. Create a new session
    let createResult: Awaited<
      ReturnType<typeof this.client.session.create>
    >;
    try {
      createResult = await this.client.session.create({
        body: { title: `Hem: doc — ${group.label}` },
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
        `Failed to create session for group "${group.id}": ${String(createResult.error ?? "unknown error")}`,
      );
    }

    const sessionId = createResult.data.id;
    if (verbose) {
      verbose(`[${tag}] Session created: ${sessionId}`);
    }

    // 3. Send prompt and wait for response — use hem-doc agent
    await promptAndWait(
      this.client,
      sessionId,
      [{ type: "text" as const, text: prompt }],
      { verbose, agent: "hem-doc", tracker: this.tracker, label: `doc:${group.id}` },
    );

    if (verbose) {
      verbose(`[${tag}] Agent completed`);
    }
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Formats exploration findings as readable text for the prompt.
   */
  static formatFindings(findings: ExplorationFindings): string {
    const parts: string[] = [];

    parts.push(`**Summary**: ${findings.summary}`);
    parts.push("");

    if (findings.questions.length > 0) {
      parts.push("**Questions to answer**:");
      for (const q of findings.questions) {
        parts.push(`- [${q.category}] ${q.question}`);
        parts.push(`  Context: ${q.context}`);
        if (q.suggestedSource) {
          parts.push(`  Suggested source: ${q.suggestedSource}`);
        }
      }
      parts.push("");
    }

    if (findings.integrations.length > 0) {
      parts.push("**Integrations discovered**:");
      for (const integ of findings.integrations) {
        parts.push(`- **${integ.name}** (${integ.type})`);
        parts.push(`  Files: ${integ.sourceLocations.join(", ")}`);
        if (integ.officialDocsUrl) {
          parts.push(`  Official docs: ${integ.officialDocsUrl}`);
        }
        if (integ.operationalQuestions.length > 0) {
          for (const oq of integ.operationalQuestions) {
            parts.push(`  - ${oq}`);
          }
        }
      }
      parts.push("");
    }

    if (findings.complexitySignals.length > 0) {
      parts.push("**Complexity signals** (diagrams needed):");
      for (const sig of findings.complexitySignals) {
        parts.push(`- [${sig.type}] ${sig.description}`);
        parts.push(`  Suggested diagram: ${sig.diagramType}`);
        parts.push(`  Files: ${sig.involvedFiles.join(", ")}`);
      }
      parts.push("");
    }

    if (findings.styleGuides.length > 0) {
      parts.push("**Style guides found**:");
      for (const sg of findings.styleGuides) {
        parts.push(`- **${sg.name}** (${sg.type}) — ${sg.filePath}`);
        parts.push(`  ${sg.description}`);
      }
      parts.push("");
    }

    if (findings.crossGroupDependencies.length > 0) {
      parts.push(
        `**Cross-group dependencies**: ${findings.crossGroupDependencies.join(", ")}`,
      );
      parts.push("");
    }

    return parts.join("\n");
  }

  /**
   * Summarizes all findings for cross-group context: shared integrations
   * and dependencies (excludes the current group's findings).
   */
  static summarizeCrossGroupFindings(
    allFindings: ExplorationFindings[],
    currentGroupId: string,
  ): string {
    const others = allFindings.filter((f) => f.groupId !== currentGroupId);
    if (others.length === 0) return "No other groups explored.";

    const parts: string[] = [];
    for (const f of others) {
      parts.push(`- **${f.groupId}**: ${f.summary}`);
      if (f.integrations.length > 0) {
        const integNames = f.integrations.map((i) => i.name).join(", ");
        parts.push(`  Integrations: ${integNames}`);
      }
      if (f.crossGroupDependencies.length > 0) {
        parts.push(
          `  Dependencies: ${f.crossGroupDependencies.join(", ")}`,
        );
      }
    }
    return parts.join("\n");
  }

  /**
   * Builds the documentation generation prompt.
   *
   * The agent writes files directly using the edit tool and returns
   * a JSON manifest of files written. The prompt includes:
   *   - File group details
   *   - Quality standards
   *   - Exploration findings
   *   - Existing docs for merge context
   *   - Tool-usage instructions
   *   - Cross-group context
   *   - Output manifest format
   */
  static buildPrompt(
    group: FileGroup,
    context: GenerationContext,
  ): string {
    const parts: string[] = [];
    const groupFindings = context.groupFindings;
    const allFindings = context.explorationFindings;

    // 1. System-level instructions
    parts.push(
      `You are a documentation agent. Your job is to generate documentation files`,
      `that answer the questions the code asks — not merely describe what the code does.`,
      "",
      `**You write files directly using the edit tool.** Do NOT return Markdown content`,
      `in your response text. Instead, use the edit tool to create and write files in`,
      `the destination directory. When you are done writing all files, stop.`,
      "",
    );

    // 2. Where to write files
    parts.push(
      "## Destination directory",
      "",
      `Write all documentation files under: \`${context.destinationPath}\``,
      "",
      `You have full autonomy over:`,
      `- **File naming**: Choose descriptive kebab-case filenames (e.g., \`user-authentication.md\`)`,
      `- **Directory structure**: Create subdirectories that make sense for this codebase`,
      `- **Number of files**: Create as many files as needed to properly document the group`,
      `- **File structure**: Design each document's heading hierarchy and sections`,
      "",
      `Guidelines for file organization:`,
      `- Choose a directory layout that reflects how the codebase is actually organized`,
      `- You may use flat files, subdirectories, or nested structures — whatever fits best`,
      `- **Exception**: Troubleshooting guides MUST go in the \`tsgs/\` subdirectory`,
      `- Use \`.md\` extension for all files`,
      "",
    );

    // 3. Quality standards
    parts.push(
      "## Quality Standard: Answer Every Question",
      "",
      "Your primary quality standard is: **every question from the exploration findings",
      "MUST be answered in the generated documentation.** Do NOT leave any question",
      "unanswered. If you cannot find a definitive answer, state what is known and what",
      "requires further investigation — but NEVER silently skip a question.",
      "",
      "For each integration discovered in the exploration findings:",
      "",
      "1. **Use `webfetch` to research answers**: When an integration has an",
      "   `officialDocsUrl`, fetch that URL to find authoritative answers.",
      "2. **Address HOW, not just WHAT**: Explain HOW to access, query, monitor,",
      "   and troubleshoot each integration.",
      "3. **Answer operational questions**: Every `operationalQuestions` entry for each",
      "   integration MUST be answered in the documentation.",
      "",
    );

    parts.push("## Documentation quality standards", "");
    parts.push("You MUST follow these principles:", "");
    parts.push(
      `1. **Answer the questions the code asks**: For every service, integration, or`,
      `   dependency, address the operational and conceptual questions a reader would`,
      `   naturally ask.`,
      "",
      `2. **WHAT/WHY/HOW structure**:`,
      `   - Overview pages: convey WHAT the application is and WHY it exists`,
      `   - Module/component pages: convey WHAT it does, WHY it exists, and HOW it works`,
      `   - TSG pages: convey WHAT the problem is, HOW to diagnose, HOW to fix`,
      "",
      `3. **No verbatim source code (FR-006 / FR-007)**: Reference source files by`,
      `   path link only. You MAY include operational commands and diagnostic scripts`,
      `   in TSG pages only.`,
      "",
      `4. **Google Markdown style guide**: ATX-style headings, single H1 per page,`,
      `   informative link titles, 4-space indent for nested lists, Markdown over HTML.`,
      "",
      `5. **Mermaid diagrams**: Include only when complexity warrants them (check`,
      `   exploration findings for \`ComplexitySignal\` entries).`,
      "",
      `6. **Readable structure**: Heading hierarchy, section ordering, and navigation`,
      `   flow are first-class concerns.`,
      "",
      `7. **Cross-references**: Link to related documentation pages using relative paths.`,
      "",
    );

    // 4. Task description
    parts.push("## Your task", "");
    parts.push("Generate documentation for the following file group.", "");
    parts.push(
      `**Group**: ${group.label} (ID: ${group.id})`,
      `**Group type**: ${group.type} (${group.type === "vertical" ? "feature slice" : "architectural layer"})`,
      `**Files to document**:`,
    );
    for (const file of group.files) {
      parts.push(`- \`${file.path}\``);
    }
    parts.push("");
    parts.push(
      `**Source root**: ${context.sourceRoot}`,
      `**Project name**: ${context.projectName}`,
      "",
    );

    // 5. Exploration findings for this group
    parts.push("## Exploration findings for this group", "");
    if (groupFindings) {
      parts.push(
        "The exploration phase discovered these findings for your group:",
        "",
      );
      parts.push(DocumentationAgent.formatFindings(groupFindings));
    } else {
      parts.push(
        "No exploration findings available for this group. Use tools to read and analyze the source files directly.",
        "",
      );
    }

    // 6. Cross-group context
    parts.push("## Cross-group context", "");
    parts.push(
      "Other groups discovered these integrations and dependencies that may relate to",
      "your group:",
      "",
    );
    parts.push(
      DocumentationAgent.summarizeCrossGroupFindings(
        allFindings,
        group.id,
      ),
    );
    parts.push("");

    // 7. Existing docs — search-before-write with skip/update/create decisions
    if (context.existingDocs.length > 0 || (context.mentionedDocPaths && context.mentionedDocPaths.length > 0)) {
      parts.push("## Existing documentation in destination", "");
      parts.push(
        "The destination directory already contains documentation files.",
        "**Before writing ANY file, you MUST search for related existing docs.**",
        "",
        "### Decision criteria for each topic you plan to document:",
        "",
        "1. **SKIP** — if an existing doc already covers the topic accurately and",
        "   completely. Do NOT rewrite content that is already correct.",
        "2. **UPDATE** — if an existing doc covers the topic but is stale, incomplete,",
        "   or missing sections. Update it **in place** using the edit tool. Preserve",
        "   accurate content; fix or expand what is stale or missing.",
        "3. **CREATE** — if no existing doc covers the topic. Write a new file.",
        "",
        "**Content-only changes**: Do NOT rename, move, or delete existing files.",
        "Only modify file content.",
        "",
      );

      // Full content for the most relevant docs
      if (context.existingDocs.length > 0) {
        parts.push(
          `### Most relevant existing docs (${context.existingDocs.length} file${context.existingDocs.length === 1 ? "" : "s"}, full content)`,
          "",
        );
        for (const doc of context.existingDocs) {
          parts.push(`#### \`${doc.path}\``);
          parts.push("```markdown");
          parts.push(doc.content);
          parts.push("```");
          parts.push("");
        }
      }

      // Path-only mentions for the rest
      if (context.mentionedDocPaths && context.mentionedDocPaths.length > 0) {
        parts.push(
          `### Other existing docs (${context.mentionedDocPaths.length} file${context.mentionedDocPaths.length === 1 ? "" : "s"}, paths only)`,
          "",
          "These files also exist in the destination directory. Use `cat` or `grep`",
          "to read them if they might overlap with your topic:",
          "",
        );
        for (const p of context.mentionedDocPaths) {
          parts.push(`- \`${p}\``);
        }
        parts.push("");
      }

      parts.push(
        "### How to search before writing",
        "",
        "Before creating or updating documentation for a topic, search the",
        "destination directory for existing coverage:",
        "",
        `1. Run \`find ${context.destinationPath} -name '*.md' | xargs grep -li '<keyword>'\``,
        "   where `<keyword>` is a key term from the topic you're about to write.",
        "2. Read any matching files with `cat` to assess their current content.",
        "3. Apply the SKIP / UPDATE / CREATE decision above.",
        "",
        "You may delegate this search to a subagent if you prefer — spawn a",
        "subagent to search and summarize existing coverage, then use its report",
        "to decide what to write or update.",
        "",
      );
    }

    // 8. How to work
    parts.push("## How to work", "");
    parts.push(
      `0. **Search before writing**: Before creating or updating any documentation`,
      `   file, search the destination directory for existing docs that cover the`,
      `   same topic. Apply the SKIP / UPDATE / CREATE decision criteria above.`,
      `1. **Read files using tools**: Use the file read tool, grep, or bash commands to`,
      `   read the source files. Do NOT ask me to provide file contents.`,
      `2. **Answer EVERY question**: Go through the exploration findings systematically.`,
      `   Use \`webfetch\` to fetch official documentation URLs.`,
      `3. **Write files directly**: Use the edit tool to create documentation files in`,
      `   the destination directory. Do NOT return Markdown in your response text.`,
      `4. **Generate diagrams**: If exploration findings include complexity signals,`,
      `   generate Mermaid diagrams.`,
      `5. **Write TSGs inline**: If you encounter troubleshooting-worthy patterns`,
      `   (common errors, failure modes, operational issues), write a TSG file in the`,
      `   \`tsgs/\` subdirectory. This is the ONLY prescribed directory — all other`,
      `   directory choices are yours.`,
      `6. **Link to related pages**: Use relative paths to link to other documentation`,
      `   pages listed in the group summaries below.`,
      "",
    );

    // 9. Other documentation groups
    if (context.allGroups.length > 1) {
      parts.push(
        "## Other documentation groups being generated",
        "",
      );
      for (const g of context.allGroups) {
        if (g.id !== group.id) {
          parts.push(
            `- **${g.label}** (${g.id}): ${g.files.join(", ")}`,
          );
        }
      }
      parts.push("");
    }

    // 10. Done
    parts.push("## When you are done", "");
    parts.push(
      `After writing all documentation files using the edit tool, simply stop.`,
      `Do NOT return a JSON manifest or any other structured output.`,
      `The pipeline will scan the destination directory to discover what you wrote.`,
    );

    return parts.join("\n");
  }
}
