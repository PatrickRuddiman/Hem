/**
 * LLM-assisted architecture overview generation agent for hemline.
 *
 * Post-processing agent that runs AFTER cross-ref and organization agents.
 * Uses an OpenCode session to generate the top-level `architecture.md`
 * document by reading all generated documentation files and exploration
 * findings.
 *
 * Architecture (v2):
 *   - The agent writes `architecture.md` directly via the edit tool.
 *   - Returns an `AgentManifest` listing files written.
 *   - Reads existing generated docs from disk for context.
 *   - Runs as the last content agent in the pipeline (after org + xref).
 */

import {
  promptAndWait,
  extractFilesWritten,
  type SessionClient,
  type SessionTracker,
} from "../session.js";
import type {
  AgentManifest,
  ExplorationFindings,
} from "../types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Group summary for architecture prompt input. */
export interface ArchGroupSummary {
  id: string;
  label: string;
  files: string[];
}

/** Parameters for the architecture overview prompt. */
export interface ArchPromptParams {
  projectName: string;
  sourceRoot: string;
  destinationPath: string;
  allFindings: ExplorationFindings[];
  allGroupSummaries: ArchGroupSummary[];
  /** Paths of all generated doc files (for reading context). */
  allDocFiles: string[];
}

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to generate the architecture overview
 * document for a project's documentation.
 *
 * Writes `architecture.md` directly via the edit tool and returns a manifest.
 */
export class ArchitectureAgent {
  constructor(
    private client: SessionClient,
    private tracker: SessionTracker,
  ) {}

  /**
   * Run the architecture overview generation pipeline.
   *
   * @param params  - All inputs needed for the architecture prompt.
   * @param verbose - Optional logging callback (writes to stderr).
   * @returns An `AgentManifest` listing the files written.
   * @throws If session creation, prompting, or response extraction fails.
   */
  async run(
    params: ArchPromptParams,
    verbose?: (msg: string) => void,
  ): Promise<AgentManifest> {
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
      { verbose, agent: "hemline-arch", tracker: this.tracker, label: "architecture" },
    );

    // 4. Extract manifest from response
    const manifest = extractFilesWritten(responseParts);

    if (verbose) {
      verbose(
        `[${tag}] Agent reported ${manifest.filesWritten.length} file(s): ${manifest.filesWritten.join(", ") || "(none)"}`,
      );
    }

