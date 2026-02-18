/**
 * LLM-assisted architecture overview generation agent for hemline.
 *
 * Uses an OpenCode session to generate the top-level `architecture.md`
 * document from exploration findings, file group summaries, and page
 * summaries.
 *
 * The agent:
 *   1. Builds a prompt with exploration findings, quality standards,
 *      and tool-based exploration instructions.
 *   2. Sends the prompt to an OpenCode session with `agent: "hemline-arch"`.
 *   3. The LLM reads key files via tools at runtime.
 *   4. Extracts and returns the generated Markdown.
 */

import { promptAndWait, type SessionClient } from "../session.js";
import type {
  DocumentationPlan,
  DocumentationPage,
  HierarchyNode,
  ExplorationFindings,
} from "../types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Group summary for architecture prompt input. */
export interface ArchGroupSummary {
  id: string;
  label: string;
  outputPath: string;
  files: string[];
}

/** Parameters for the architecture overview prompt. */
export interface ArchPromptParams {
  projectName: string;
  sourceRoot: string;
  destinationRoot: string;
  allFindings: ExplorationFindings[];
  allGroupSummaries: ArchGroupSummary[];
  /** Generated documentation pages for component index linking. */
  pages: DocumentationPage[];
}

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
   * @param params  - All inputs needed for the architecture prompt.
   * @param verbose - Optional logging callback (writes to stderr).
   * @returns The generated Markdown content for `architecture.md`.
   * @throws If session creation, prompting, or response extraction fails.
   */
  async run(
    params: ArchPromptParams,
    verbose?: (msg: string) => void,
  ): Promise<string> {
    const tag = "arch-agent";

    // 1. Build prompt
    const prompt = ArchitectureAgent.buildPrompt(params);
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

    // 3. Send prompt and wait for response — use hemline-arch agent
    const responseParts = await promptAndWait(
      this.client,
      sessionId,
      [{ type: "text" as const, text: prompt }],
      { verbose, agent: "hemline-arch" },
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

    // Validate structural integrity: the document must contain an H1 heading
    // and should not be working notes / prompt echoes. If the LLM produced
    // internal scratchpad output instead of the actual deliverable, strip
    // the preamble and look for the real document, or reject the response.
    const sanitised = ArchitectureAgent.sanitiseResponse(content);
    if (sanitised.length === 0) {
      throw new Error(
        `Architecture agent returned working notes instead of the document. ` +
        `Re-run with --verbose to inspect the raw response.`,
      );
    }

    return sanitised;
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Builds the architecture overview prompt from exploration findings
   * and group summaries per the architecture-agent-prompt contract.
   */
  static buildPrompt(params: ArchPromptParams): string {
    const {
      projectName,
      sourceRoot,
      allFindings,
      allGroupSummaries,
      pages,
    } = params;

    const parts: string[] = [];

    // 1. System-level instructions
    parts.push(
      `You are an architecture documentation agent. Your job is to generate a`,
      `comprehensive architecture overview that gives readers a mental model of the`,
      `entire system before they dive into individual feature or module pages.`,
      "",
    );

    // 2. Quality Standard: Synthesize Questions Across the System
    parts.push(
      "## Quality Standard: Synthesize Questions Across the System",
      "",
    );
    parts.push(
      `Your primary quality standard is: **the architecture overview must synthesize`,
      `operational questions from ALL exploration groups into a system-wide view,`,
      `identify cross-cutting patterns, and link to feature pages for detailed`,
      `answers.** The architecture page is the reader's entry point — it must surface`,
      `system-wide concerns that no single feature page addresses on its own.`,
      "",
      `### Synthesize operational questions across groups`,
      "",
      `- Review the \`operationalQuestions\` and \`questions\` arrays from EVERY group's`,
      `  exploration findings.`,
      `- Identify **system-wide patterns**: e.g., "All services use Azure Application`,
      `  Insights for monitoring", "Every microservice connects to the same PostgreSQL`,
      `  cluster", "Secrets are managed centrally via AWS Secrets Manager".`,
      `- Surface these patterns in dedicated architecture sections (e.g., "Monitoring`,
      `  Strategy", "Data Layer", "Secrets Management").`,
      `- Do NOT duplicate detailed answers — link to the specific feature page where`,
      `  the full answer lives. For example: "For Application Insights query examples,`,
      `  see [Monitoring](./features/monitoring.md)."`,
      "",
      `### Address cross-cutting concerns`,
      "",
      `- For each concern that spans multiple groups, explain the SYSTEM-LEVEL approach:`,
      `  - **Secrets rotation**: How does the system handle secrets rotation across all`,
      `    services? Is there a centralized rotation policy?`,
      `  - **Monitoring and observability**: Is there a unified dashboard? How are traces`,
      `    correlated across services?`,
      `  - **Database access**: Do multiple services share a database? How are migrations`,
      `    coordinated?`,
      `  - **Error handling and resilience**: Is there a system-wide retry policy? How do`,
      `    circuit breakers work across the system?`,
      `  - **Authentication and authorization**: Is there a shared auth provider? How do`,
      `    services validate tokens?`,
      "",
      `### Link to detail pages, don't duplicate`,
      "",
      `- For every component or integration mentioned, link to the feature page that`,
      `  contains the detailed answer. The architecture page provides the OVERVIEW;`,
      `  feature pages provide the DEPTH.`,
      `- Use relative paths: e.g., \`[Authentication](./features/auth.md)\``,
      `- If a question is best answered in a feature page, say so explicitly:`,
      `  "For credential rotation procedures, see [Secrets Management](./features/secrets.md)."`,
      "",
    );

    // 3. Documentation quality standards
    parts.push("## Documentation quality standards", "");
    parts.push("Follow these rules:", "");
    parts.push(
      `1. **Answer the questions the code asks**: Synthesize operational, conceptual,`,
      `   architectural, and troubleshooting questions from all exploration groups into`,
      `   the architecture overview. Identify system-wide patterns and cross-cutting`,
      `   concerns. Link to feature pages for detailed answers — do not duplicate content.`,
      "",
      `2. **WHAT and WHY first**: The overview page must start by explaining WHAT the`,
      `   application is and WHY it exists — in terms a non-technical stakeholder can`,
      `   understand.`,
      "",
      `3. **System-level diagrams (Mermaid)**: Generate Mermaid diagrams following these rules:`,
      ``,
      `   **Always generate** a system topology diagram showing service interactions`,
      `   using Mermaid \`flowchart\` or \`graph\` syntax.`,
      ``,
      `   **Generate additional diagrams** based on \`ComplexitySignal\` data in the`,
      `   exploration findings:`,
      `   - **ER diagrams** for database schemas with 5+ tables — use \`erDiagram\` syntax`,
      `   - **Sequence diagrams** for interactions involving 3+ services — use \`sequenceDiagram\` syntax`,
      `   - **Flowcharts** for data flows and infrastructure — use \`flowchart\` syntax`,
      `   - **C4 diagrams** for system context when complexity warrants — use C4 Mermaid extension`,
      ``,
      `   **Every diagram** MUST be accompanied by a prose description explaining what`,
      `   it depicts — never include a bare diagram without explanation.`,
      ``,
      `   **Syntax**: Use Mermaid syntax inside fenced code blocks with the \`\`\`mermaid\`\`\``,
      `   language tag. Each diagram block must start with \`\`\`\`mermaid\`\` on its own line`,
      `   and end with \`\`\`\`\`\` on its own line.`,
      ``,
      `   **Never generate** forced or empty diagrams for simple systems. Only generate`,
      `   additional diagrams when \`ComplexitySignal\` data in the exploration findings`,
      `   supports it. The mandatory system topology diagram is the sole exception.`,
      "",
      `4. **No verbatim source code (FR-006)**: Follow these rules strictly:`,
      `   - You MUST NOT embed verbatim project source code in the architecture overview.`,
      `     Do NOT copy code from \`src/\` or equivalent directories into fenced code blocks.`,
      `   - All source references MUST be file path links only. Use formats like`,
      `     \`See [src/orchestrator.ts](src/orchestrator.ts)\` or`,
      `     \`Defined in src/orchestrator.ts:42\`.`,
      `   - Mermaid diagrams ARE permitted — they are generated documentation artifacts,`,
      `     not copied source code.`,
      `   - If you need to illustrate a concept, describe the pattern in prose rather`,
      `     than copying code. For example, instead of pasting a function body, write:`,
      `     "The orchestration logic in \`src/orchestrator.ts:55\` uses a parallel`,
      `     execution strategy with configurable concurrency limits."`,
      "",
      `5. **Google Markdown style guide**: Follow these rules:`,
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
      `6. **Readable structure**: The architecture overview should be scannable.`,
      `   Use clear headings for each architectural concern.`,
      "",
    );

    // 4. Task description
    parts.push("## Your task", "");
    parts.push(
      `Generate the architecture overview for **${projectName}**.`,
      "",
      `**Source root**: ${sourceRoot}`,
      "",
    );

    // 5. Exploration findings
    parts.push("## Exploration findings", "");
    if (allFindings.length > 0) {
      parts.push(
        "The exploration phase discovered these findings across all file groups:",
        "",
      );
      parts.push(ArchitectureAgent.formatAllFindings(allFindings));
    } else {
      parts.push(
        "No exploration findings available. Use tools to read and analyze the source files directly.",
        "",
      );
    }

    // 6. File groups in this project
    parts.push("## File groups in this project", "");
    parts.push(ArchitectureAgent.formatGroupSummaries(allGroupSummaries));
    parts.push("");

    // 7. Generated page summaries (for component index linking)
    const successfulPages = pages.filter(
      (p) => p.status !== "failed" && p.content.length > 0,
    );
    if (successfulPages.length > 0) {
      parts.push("## Generated documentation pages", "");
      for (const page of successfulPages) {
        const summary = page.content.slice(0, 200).replace(/\n/g, " ");
        parts.push(
          `- **${page.title}** (\`${page.outputPath}\`): ${summary}...`,
        );
      }
      parts.push("");
    }

    // 8. How to work — tool-based exploration instructions
    parts.push("## How to work", "");
    parts.push(
      `1. **Read key files**: Use tools to read entry points, configuration files, and`,
      `   any infrastructure-as-code files. Focus on understanding the system's`,
      `   boundaries and connections.`,
      "",
      `2. **Synthesize questions across groups**: Review ALL operational and architectural`,
      `   questions from every group's exploration findings. Identify system-wide patterns`,
      `   — e.g., shared monitoring platforms, common database clusters, centralized`,
      `   secrets management. Surface cross-cutting concerns that no single feature page`,
      `   addresses alone.`,
      "",
      `3. **Generate diagrams**: Always generate a system-level service topology`,
      `   diagram using Mermaid \`flowchart\` or \`graph\` syntax — even if no specific`,
      `   complexity signal was raised. Then generate additional diagrams for each`,
      `   \`ComplexitySignal\` in the exploration findings: use \`erDiagram\` for database`,
      `   schemas (5+ tables), \`sequenceDiagram\` for multi-service interactions (3+`,
      `   services), \`flowchart\` for data flows. Do NOT generate forced or empty`,
      `   diagrams for simple systems without supporting \`ComplexitySignal\` data.`,
      "",
      `4. **Link to detail pages**: For each component or module mentioned, link to`,
      `   the relevant documentation page using relative paths. Do NOT duplicate detailed`,
      `   answers from feature pages — instead, provide the system-level context and link`,
      `   to the feature page for the full answer.`,
      "",
      `5. **Address cross-cutting concerns**: For concerns that span multiple services`,
      `   (secrets rotation, monitoring strategy, shared databases, authentication),`,
      `   explain the system-wide approach and link to relevant feature pages for details.`,
      "",
    );

    // 9. Document structure
    parts.push("## Document structure", "");
    parts.push(
      "Follow this structure:",
      "",
      `\`\`\`markdown`,
      `# ${projectName} — Architecture Overview`,
      "",
      `## What is ${projectName}?`,
      `(WHAT the application is, in one paragraph, accessible to non-technical readers)`,
      "",
      `## Why does it exist?`,
      `(WHY this application was built — the problem it solves)`,
      "",
      `## System Architecture`,
      `(High-level description of the overall architecture)`,
      "",
      "```mermaid",
      `(System topology diagram)`,
      "```",
      "",
      `(Prose explanation of the diagram)`,
      "",
      `## Data Flow`,
      `(How data moves through the system)`,
      "",
      "```mermaid",
      `(Data flow diagram — if applicable)`,
      "```",
      "",
      `(Prose explanation)`,
      "",
      `## Infrastructure`,
      `(Cloud resources, databases, external services)`,
      "",
      "```mermaid",
      `(Infrastructure diagram — if applicable)`,
      "```",
      "",
      `(Prose explanation)`,
      "",
      `## Key Design Decisions`,
      `(Major architectural choices and their rationale)`,
      "",
      `## Cross-Cutting Concerns`,
      `(System-wide patterns: monitoring strategy, secrets management, shared databases,`,
      `authentication approach. Link to feature pages for details.)`,
      "",
      `## Component Index`,
      `(Table or list linking to each feature/module documentation page)`,
      `\`\`\``,
      "",
    );

    // 10. Output format
    parts.push("## Output format", "");
    parts.push(
      `Respond with the complete Markdown document. Do NOT wrap in code fences.`,
      `Start with \`# ${projectName} — Architecture Overview\`.`,
      "",
      `Key rules:`,
      `- Synthesize operational questions from ALL groups — identify system-wide patterns`,
      `- Address cross-cutting concerns (secrets rotation, monitoring, shared databases)`,
      `- Link to feature pages for detailed answers — do NOT duplicate content`,
      `- Every Mermaid diagram MUST have an accompanying prose description`,
    );

    return parts.join("\n");
  }

  /**
   * Formats all exploration findings for the architecture prompt.
   * Synthesizes a cross-group view of integrations, complexity signals,
   * and dependencies.
   */
  static formatAllFindings(allFindings: ExplorationFindings[]): string {
    const parts: string[] = [];

    for (const findings of allFindings) {
      parts.push(`### Group: ${findings.groupId}`);
      parts.push("");
      parts.push(`**Summary**: ${findings.summary}`);
      parts.push("");

      if (findings.integrations.length > 0) {
        parts.push("**Integrations**:");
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

      if (findings.crossGroupDependencies.length > 0) {
        parts.push(
          `**Cross-group dependencies**: ${findings.crossGroupDependencies.join(", ")}`,
        );
        parts.push("");
      }

      if (findings.questions.length > 0) {
        parts.push("**Architectural questions**:");
        for (const q of findings.questions.filter(
          (q) => q.category === "architectural",
        )) {
          parts.push(`- ${q.question}`);
          parts.push(`  Context: ${q.context}`);
        }
        // Also include operational questions for infrastructure awareness
        for (const q of findings.questions.filter(
          (q) => q.category === "operational",
        )) {
          parts.push(`- ${q.question}`);
          parts.push(`  Context: ${q.context}`);
        }
        parts.push("");
      }

      if (findings.styleGuides.length > 0) {
        parts.push("**Style guides**:");
        for (const sg of findings.styleGuides) {
          parts.push(`- **${sg.name}** (${sg.type}) — ${sg.filePath}`);
        }
        parts.push("");
      }
    }

    return parts.join("\n");
  }

  /**
   * Formats file group summaries as a list for the prompt.
   */
  static formatGroupSummaries(groups: ArchGroupSummary[]): string {
    if (groups.length === 0) return "No file groups defined.";

    const parts: string[] = [];
    for (const group of groups) {
      parts.push(
        `- **${group.label}** (${group.id}) → \`${group.outputPath}\``,
      );
      parts.push(`  Files: ${group.files.join(", ")}`);
    }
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
   * Sanitises the LLM response to extract the actual architecture document.
   *
   * Some models produce "working notes" or preamble text before writing the
   * real document. This method detects that pattern and strips the preamble,
   * returning only the content from the first Markdown H1 heading onward.
   *
   * If no H1 heading is found at all, the full content is returned as-is
   * (some models may use H2 as the top-level heading).
   *
   * Returns an empty string if the content appears to be exclusively
   * working notes with no actual document content, or if the response
   * contains no Markdown headings at all (indicating an LLM meta-summary
   * rather than a real document).
   */
  static sanitiseResponse(raw: string): string {
    // Detect working-notes patterns: responses that contain task metadata
    // like "## Goal", "## Instructions", "## Accomplished" without any H1.
    const workingNoteMarkers = [
      /^## Goal\b/m,
      /^## Instructions\b/m,
      /^## Accomplished\b/m,
      /NOT YET DONE/,
    ];

    const hasH1 = /^# .+/m.test(raw);

    if (hasH1) {
      // Strip any preamble before the first H1 heading.
      const h1Index = raw.search(/^# .+/m);
      if (h1Index > 0) {
        return raw.slice(h1Index).trim();
      }
      return raw.trim();
    }

    // No H1 found — check if this is working notes.
    const matchedMarkers = workingNoteMarkers.filter((re) => re.test(raw));
    if (matchedMarkers.length >= 2) {
      // This looks like working notes, not an actual document.
      return "";
    }

    // No H1 but also not obviously working notes — check for any headings.
    // A valid architecture document must contain at least one Markdown heading
    // (H2 or deeper). If none exist, the LLM likely returned a meta-summary
    // like "The architecture overview is complete…" instead of a real document.
    const hasAnyHeading = /^#{1,6} .+/m.test(raw);
    if (!hasAnyHeading) {
      return "";
    }

    return raw.trim();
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
