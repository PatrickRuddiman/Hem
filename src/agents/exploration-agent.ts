/**
 * LLM-assisted code exploration agent for Hem.
 *
 * Uses an OpenCode session to discover what questions the code asks.
 * Explores a file group using tools (read, glob, grep, bash) and
 * webfetch, and outputs a structured natural-language report that
 * informs the DocumentationAgent.
 *
 * The agent:
 *   1. Builds a structured prompt with file paths (NOT contents).
 *   2. Sends the prompt to an OpenCode session with `agent: "hem-explore"`.
 *   3. Returns the response text directly — no JSON parsing needed.
 *
 * This agent implements FR-002 (answer the questions code asks),
 * FR-013 (tool-based exploration), and FR-014 (read-only plan mode).
 */

import type { Provider } from "../providers/types.js";
import type { FileGroup, ExplorationFindings } from "../types.js";
import { BaseAgent } from "./base-agent.js";

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to explore a file group and produce a
 * natural-language exploration report covering questions, integrations,
 * complexity signals, style guides, and cross-group dependencies.
 */
export class ExplorationAgent extends BaseAgent {
  constructor(provider: Provider) {
    super(provider);
  }

  /**
   * Run the exploration pipeline: prompt → send → return text.
   *
   * @param group       - The file group to explore.
   * @param sourceRoot  - Absolute path to the source root directory.
   * @param allGroups   - Summaries of all groups for cross-group awareness.
   * @param verbose     - Optional logging callback (writes to stderr).
   * @returns `ExplorationFindings` containing the natural-language report.
   * @throws If session creation or prompting fails.
   */
  async run(
    group: FileGroup,
    sourceRoot: string,
    allGroups: Array<{ id: string; label: string; files: string[] }>,
    verbose?: (msg: string) => void,
  ): Promise<ExplorationFindings> {
    const tag = `explore-agent:${group.id}`;

    // 1. Build prompt
    const prompt = ExplorationAgent.buildPrompt(
      group,
      sourceRoot,
      allGroups,
    );
    if (verbose) {
      verbose(`[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`);
    }

    // 2. Create a new session
    const sessionId = await this.createSession(`Hem: explore — ${group.label}`);
    if (verbose) {
      verbose(`[${tag}] Session created: ${sessionId}`);
    }

    // 3. Send prompt and wait for response
    const response = await this.provider.prompt(sessionId, prompt, { agent: "hem-explore" }) ?? "";

    if (verbose) {
      verbose(
        `[${tag}] Response: ${response.length.toLocaleString()} chars`,
      );
    }

    return { groupId: group.id, text: response };
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Builds the exploration prompt for a file group.
   *
   * Contains file paths (NOT file contents), instructions for tool-based
   * exploration, and the expected natural-language report format.
   *
   * @param group      - The file group to explore.
   * @param sourceRoot - Absolute path to the source root directory.
   * @param allGroups  - Summaries of all groups for cross-group awareness.
   * @returns The prompt string.
   */
  static buildPrompt(
    group: FileGroup,
    sourceRoot: string,
    allGroups: Array<{ id: string; label: string; files: string[] }>,
  ): string {
    const parts: string[] = [];

    // System-level instructions
    parts.push(
      `You are a code exploration agent. Your job is to discover what questions the code`,
      `asks — the operational, conceptual, and architectural questions`,
      `that a reader would naturally have after reading this code.`,
      "",
      "## Quality Standard: Answer the Questions Code Asks",
      "",
      "Your primary quality standard is: **documentation must go beyond surface-level",
      "descriptions to answer the operational, conceptual, and architectural",
      "questions that integrations, services, and dependencies naturally",
      "raise.** Simply noting that an integration exists (e.g., \"Application Insights is",
      "configured\") is NOT sufficient. You must discover the NEXT questions a reader",
      "would ask:",
      "",
      "- **Operational**: How do I access, query, monitor, rotate credentials for, or",
      "  troubleshoot this integration? Where is data stored? What dashboard do I use?",
      "- **Conceptual**: Why was this technology chosen? What problem does it solve?",
      "  What are its limitations?",
      "- **Architectural**: How does this integration fit into the larger system? What",
      "  depends on it? What happens if it fails?",
      "",
      "For every integration you discover, you MUST:",
      "1. Identify at least 2 operational questions (e.g., \"Where is telemetry data",
      "   stored?\", \"How do I access the dashboard?\", \"How do I rotate secrets?\")",
      "2. Categorize each question as operational, conceptual, or architectural",
      "3. Suggest sources where answers might be found (e.g., \"Azure Application",
      "   Insights docs\", \"AWS Secrets Manager console\", \"Redis CLI documentation\")",
      "",
    );

    // FR-006: No verbatim source code in findings
    parts.push(
      "## No verbatim source code (FR-006)",
      "",
      "Your exploration report MUST NOT contain verbatim project source code.",
      "Follow these rules strictly:",
      "",
      "1. Reference code by file path and line number, NOT by embedding code snippets.",
      "   - CORRECT: \"Call to AddApplicationInsights() in startup.ts:42\"",
      "   - WRONG: \"const client = new Redis({ host: 'localhost' })\"",
      "",
      "2. If you need to describe what code does, use prose. For example, instead",
      "   of copying a function body, write: \"The retry logic in `src/client.ts:85`",
      "   uses exponential backoff with a maximum of 3 attempts.\"",
      "",
      "3. You MAY mention function names, class names, and identifiers by name (e.g.,",
      "   \"the `connectToDatabase()` function in `src/db.ts:22`\"), but you MUST NOT",
      "   reproduce their implementation code.",
      "",
    );

    // Task description
    parts.push(
      "## Your task",
      "",
      "Explore the following file group and produce a structured exploration report.",
      "",
      `**Group**: ${group.label} (ID: ${group.id})`,
      "**Files to explore**:",
    );
    for (const file of group.files) {
      parts.push(`- ${file.path}`);
    }
    parts.push("");
    parts.push(`**Source root**: ${sourceRoot}`);
    parts.push("");

    // How to explore
    parts.push(
      "## How to explore",
      "",
      "Use your tools to read and analyze the source files. Do NOT ask me to provide",
      "file contents — read them yourself using the file read tool, grep, or bash",
      "commands.",
      "",
      "For each file in the group:",
      "",
      "1. **Read the file** using the file read tool",
      "2. **Identify integrations**: Look for imports, API calls, database connections,",
      "   cloud service SDKs, message queue producers/consumers, HTTP clients, and any",
      "   external dependency",
      "3. **Ask \"what questions does this raise?\"**: For each integration or complex",
      "   pattern, think about what a reader would need to know:",
      "   - Where is data stored? How do I access it?",
      "   - How do I query/monitor/troubleshoot this?",
      "   - What happens when this fails?",
      "   - How do I rotate credentials for this?",
      "   - What are the performance characteristics?",
      "4. **Generate operational questions for every integration**: At least 2 per",
      "   integration. Examples:",
      "   - Database: \"How do I access the database?\", \"How do backups work?\"",
      "   - Monitoring: \"How do I access the dashboard?\", \"What is the data retention?\"",
      "   - Secrets: \"How do I rotate secrets?\", \"What happens if a secret expires?\"",
      "5. **Detect complexity signals**: Look for patterns that warrant diagrams:",
      "   - 3+ services interacting in a flow",
      "   - 5+ database tables with relationships",
      "   - Complex state machines or workflows",
      "   - Cloud infrastructure configuration",
      "6. **Find style guides**: Systematically search for style guides, brand",
      "   guidelines, and design system artifacts (`.editorconfig`, ESLint/Prettier",
      "   configs, brand asset directories, design token files).",
      "7. **Note cross-group dependencies**: If this code depends on or shares entities",
      "   with files in other groups, note which groups",
      "",
    );

    // Webfetch policy
    parts.push(
      "## Webfetch policy",
      "",
      "You MAY use webfetch to look up official documentation for integrations you",
      "discover. Rules:",
      "- Only fetch from official/authoritative sources (e.g., official docs sites,",
      "  GitHub repos of the integration)",
      "- You may first discover what the official docs URL is, then fetch it",
      "- Do NOT fetch random blog posts, Stack Overflow, or unofficial sources",
      "- If you cannot determine the official source, note the integration without a URL",
      "",
    );

    // Other groups
    const otherGroups = allGroups.filter((g) => g.id !== group.id);
    if (otherGroups.length > 0) {
      parts.push(
        "## Other groups in this project (for cross-reference awareness)",
        "",
      );
      for (const g of otherGroups) {
        parts.push(`- **${g.label}** (${g.id}): ${g.files.join(", ")}`);
      }
      parts.push("");
    }

    // Style Guide Reference (Google Markdown Style Guide — FR-010)
    parts.push(
      "## Style Guide Reference",
      "",
      "All text you produce MUST follow these formatting rules:",
      "",
      "1. **ATX-style headings only** — use `#` syntax, never Setext style.",
      "2. **Informative link titles** — use descriptive text, never `[click here](…)`.",
      "3. **4-space indent for nested lists**.",
      "4. **Prefer Markdown over HTML**.",
      "",
    );

    // Output format
    parts.push(
      "## Output format",
      "",
      "Write a structured natural-language exploration report with these sections:",
      "",
      "### Summary",
      "One paragraph explaining what this group does and why it exists.",
      "",
      "### Questions to Answer",
      "Key questions a reader of this code would have. For each question:",
      "- State the question",
      "- Classify it: **operational**, **conceptual**, or **architectural**",
      "- Note what in the source raised it (file:line reference)",
      "- Suggest where the answer might be found",
      "",
      "### Integrations Discovered",
      "External services, libraries, databases, APIs, or cloud services found.",
      "For each integration:",
      "- Name and type (e.g., database, cloud-service, messaging, auth, monitoring)",
      "- Source file(s) where configured or used (file:line references)",
      "- Official docs URL if known",
      "- At least 2 operational questions about how to access/monitor/troubleshoot it",
      "",
      "### Complexity Signals",
      "Patterns that warrant a diagram or deeper architectural explanation.",
      "For each signal:",
      "- What makes it complex",
      "- Which files are involved",
      "- What diagram type would help (flowchart, sequence, er, c4, or state)",
      "",
      "### Style Guides Found",
      "Any linting, formatting, brand, or design system artifacts found.",
      "If none found, write: \"None found.\"",
      "",
      "### Cross-Group Dependencies",
      "Other group IDs this group depends on or shares entities with.",
      "Use the group IDs from the list above (e.g., `agent-system`, `orchestrator`).",
      "If none, write: \"None.\"",
      "",
      "Write clear, concise prose. Do not use JSON. Do not include verbatim source code.",
    );

    return parts.join("\n");
  }
}
