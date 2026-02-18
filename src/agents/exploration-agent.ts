/**
 * LLM-assisted code exploration agent for hemline.
 *
 * Uses an OpenCode session to discover what questions the code asks.
 * Explores a file group using tools (read, glob, grep, bash) and
 * webfetch, and outputs structured findings that inform the
 * DocumentationAgent.
 *
 * The agent:
 *   1. Builds a structured prompt with file paths (NOT contents).
 *   2. Sends the prompt to an OpenCode session with `agent: "hemline-explore"`.
 *   3. Parses the JSON response into `ExplorationFindings`.
 *
 * This agent implements FR-002 (answer the questions code asks),
 * FR-013 (tool-based exploration), and FR-014 (read-only plan mode).
 */

import { promptAndWait, type SessionClient } from "../session.js";
import type { FileGroup, ExplorationFindings } from "../types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to explore a file group and discover
 * questions, integrations, complexity signals, and cross-group
 * dependencies.
 */
export class ExplorationAgent {
  constructor(private client: SessionClient) {}

  /**
   * Run the exploration pipeline: prompt → send → parse.
   *
   * @param group       - The file group to explore.
   * @param sourceRoot  - Absolute path to the source root directory.
   * @param allGroups   - Summaries of all groups for cross-group awareness.
   * @param verbose     - Optional logging callback (writes to stderr).
   * @returns `ExplorationFindings` with discovered questions, integrations, etc.
   * @throws If session creation, prompting, or response parsing fails.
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
    let createResult: Awaited<
      ReturnType<typeof this.client.session.create>
    >;
    try {
      createResult = await this.client.session.create({
        body: { title: `hemline: explore — ${group.label}` },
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
        `Failed to create session for exploration of "${group.id}": ${String(createResult.error ?? "unknown error")}`,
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
      { verbose, agent: "hemline-explore" },
    );

    // 4. Extract text from response
    const textParts = responseParts.filter(
      (p): p is { type: "text"; text: string } =>
        p.type === "text" && typeof p.text === "string",
    );
    const response = textParts.map((p) => p.text).join("\n");

    if (verbose) {
      verbose(
        `[${tag}] Response: ${response.length.toLocaleString()} chars`,
      );
      verbose(`[${tag}] --- LLM output ---`);
      verbose(response);
      verbose(`[${tag}] --- end ---`);
    }

    // 5. Parse JSON response
    const findings = ExplorationAgent.parseResponse(response, group.id);
    if (!findings) {
      throw new Error(
        `Failed to parse exploration findings for group "${group.id}". The model did not return valid JSON.`,
      );
    }

    if (verbose) {
      verbose(
        `[${tag}] Parsed: ${findings.questions.length} questions, ` +
          `${findings.integrations.length} integrations, ` +
          `${findings.complexitySignals.length} complexity signals`,
      );
    }

    return findings;
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Builds the exploration prompt for a file group.
   *
   * Contains file paths (NOT file contents), instructions for tool-based
   * exploration, and the expected JSON output format.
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
      `asks — the operational, conceptual, architectural, and troubleshooting questions`,
      `that a reader would naturally have after reading this code.`,
      "",
      "## Quality Standard: Answer the Questions Code Asks",
      "",
      "Your primary quality standard is: **documentation must go beyond surface-level",
      "descriptions to answer the operational, conceptual, architectural, and",
      "troubleshooting questions that integrations, services, and dependencies naturally",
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
      "- **Troubleshooting**: What are common failure modes? How do I diagnose issues?",
      "  What logs or metrics indicate problems?",
      "",
      "For every integration you discover, you MUST:",
      "1. Identify at least 2 operational questions (e.g., \"Where is telemetry data",
      "   stored?\", \"How do I access the dashboard?\", \"How do I rotate secrets?\")",
      "2. Categorize each question as `operational`, `conceptual`, `architectural`,",
      "   or `troubleshooting` using the `category` field",
      "3. Suggest sources where answers might be found (e.g., \"Azure Application",
      "   Insights docs\", \"AWS Secrets Manager console\", \"Redis CLI documentation\")",
      "4. Populate the `operationalQuestions` array in each integration entry",
      "",
    );

    // FR-006: No verbatim source code in findings
    parts.push(
      "## No verbatim source code (FR-006)",
      "",
      "Your exploration findings MUST NOT contain verbatim project source code.",
      "Follow these rules strictly:",
      "",
      "1. The `context` field in each question MUST reference code by file path and",
      "   line number, NOT by embedding code snippets. For example:",
      "   - CORRECT: `\"context\": \"Call to AddApplicationInsights() in startup.ts:42\"`",
      "   - CORRECT: `\"context\": \"Redis connection configured in src/cache.ts:18\"`",
      "   - WRONG: `\"context\": \"const client = new Redis({ host: 'localhost' })\"`",
      "",
      "2. The `sourceLocations` array in each integration MUST contain file path",
      "   references (optionally with line numbers), NOT code excerpts. For example:",
      "   - CORRECT: `[\"src/user/service.ts:34\", \"src/config.ts:12\"]`",
      "   - WRONG: `[\"import Redis from 'ioredis'\"]`",
      "",
      "3. If you need to describe what the code does, use prose. For example, instead",
      "   of copying a function body, write: \"The retry logic in `src/client.ts:85`",
      "   uses exponential backoff with a maximum of 3 attempts.\"",
      "",
      "4. You MAY mention function names, class names, and identifiers by name (e.g.,",
      "   \"the `connectToDatabase()` function in `src/db.ts:22`\"), but you MUST NOT",
      "   reproduce their implementation code.",
      "",
    );

    // Task description
    parts.push(
      "## Your task",
      "",
      "Explore the following file group and produce structured findings.",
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
      "   For each question, classify it into one of these categories:",
      "   - `operational` — accessing, querying, monitoring, rotating credentials",
      "   - `conceptual` — understanding design choices, patterns, limitations",
      "   - `architectural` — system-level fit, dependencies, failure impact",
      "   - `troubleshooting` — diagnosing failures, reading logs, recovery steps",
      "   And suggest a source where the answer might be found (e.g., official docs,",
      "   cloud console, internal wiki, configuration files).",
      "4. **For each integration, generate operational questions**: Every integration",
      "   MUST have at least 2 entries in its `operationalQuestions` array. Examples:",
      "   - Database: \"How do I access the database?\", \"How do backups work?\",",
      "     \"How do I troubleshoot connectivity?\"",
      "   - Monitoring: \"How do I access the dashboard?\", \"What queries are useful",
      "     for this application's data?\", \"What is the data retention period?\"",
      "   - Secrets: \"How do I rotate secrets?\", \"How do I access the secrets",
      "     dashboard?\", \"What happens if a secret expires?\"",
      "   - Messaging: \"How do I monitor queue depth?\", \"How do I replay failed",
      "     messages?\", \"What are the retry semantics?\"",
      "5. **Detect complexity signals**: Look for patterns that warrant diagrams:",
      "   - 3+ services interacting in a flow",
      "   - 5+ database tables with relationships",
      "   - Complex state machines or workflows",
      "   - Cloud infrastructure configuration",
      "6. **Find style guides**: Systematically search for style guides, brand guidelines,",
      "   and design system artifacts. For each discovered artifact, create a",
      "   `StyleGuideReference` entry in the `styleGuides` array with `name`, `filePath`,",
      "   `type`, and `description`. Look for the following:",
      "",
      "   - **`.editorconfig`** files → `type: \"coding-style\"`. Documents editor-level",
      "     formatting (indent style, charset, line endings).",
      "   - **ESLint config** files (`.eslintrc.*`, `eslint.config.*`) → `type: \"linter\"`.",
      "     Documents which linting rules are enforced.",
      "   - **Prettier config** files (`.prettierrc.*`, `prettier.config.*`) →",
      "     `type: \"formatter\"`. Documents code formatting rules.",
      "   - **Stylelint config** files (`.stylelintrc.*`) → `type: \"linter\"`. Documents",
      "     CSS/SCSS linting rules.",
      "   - **Brand asset directories** (e.g., `assets/brand/`, `public/brand/`,",
      "     directories containing logo files, color palette definitions) →",
      "     `type: \"brand\"`. Documents location and contents of brand assets.",
      "   - **Design token files** (e.g., `tokens.json`, `design-tokens.*`, CSS custom",
      "     property files defining color/spacing/typography tokens) →",
      "     `type: \"design-system\"`. Documents the design token system.",
      "   - **Style guide documents** (`STYLE_GUIDE.md`, `BRAND.md`, or",
      "     `CONTRIBUTING.md` files that contain style sections) →",
      "     `type: \"coding-style\"` or `\"brand\"` depending on content.",
      "",
      "   If NO style guides are found, return an empty `styleGuides` array — do NOT",
      "   generate placeholders or invent guides that do not exist.",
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
      "All text you produce (especially the `summary` field) MUST follow these",
      "formatting rules, derived from the Google Markdown style guide:",
      "",
      "1. **ATX-style headings only** — use `#` syntax (e.g., `## Section`),",
      "   never Setext (underline) style.",
      "2. **Single H1 per document** — the document title is the only `#` heading.",
      "3. **Informative link titles** — use descriptive text like",
      "   `[Redis documentation](https://redis.io/docs/)`, never `[click here](…)`",
      "   or `[link](…)`.",
      "4. **4-space indent for nested lists** — use exactly 4 spaces for each",
      "   nesting level in bulleted or numbered lists.",
      "5. **Prefer Markdown over HTML** — do not use `<br>`, `<b>`, `<table>`,",
      "   or other HTML tags where Markdown syntax suffices.",
      "6. **Keep documents short and focused** — prefer concise, single-topic",
      "   sections over long monolithic text.",
      "",
    );

    // Output format
    parts.push(
      "## Output format",
      "",
      "Respond with a single JSON object conforming to the ExplorationFindings schema.",
      "Do NOT wrap in markdown code fences. Return raw JSON only.",
      "",
      "Key rules:",
      "- Questions should be phrased as a reader would ask them, not as code comments",
      "- Every question MUST include a `category` field: `operational`, `conceptual`,",
      "  `architectural`, or `troubleshooting`",
      "- Every question SHOULD include a `suggestedSource` field indicating where the",
      "  answer might be found (e.g., \"Azure Portal > Application Insights\",",
      "  \"PostgreSQL official docs\", \"AWS Secrets Manager console\")",
      "- Every integration MUST have at least 2 operational questions in its",
      "  `operationalQuestions` array — these are questions about how to ACCESS,",
      "  QUERY, MONITOR, and TROUBLESHOOT the integration",
      "- The `context` field MUST be a file path + line number reference, NOT a code",
      "  snippet (see FR-006 rules above)",
      "- The `sourceLocations` array MUST contain file paths (with optional line",
      "  numbers), NOT code excerpts (see FR-006 rules above)",
      "- Complexity signals should suggest a specific Mermaid diagram type",
      "- The summary should be one paragraph explaining WHAT the group does and WHY",
      "",
      "Expected JSON structure:",
      "",
      JSON.stringify(
        {
          groupId: group.id,
          questions: [
            {
              question: "Example question?",
              context: "Call to exampleFunction() in src/example.ts:42",
              category: "operational | conceptual | architectural | troubleshooting",
              suggestedSource: "Where answer might be found",
            },
          ],
          integrations: [
            {
              name: "Integration Name",
              type: "cloud-service | database | messaging | auth | monitoring | storage | other",
              sourceLocations: ["src/file/path.ts:34", "src/config.ts:12"],
              officialDocsUrl: "https://example.com/docs",
              operationalQuestions: ["Question 1?", "Question 2?"],
            },
          ],
          complexitySignals: [
            {
              type: "multi-service | database-schema | data-flow | infrastructure | state-machine",
              description: "What makes this complex",
              involvedFiles: ["file1.ts", "file2.ts"],
              diagramType: "flowchart | sequence | er | c4 | state",
            },
          ],
          crossGroupDependencies: ["other-group-id"],
          styleGuides: [
            {
              name: "Guide name",
              filePath: "path/to/guide",
              type: "coding-style | brand | design-system | linter | formatter | other",
              description: "What this guide governs",
            },
          ],
          summary: "One paragraph explaining what this group does and why.",
        },
        null,
        2,
      ),
    );

    return parts.join("\n");
  }

  /**
   * Parses the LLM response into an `ExplorationFindings` object.
   *
   * Tries to find a fenced ```json block first, then falls back to
   * parsing the entire response as JSON.
   *
   * @param response - The raw text response from the LLM.
   * @param groupId  - The expected group ID (used as fallback).
   * @returns Validated `ExplorationFindings`, or `null` if invalid.
   */
  static parseResponse(
    response: string,
    groupId: string,
  ): ExplorationFindings | null {
    try {
      // Try fenced ```json block
      const fencePattern = /```(?:json)?\s*\n([\s\S]*?)\n```/;
      const match = response.match(fencePattern);
      const raw = match ? match[1]! : response;

      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null) return null;

      const obj = parsed as Record<string, unknown>;

      // Validate required fields
      if (!Array.isArray(obj.questions)) return null;
      if (!Array.isArray(obj.integrations)) return null;
      if (!Array.isArray(obj.complexitySignals)) return null;
      if (!Array.isArray(obj.crossGroupDependencies)) return null;
      if (!Array.isArray(obj.styleGuides)) return null;
      if (typeof obj.summary !== "string") return null;

      // Validate questions
      for (const q of obj.questions) {
        if (typeof q !== "object" || q === null) return null;
        const qObj = q as Record<string, unknown>;
        if (typeof qObj.question !== "string") return null;
        if (typeof qObj.context !== "string") return null;
        if (typeof qObj.category !== "string") return null;
        const validCategories = [
          "operational",
          "conceptual",
          "architectural",
          "troubleshooting",
        ];
        if (!validCategories.includes(qObj.category)) return null;
      }

      // Validate integrations
      for (const i of obj.integrations) {
        if (typeof i !== "object" || i === null) return null;
        const iObj = i as Record<string, unknown>;
        if (typeof iObj.name !== "string") return null;
        if (typeof iObj.type !== "string") return null;
        const validTypes = [
          "cloud-service",
          "database",
          "messaging",
          "auth",
          "monitoring",
          "storage",
          "other",
        ];
        if (!validTypes.includes(iObj.type)) return null;
        if (!Array.isArray(iObj.sourceLocations)) return null;
        if (!Array.isArray(iObj.operationalQuestions)) return null;
      }

      // Validate complexity signals
      for (const c of obj.complexitySignals) {
        if (typeof c !== "object" || c === null) return null;
        const cObj = c as Record<string, unknown>;
        if (typeof cObj.type !== "string") return null;
        if (typeof cObj.description !== "string") return null;
        if (!Array.isArray(cObj.involvedFiles)) return null;
        if (typeof cObj.diagramType !== "string") return null;
      }

      // Validate crossGroupDependencies
      for (const dep of obj.crossGroupDependencies) {
        if (typeof dep !== "string") return null;
      }

      // Validate styleGuides
      for (const sg of obj.styleGuides) {
        if (typeof sg !== "object" || sg === null) return null;
        const sgObj = sg as Record<string, unknown>;
        if (typeof sgObj.name !== "string") return null;
        if (typeof sgObj.filePath !== "string") return null;
        if (typeof sgObj.type !== "string") return null;
        if (typeof sgObj.description !== "string") return null;
      }

      // Use the groupId from the response if present, otherwise fallback
      const resolvedGroupId =
        typeof obj.groupId === "string" ? obj.groupId : groupId;

      return {
        groupId: resolvedGroupId,
        questions: obj.questions,
        integrations: obj.integrations,
        complexitySignals: obj.complexitySignals,
        crossGroupDependencies: obj.crossGroupDependencies,
        styleGuides: obj.styleGuides,
        summary: obj.summary,
      } as ExplorationFindings;
    } catch {
      return null;
    }
  }
}
