/**
 * LLM-assisted documentation generation agent for hemline.
 *
 * Uses an OpenCode session to generate a documentation page for a
 * single file group. Falls back with an error throw so the caller
 * can mark the page as failed.
 *
 * The agent:
 *   1. Builds a structured prompt with template, file paths (NOT contents),
 *      exploration findings, and cross-refs.
 *   2. Sends the prompt to an OpenCode session with `agent: "hemline-doc"`.
 *   3. The LLM reads files via tools (bash, cat, grep) at runtime.
 *   4. Extracts Markdown and parses metadata.
 *   5. Returns a `DocumentationPage` with status "generated".
 */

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
  ExplorationFindings,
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
   * Run the full documentation pipeline: prompt → send → parse.
   *
   * @param topic   - The planned topic to document.
   * @param context - Shared generation context (includes exploration findings).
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

    // 1. Build prompt (file contents are NOT embedded — agent reads via tools)
    const prompt = DocumentationAgent.buildPrompt(topic, context);
    if (verbose) {
      verbose(`[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`);
    }

    // 2. Create a new session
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

    // 3. Send prompt and wait for response — use hemline-doc agent
    const responseParts = await promptAndWait(
      this.client,
      sessionId,
      [{ type: "text" as const, text: prompt }],
      { verbose, agent: "hemline-doc" },
    );

    // 4. Extract Markdown from response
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

    // 5. Parse related files from the generated content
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
   * Contains the template, file path list (NOT file contents), exploration
   * findings, tool-usage instructions, and cross-reference context.
   */
  static buildPrompt(
    topic: PlannedTopic,
    context: GenerationContext,
  ): string {
    const parts: string[] = [];
    const groupFindings = context.groupFindings;
    const allFindings = context.explorationFindings;

    // 1. System-level instructions (documentation quality standards)
    parts.push(
      `You are a documentation agent. Your job is to generate a documentation page that`,
      `answers the questions the code asks — not merely describe what the code does.`,
      "",
    );

    // 2. Quality Standard: Answer Every Question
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
      "   `officialDocsUrl`, fetch that URL to find authoritative answers. Only fetch",
      "   from official/authoritative sources (official docs sites, GitHub repos).",
      "2. **Address HOW, not just WHAT**: Do not just note that an integration exists",
      "   (e.g., \"PostgreSQL is used for data storage\"). Instead, explain HOW to",
      "   access, query, monitor, and troubleshoot each integration.",
      "3. **Answer operational questions**: Every `operationalQuestions` entry for each",
      "   integration MUST be answered in the documentation.",
      "",
      "### Integration-specific guidance",
      "",
      "- **Database integrations** (PostgreSQL, MySQL, MongoDB, etc.):",
      "    - How to access the database (connection strings, tools, consoles)",
      "    - Backup procedures and restore workflows",
      "    - Connectivity troubleshooting (common errors, firewall rules, SSL)",
      "    - Migration strategy and schema management",
      "    - Performance monitoring (slow queries, connection pool stats)",
      "",
      "- **Monitoring integrations** (Application Insights, Datadog, Prometheus, etc.):",
      "    - How to access the monitoring dashboard",
      "    - Useful queries specific to this application's data and metrics",
      "    - Data retention policies and log rotation",
      "    - Alert configuration and escalation paths",
      "    - How to correlate traces across services",
      "",
      "- **Secrets / credential management** (Key Vault, Secrets Manager, etc.):",
      "    - How to rotate secrets and certificates",
      "    - How to access the secrets management console",
      "    - What happens when a secret expires",
      "    - Emergency credential reset procedures",
      "",
      "- **Messaging integrations** (Kafka, RabbitMQ, SQS, etc.):",
      "    - How to monitor queue depth and consumer lag",
      "    - How to replay failed messages or dead-letter items",
      "    - Retry semantics and error handling patterns",
      "    - How to scale consumers",
      "",
      "- **Cloud service integrations** (Azure, AWS, GCP, etc.):",
      "    - How to access the cloud console for this service",
      "    - How to monitor costs and usage",
      "    - How to troubleshoot common service failures",
      "    - How to manage permissions and access control",
      "",
    );

    // 3. Documentation quality standards
    parts.push("## Documentation quality standards", "");
    parts.push("You MUST follow these 8 principles:", "");
    parts.push(
      `1. **Answer the questions the code asks**: For every service, integration, or`,
      `   dependency, address the operational and conceptual questions a reader would`,
      `   naturally ask. Do not just note existence — explain HOW to access, query,`,
      `   monitor, and troubleshoot.`,
      "",
      `2. **WHAT/WHY/HOW structure**: This page is a ${topic.level}-level document.`,
      `   - Overview pages: convey WHAT the application is and WHY it exists`,
      `   - Module/component pages: convey WHAT it does, WHY it exists, and HOW it works`,
      `   - TSG pages: convey WHAT the problem is, HOW to diagnose, HOW to fix`,
      "",
      `3. **No verbatim source code (FR-006 / FR-007)**: Follow these rules strictly:`,
      `   - You MUST NOT embed verbatim project source code. Do NOT copy code from`,
      `     \`src/\` or equivalent directories into fenced code blocks.`,
      `   - You MUST reference source files by path link only. Use formats like`,
      `     \`See [src/orchestrator.ts](src/orchestrator.ts)\` or`,
      `     \`Defined in src/orchestrator.ts:42\`.`,
      `   - You MAY include operational commands, queries, and diagnostic scripts`,
      `     ONLY in TSG pages (pages where the topic level is "tsg"). Non-TSG pages`,
      `     must NEVER contain executable code blocks.`,
      `   - If you need to illustrate a concept, describe the pattern in prose rather`,
      `     than copying code. For example, instead of pasting a function body, write:`,
      `     "The retry logic in \`src/client.ts:85\` uses exponential backoff with a`,
      `     maximum of 3 attempts."`,
      "",
      `4. **Google Markdown style guide**: Follow these rules:`,
      `   - ATX-style headings (\`#\` syntax), never Setext`,
      `   - Single H1 per page (the document title)`,
      `   - Informative link titles (e.g., \`[Database configuration](features/database.md)\``,
      `     not \`[click here](features/database.md)\`)`,
      `   - 4-space indent for nested lists`,
      `   - Markdown over HTML — no HTML tags where Markdown suffices`,
      `   - Document layout: title → introduction → body. Add a table of contents for`,
      `     documents with 4+ sections`,
      `   - Prefer short, focused documents over monolithic pages`,
      `   - Add blank line before and after headings, lists, and code blocks`,
      "",
      `5. **Mermaid diagrams**: Include diagrams ONLY when complexity warrants them.`,
      `   Check the exploration findings for \`ComplexitySignal\` entries with a`,
      `   \`diagramType\` field — generate a diagram ONLY when one is present.`,
      ``,
      `   **Diagram types**: Use the Mermaid syntax matching the \`diagramType\` from the`,
      `   complexity signal:`,
      `   - \`flowchart\` → use \`flowchart\` or \`graph\` syntax`,
      `   - \`sequence\` → use \`sequenceDiagram\` syntax`,
      `   - \`er\` → use \`erDiagram\` syntax`,
      `   - \`c4\` → use C4 Mermaid extension syntax`,
      `   - \`state\` → use \`stateDiagram-v2\` syntax`,
      ``,
      `   **Every diagram** MUST be accompanied by a prose description explaining what`,
      `   it depicts — never include a bare diagram without explanation.`,
      ``,
      `   **Syntax**: Use Mermaid syntax inside fenced code blocks with the \`\`\`mermaid\`\`\``,
      `   language tag. Each diagram block must start with \`\`\`\`mermaid\`\` on its own line`,
      `   and end with \`\`\`\`\`\` on its own line.`,
      ``,
      `   **Placement**: Place diagrams in the "Architecture and Design" section of the`,
      `   page template.`,
      ``,
      `   **Do NOT generate diagrams** for simple CRUD endpoints, single-file modules,`,
      `   or configuration-only files. Only generate diagrams when \`ComplexitySignal\``,
      `   data in the exploration findings supports it.`,
      "",
      `6. **Document style guides (FR-012)**: If style guides or brand guidelines were`,
      `   found in the exploration findings (\`styleGuides\` array), document each one.`,
      `   Follow these rules:`,
      ``,
      `   - **When \`styleGuides\` are present**: For EACH style guide entry, generate`,
      `     documentation covering:`,
      `       - **Purpose**: What the guide governs (coding style, brand identity,`,
      `         design tokens, linting rules, formatting rules).`,
      `       - **File location**: Where the configuration or guide file lives in the`,
      `         codebase (use a path link, e.g., \`[.eslintrc.json](.eslintrc.json)\`).`,
      `       - **Compliance instructions**: How a developer should follow or configure`,
      `         the guide — what commands to run, what IDE settings to enable, or what`,
      `         conventions to observe.`,
      ``,
      `   - **Multiple style guides → "Development Standards" section**: When multiple`,
      `     style guides are found across the codebase, create a dedicated`,
      `     **"Development Standards"** section in the page that groups and documents`,
      `     all of them together, rather than scattering references throughout the page.`,
      ``,
      `   - **Linter/formatter configs** (type: \`linter\` or \`formatter\`):`,
      `       - Document what rules are enforced (key rules, not an exhaustive list).`,
      `       - Document how to run the linting/formatting tool (e.g.,`,
      `         \`npx eslint .\`, \`npx prettier --check .\`).`,
      `       - Document how to auto-fix issues (e.g., \`npx eslint --fix .\`,`,
      `         \`npx prettier --write .\`).`,
      `       - Note any IDE integration recommendations.`,
      ``,
      `   - **Brand assets** (type: \`brand\`):`,
      `       - Document where the assets are located.`,
      `       - Document what they contain (logos, color palettes, typography, icons).`,
      `       - Document usage guidelines if discoverable from the codebase (e.g.,`,
      `         minimum logo sizes, color usage rules, approved fonts).`,
      ``,
      `   - **Design system / design tokens** (type: \`design-system\`):`,
      `       - Document the token structure (colors, spacing, typography, etc.).`,
      `       - Document how to consume the tokens in code.`,
      `       - Document where the canonical source of truth lives.`,
      ``,
      `   - **Coding style guides** (type: \`coding-style\`):`,
      `       - Document the key conventions enforced (naming, indentation, imports).`,
      `       - Document how the style is enforced (editor config, CI checks, etc.).`,
      ``,
      `   - **When NO \`styleGuides\` are in the findings**: Omit the section entirely.`,
      `     Do NOT generate placeholder content or a "No style guides found" section.`,
      "",
      `7. **Readable structure**: Heading hierarchy, section ordering, and navigation`,
      `   flow are first-class concerns. Make the document scannable.`,
      "",
      `8. **Cross-references**: Link to related documentation pages using relative paths.`,
      `   Link to TSG pages from feature pages and back.`,
      "",
    );

    // 3. Task description
    parts.push("## Your task", "");
    parts.push("Generate documentation for the following file group.", "");
    parts.push(
      `**Group**: ${topic.title} (ID: ${topic.group.id})`,
      `**Files to document**:`,
    );
    for (const file of topic.group.files) {
      parts.push(`- \`${file.path}\``);
    }
    parts.push("");
    parts.push(
      `**Source root**: ${context.sourceRoot}`,
      `**Output path**: \`${topic.outputPath}\``,
      `**Topic level**: ${topic.level}`,
      "",
    );

    // 4. Exploration findings for this group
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

    // 5. Cross-group context
    parts.push("## Cross-group context", "");
    parts.push(
      "Other groups discovered these integrations and dependencies that may relate to",
      "your group:",
      "",
    );
    parts.push(
      DocumentationAgent.summarizeCrossGroupFindings(
        allFindings,
        topic.group.id,
      ),
    );
    parts.push("");

    // 6. How to work — tool-based exploration instructions
    parts.push("## How to work", "");
    parts.push(
      `1. **Read files using tools**: Use the file read tool, grep, or bash commands to`,
      `   read the source files. Do NOT ask me to provide file contents.`,
      `2. **Answer EVERY question — no exceptions**: Go through the exploration findings`,
      `   systematically. For EACH question in the \`questions\` array, write an answer in`,
      `   the documentation. For EACH integration's \`operationalQuestions\`, address every`,
      `   single one. Use \`webfetch\` to fetch official documentation from the`,
      `   \`officialDocsUrl\` provided in each integration discovery. Only fetch from`,
      `   official/authoritative sources (official docs sites, GitHub repos of the`,
      `   integration). If an integration has no \`officialDocsUrl\`, research the official`,
      `   docs URL yourself and fetch it. If you cannot find a definitive answer, state`,
      `   what is known and recommend where to look — but NEVER silently omit a question.`,
      `3. **Follow the template**: Structure your output according to this template:`,
      "",
    );
    parts.push(context.template);
    parts.push("");
    parts.push(
      `4. **Generate diagrams**: If the exploration findings include complexity signals`,
      `   with a \`diagramType\` field, generate the suggested Mermaid diagram type using`,
      `   the matching syntax: \`flowchart\`/\`graph\` for flowcharts, \`sequenceDiagram\``,
      `   for sequence diagrams, \`erDiagram\` for ER diagrams, C4 extension for C4`,
      `   diagrams, \`stateDiagram-v2\` for state diagrams. Always include a prose`,
      `   description before or after the diagram. Place diagrams in the "Architecture`,
      `   and Design" section. Do NOT generate diagrams for simple CRUD endpoints,`,
      `   single-file modules, or configuration-only files.`,
      `5. **Link to related pages**: Use relative paths to link to other documentation`,
      `   pages listed in the group summaries below.`,
      "",
    );

    // 7. Bidirectional TSG linking instructions (FR-005)
    const tsgTopics = context.tsgTopics ?? [];
    if (topic.level === "tsg") {
      // TSG page → link back to feature/layer pages
      parts.push("## Bidirectional linking: TSG → Feature/Layer pages", "");
      parts.push(
        `This is a **TSG page**. You MUST include a "Related Documentation" section`,
        `at the bottom that links back to the feature and layer pages whose topics`,
        `relate to this troubleshooting guide. Use relative paths from \`tsgs/\` to`,
        `\`features/\` or \`layers/\` (e.g., \`../features/user.md\`,`,
        `\`../layers/services.md\`).`,
        "",
        "Example:",
        "",
        "```markdown",
        "## Related Documentation",
        "",
        "- [User Feature](../features/user.md) — the feature that uses this database connection",
        "- [Services Layer](../layers/services.md) — service layer database patterns",
        "```",
        "",
      );

      // List feature/layer pages the TSG might reference
      const nonTsgGroups = context.allGroups.filter(
        (g) => !tsgTopics.some((t) => t.id === g.id),
      );
      if (nonTsgGroups.length > 0) {
        parts.push("**Available feature/layer pages to link back to**:", "");
        for (const group of nonTsgGroups) {
          parts.push(`- **${group.label}** (${group.id})`);
        }
        parts.push("");
      }
    } else if (tsgTopics.length > 0) {
      // Feature/layer page → link to relevant TSGs
      parts.push("## Bidirectional linking: Feature/Layer → TSG pages", "");
      parts.push(
        `You MUST include a "Troubleshooting" section near the bottom of the page`,
        `that links to relevant TSG pages. Only link to TSGs that are genuinely`,
        `related to this feature or layer. Use relative paths from \`${topic.outputPath.split("/")[0]}/\``,
        `to \`tsgs/\` (e.g., \`../tsgs/database-connectivity.md\`).`,
        "",
        "Example:",
        "",
        "```markdown",
        "## Troubleshooting",
        "",
        "- [Database Connectivity Issues](../tsgs/database-connectivity.md) — diagnosing",
        "  connection pool exhaustion and timeout errors",
        "- [Authentication Failures](../tsgs/authentication-failures.md) — JWT",
        "  validation and token refresh issues",
        "```",
        "",
        "**Available TSG pages**:",
        "",
      );
      for (const tsg of tsgTopics) {
        const symptoms =
          tsg.tsgSymptoms && tsg.tsgSymptoms.length > 0
            ? ` (symptoms: ${tsg.tsgSymptoms.join("; ")})`
            : "";
        parts.push(
          `- **${tsg.title}** → \`${tsg.outputPath}\`${symptoms}`,
        );
      }
      parts.push("");
    }

    // 8. Other documentation pages being generated
    if (context.allGroups.length > 1) {
      parts.push(
        "## Other documentation pages being generated",
        "",
      );
      for (const group of context.allGroups) {
        if (group.id !== topic.id) {
          parts.push(
            `- **${group.label}** (${group.id}): ${group.files.join(", ")}`,
          );
        }
      }
      parts.push("");
    }

    // 8. Already-completed pages
    if (context.completedPages.length > 0) {
      parts.push("## Already completed pages (for context)", "");
      for (const page of context.completedPages) {
        parts.push(`- **${page.title}** → \`${page.path}\``);
      }
      parts.push("");
    }

    // 9. Output format
    parts.push("## Output format", "");
    parts.push(
      `Respond with the complete Markdown document. Do NOT wrap in code fences.`,
      `The document should start with \`# ${topic.title}\` and follow the template structure.`,
      "",
      "Key rules:",
      "- Every question from the exploration findings MUST be answered somewhere in the",
      "  document — either inline in the relevant section or in a dedicated Q&A subsection",
      "- For each integration, address HOW to access, query, monitor, and troubleshoot —",
      "  not just that it is configured",
      "- Use webfetch results from official docs to provide authoritative answers",
      "- If the answer to a question is unknown, explicitly state that and suggest where",
      "  to investigate further",
    );

    return parts.join("\n");
  }
}
