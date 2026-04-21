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
 */

import type { Provider } from "../providers/types.js";
import type {
  FileGroup,
  GenerationContext,
  ExplorationFindings,
} from "../types.js";
import { BaseAgent } from "./base-agent.js";

// ── Prompt-size budgets ─────────────────────────────────────────────────
//
// Copilot Sonnet has a ~168k token context window. Claude 1M is larger but
// we pick the smaller envelope for a one-size-fits-all cap. At ~4 chars per
// token the hard ceiling is ~670k chars; we target ~500k to leave headroom
// for the model's output tokens. Per-section caps keep any single section
// from dominating the prompt.

/** Upper bound on the final prompt size before progressive section drops. */
export const MAX_PROMPT_CHARS = 500_000;
/** Cap on per-group exploration findings text. */
export const MAX_FINDINGS_CHARS = 60_000;
/** Cap on each individual existing-doc's embedded content. */
export const MAX_EXISTING_DOC_CHARS = 8_000;
/** Cap on the aggregate existing-docs section (drops trailing docs beyond this). */
export const MAX_EXISTING_DOCS_SECTION_CHARS = 40_000;
/** Cap on the cross-group findings summary. */
export const MAX_CROSS_GROUP_CHARS = 20_000;

/**
 * Truncate `text` to `max` chars, appending a short note explaining how to
 * retrieve the rest. Returns the original text if already within budget.
 */
export function truncateForPrompt(
  text: string,
  max: number,
  tailNote: string,
): string {
  if (text.length <= max) return text;
  return (
    text.slice(0, max).trimEnd() +
    `\n\n[… truncated ${text.length - max} chars — ${tailNote}]`
  );
}

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to generate documentation for a single
 * file group. The agent writes files directly via the edit tool.
 */
export class DocumentationAgent extends BaseAgent {
  constructor(provider: Provider) {
    super(provider);
  }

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
    if (prompt.length > MAX_PROMPT_CHARS) {
      // Per-section caps should have prevented this; log loudly so we can
      // investigate what's overflowing rather than silently failing at the
      // provider's 168k-token barrier.
      process.stderr.write(
        `[${tag}] WARNING: prompt ${prompt.length.toLocaleString()} chars exceeds ` +
          `MAX_PROMPT_CHARS=${MAX_PROMPT_CHARS.toLocaleString()}. ` +
          `Provider may reject. Investigate per-section truncation.\n`,
      );
    }

    // 2. Create a new session
    const sessionId = await this.createSession(`Hem: doc — ${group.label}`);
    if (verbose) {
      verbose(`[${tag}] Session created: ${sessionId}`);
    }

    // 3. Send prompt and wait for response — use hem-doc agent
    await this.provider.prompt(sessionId, prompt, { agent: "hem-doc" });

    if (verbose) {
      verbose(`[${tag}] Agent completed`);
    }
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Returns the exploration findings text for inclusion in the prompt.
   */
  static formatFindings(findings: ExplorationFindings): string {
    return findings.text;
  }

  /**
   * Summarizes all findings for cross-group context (excludes the current group).
   */
  static summarizeCrossGroupFindings(
    allFindings: ExplorationFindings[],
    currentGroupId: string,
  ): string {
    const others = allFindings.filter((f) => f.groupId !== currentGroupId);
    if (others.length === 0) return "No other groups explored.";
    return others.map((f) => `### ${f.groupId}\n${f.text}`).join("\n\n");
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
      `Generate documentation files that answer the questions the code asks — not`,
      `merely describe what the code does.`,
      "",
      `**You write files directly using the edit tool.** Do NOT return Markdown content`,
      `in your response text. Instead, use the edit tool to create and write files in`,
      `the destination directory. When you are done writing all files, stop.`,
      "",
    );

    // 2. Where to write files
    // Sub-agents (IDs like `parent:sub-3`) share the parent group's folder —
    // otherwise every chunk of a large group creates its own sibling dir.
    const parentGroupId = group.id.split(":")[0] ?? group.id;
    const groupSubfolder = `${context.destinationPath}/${parentGroupId}`;
    parts.push(
      "## Destination directory",
      "",
      `Write ALL documentation files for this group under this exact subfolder:`,
      "",
      `  \`${groupSubfolder}/\``,
      "",
      `**Do NOT** write outside this subfolder. **Do NOT** write to the root`,
      `\`${context.destinationPath}\` directory or any sibling group's subfolder.`,
      `This keeps the docs tree organized one-subfolder-per-group.`,
      "",
      `Within \`${groupSubfolder}/\` you have full autonomy over:`,
      `- **File naming**: Choose descriptive kebab-case filenames (e.g., \`overview.md\`, \`api-reference.md\`).`,
      `- **Nested subdirectories**: Create child folders inside the group subfolder if it helps (e.g., \`${groupSubfolder}/guides/getting-started.md\`).`,
      `- **Number of files**: Create as many files as needed to properly document the group.`,
      `- **File structure**: Design each document's heading hierarchy and sections.`,
      "",
      `Use \`.md\` extension for all files.`,
      "",
      `### How to create the subfolder`,
      "",
      `Run \`mkdir -p ${groupSubfolder}\` once at the start using the bash tool, then`,
      `use the edit tool to write each \`.md\` file into that folder. Do NOT write a`,
      `shell script, Python script, or any other helper file to create directories —`,
      `the bash tool is allowed to run \`mkdir\` directly, and the edit tool handles`,
      `everything else.`,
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
      "",
      `3. **No verbatim source code (FR-006 / FR-007)**: Reference source files by`,
      `   path link only.`,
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
      parts.push(
        truncateForPrompt(
          DocumentationAgent.formatFindings(groupFindings),
          MAX_FINDINGS_CHARS,
          "re-run hem exploration or inspect the source files directly",
        ),
      );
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
      truncateForPrompt(
        DocumentationAgent.summarizeCrossGroupFindings(
          allFindings,
          group.id,
        ),
        MAX_CROSS_GROUP_CHARS,
        "inspect sibling group docs directly with `cat`",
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

      // Full content for the most relevant docs — with per-file + total
      // caps so a single group's docs can't blow out the prompt window.
      // `context.existingDocs` is already ranked by the search index, so
      // when we hit the total budget we drop the trailing (least relevant)
      // entries rather than truncating across the board.
      if (context.existingDocs.length > 0) {
        const includedDocs: Array<{ path: string; content: string }> = [];
        let includedBytes = 0;
        let droppedDocs = 0;
        for (const doc of context.existingDocs) {
          const truncated = truncateForPrompt(
            doc.content,
            MAX_EXISTING_DOC_CHARS,
            `run \`cat ${doc.path}\` to read the full content`,
          );
          if (
            includedBytes + truncated.length > MAX_EXISTING_DOCS_SECTION_CHARS &&
            includedDocs.length > 0
          ) {
            droppedDocs = context.existingDocs.length - includedDocs.length;
            break;
          }
          includedDocs.push({ path: doc.path, content: truncated });
          includedBytes += truncated.length;
        }

        parts.push(
          `### Most relevant existing docs (${includedDocs.length} of ${context.existingDocs.length} file${context.existingDocs.length === 1 ? "" : "s"}, full content${droppedDocs > 0 ? `; ${droppedDocs} omitted — read with \`cat\` as needed` : ""})`,
          "",
        );
        for (const doc of includedDocs) {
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
      `5. **Link to related pages**: Use relative paths to link to other documentation`,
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