    return manifest;
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Builds the architecture overview prompt from exploration findings
   * and group summaries.
   */
  static buildPrompt(params: ArchPromptParams): string {
    const {
      projectName,
      sourceRoot,
      destinationPath,
      allFindings,
      allGroupSummaries,
      allDocFiles,
    } = params;

    const parts: string[] = [];

    // 1. System-level instructions
    parts.push(
      `You are an architecture documentation agent. Your job is to generate a`,
      `comprehensive architecture overview that gives readers a mental model of the`,
      `entire system before they dive into individual feature or module pages.`,
      "",
      `**You write files directly using the edit tool.** Do NOT return Markdown content`,
      `in your response text. Instead, use the edit tool to create \`architecture.md\``,
      `in the destination directory. After writing, return a JSON manifest.`,
      "",
    );

    // 2. Where to write
    parts.push(
      "## Destination",
      "",
      `Write the architecture overview to: \`${destinationPath}/architecture.md\``,
      "",
    );

    // 3. Quality standards
    parts.push(
      "## Quality Standard: Synthesize Questions Across the System",
      "",
      `Your primary quality standard is: **the architecture overview must synthesize`,
      `operational questions from ALL exploration groups into a system-wide view,`,
      `identify cross-cutting patterns, and link to feature pages for detailed answers.**`,
      "",
      `### Synthesize operational questions across groups`,
      "",
      `- Review the questions and integrations from EVERY group's exploration findings.`,
      `- Identify system-wide patterns (shared monitoring, common databases, etc.).`,
      `- Surface these patterns in dedicated architecture sections.`,
      `- Link to specific feature pages where full answers live — do NOT duplicate.`,
      "",
      `### Address cross-cutting concerns`,
      "",
      `- Secrets rotation, monitoring, shared databases, error handling, auth, etc.`,
      "",
    );

    parts.push("## Documentation quality standards", "");
    parts.push(
      `1. **WHAT and WHY first**: Start with what the application is and why it exists.`,
      "",
      `2. **System-level Mermaid diagrams**: Always generate a system topology diagram.`,
      `   Add more diagrams based on complexity signals.`,
      "",
      `3. **No verbatim source code**: Reference files by path only.`,
      "",
      `4. **Google Markdown style guide**: ATX headings, single H1, informative links.`,
      "",
      `5. **Link to detail pages, don't duplicate**: Reference feature pages.`,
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

    // 5. Read existing generated docs for context
    if (allDocFiles.length > 0) {
      parts.push("## Generated documentation files", "");
      parts.push(
        "These documentation files have already been generated. Read them using tools",
        "to understand what content exists, then link to them from the architecture overview.",
        "",
      );
      for (const docFile of allDocFiles) {
        parts.push(`- \`${destinationPath}/${docFile}\``);
      }
      parts.push("");
    }

    // 6. Exploration findings
    parts.push("## Exploration findings", "");
    if (allFindings.length > 0) {
      parts.push(
        "The exploration phase discovered these findings across all file groups:",
        "",
      );
      parts.push(ArchitectureAgent.formatAllFindings(allFindings));
    } else {
      parts.push(
        "No exploration findings available. Use tools to read source files directly.",
        "",
      );
    }

    // 7. File groups
    parts.push("## File groups in this project", "");
    parts.push(ArchitectureAgent.formatGroupSummaries(allGroupSummaries));
    parts.push("");

    // 8. How to work
    parts.push("## How to work", "");
    parts.push(
      `1. **Read generated docs**: Use tools to read the generated documentation files`,
      `   for context about what has already been documented.`,
      `2. **Read key source files**: Use tools to read entry points and config files.`,
      `3. **Synthesize questions across groups**: Identify system-wide patterns.`,
      `4. **Generate diagrams**: Always generate a system topology Mermaid diagram.`,
      `5. **Write the file**: Use the edit tool to write \`architecture.md\`.`,
      `6. **Link to detail pages**: Use relative paths to link to generated doc pages.`,
      "",
    );

    // 9. Document structure
    parts.push("## Document structure", "");
    parts.push(
      `Follow this general structure for \`architecture.md\`:`,
      "",
      `- \`# ${projectName} — Architecture Overview\``,
      `- What is ${projectName}?`,
      `- Why does it exist?`,
      `- System Architecture (with Mermaid diagram)`,
      `- Data Flow (with diagram if applicable)`,
      `- Infrastructure`,
      `- Key Design Decisions`,
      `- Cross-Cutting Concerns`,
      `- Component Index (links to generated pages)`,
      "",
    );

    // 10. Output format — JSON manifest
    parts.push("## Output format", "");
    parts.push(
      `After writing \`architecture.md\` using the edit tool, respond with ONLY`,
      `a JSON manifest:`,
      "",
      "```json",
      `{ "filesWritten": ["architecture.md"] }`,
      "```",
      "",
      "Key rules:",
      "- Write the file using the edit tool — do NOT return Markdown in your response",
      "- The JSON manifest must be the ONLY content in your final response",
    );

    return parts.join("\n");
  }

  /**
   * Formats all exploration findings for the architecture prompt.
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
        parts.push("**Complexity signals**:");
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
          (q) => q.category === "architectural" || q.category === "operational",
        )) {
          parts.push(`- ${q.question}`);
          parts.push(`  Context: ${q.context}`);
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
      parts.push(`- **${group.label}** (${group.id})`);
      parts.push(`  Files: ${group.files.join(", ")}`);
    }
    return parts.join("\n");
  }
}
