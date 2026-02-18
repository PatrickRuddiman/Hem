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

    // 2. Documentation quality standards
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
      `3. **No verbatim source code**: NEVER embed source code from the project in the`,
      `   documentation. Reference source files by path (e.g., \`src/user/service.ts\`).`,
      `   The ONE exception: TSG pages may include operational commands, queries, or`,
      `   diagnostic scripts a reader would copy-paste.`,
      "",
      `4. **Google Markdown style guide**: Follow these rules:`,
      `   - ATX-style headings (\`#\` syntax), never Setext`,
      `   - Single H1 per page (the document title)`,
      `   - Informative link titles (never "click here" or "link")`,
      `   - 4-space indent for nested lists`,
      `   - Markdown over HTML (no \`<br>\`, \`<b>\`, \`<table>\` where Markdown suffices)`,
      `   - Prefer short, focused documents over monolithic pages`,
      "",
      `5. **Mermaid diagrams**: Include diagrams ONLY when complexity warrants them.`,
      `   Every diagram MUST be accompanied by a prose description explaining what it`,
      `   depicts. Use the diagram types suggested in the exploration findings.`,
      "",
      `6. **Document style guides**: If style guides or brand guidelines were found in`,
      `   the exploration findings, document them.`,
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
      `2. **Answer every question**: For each question in the exploration findings,`,
      `   research the answer. Use webfetch to look up official documentation for`,
      `   integrations. Only fetch from official/authoritative sources.`,
      `3. **Follow the template**: Structure your output according to this template:`,
      "",
    );
    parts.push(context.template);
    parts.push("");
    parts.push(
      `4. **Generate diagrams**: If the exploration findings include complexity signals,`,
      `   generate the suggested Mermaid diagram type. Always include a prose description`,
      `   before or after the diagram.`,
      `5. **Link to related pages**: Use relative paths to link to other documentation`,
      `   pages listed in the group summaries below.`,
      "",
    );

    // 7. Other documentation pages being generated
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
    );

    return parts.join("\n");
  }
}
