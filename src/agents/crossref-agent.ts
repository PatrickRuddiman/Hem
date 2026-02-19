/**
 * LLM-assisted cross-reference agent for hemline.
 *
 * Post-processing agent that runs AFTER the organization agent.
 * Reads all generated documentation files and adds inter-document links
 * (cross-references) to improve navigation.
 *
 * Architecture (v2):
 *   - Reads all generated docs from disk.
 *   - Adds cross-reference links between related pages.
 *   - Returns an `AgentManifest` listing the final set of files.
 */

import {
  promptAndWait,
  extractFilesWritten,
  type SessionClient,
  type SessionTracker,
} from "../session.js";
import type { AgentManifest } from "../types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Parameters for the cross-reference agent prompt. */
export interface CrossRefPromptParams {
  /** Project name. */
  projectName: string;
  /** Absolute path to the destination directory. */
  destinationPath: string;
  /** Relative paths of all generated documentation files. */
  allDocFiles: string[];
}

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that reads all generated documentation and adds inter-document
 * cross-reference links for improved navigation.
 *
 * Edits files directly via the edit tool and returns a manifest.
 */
export class CrossRefAgent {
  constructor(
    private client: SessionClient,
    private tracker: SessionTracker,
  ) {}

  /**
   * Run the cross-reference pass over all generated documentation.
   *
   * @param params  - Cross-reference parameters including file paths.
   * @param verbose - Optional logging callback (writes to stderr).
   * @returns An `AgentManifest` listing the final set of documentation files.
   * @throws If session creation or prompting fails.
   */
  async run(
    params: CrossRefPromptParams,
    verbose?: (msg: string) => void,
  ): Promise<AgentManifest> {
    const tag = "xref-agent";

    // 1. Build prompt
    const prompt = CrossRefAgent.buildPrompt(params);
    if (verbose) {
      verbose(`[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`);
    }

    // 2. Create a new session
    let createResult: Awaited<
      ReturnType<typeof this.client.session.create>
    >;
    try {
      createResult = await this.client.session.create({
        body: { title: `hemline: cross-references` },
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
        `Failed to create session for cross-references: ${String(createResult.error ?? "unknown error")}`,
      );
    }

    const sessionId = createResult.data.id;
    if (verbose) {
      verbose(`[${tag}] Session created: ${sessionId}`);
    }

    // 3. Send prompt — use hemline-xref agent
    const responseParts = await promptAndWait(
      this.client,
      sessionId,
      [{ type: "text" as const, text: prompt }],
      { verbose, agent: "hemline-xref", tracker: this.tracker, label: "cross-references" },
    );

    // 4. Extract manifest
    const manifest = extractFilesWritten(responseParts);

    if (verbose) {
      verbose(
        `[${tag}] Agent reported ${manifest.filesWritten.length} file(s): ${manifest.filesWritten.join(", ") || "(none)"}`,
      );
    }

    return manifest;
  }

  /**
   * Builds the cross-reference prompt.
   */
  static buildPrompt(params: CrossRefPromptParams): string {
    const { projectName, destinationPath, allDocFiles } = params;
    const parts: string[] = [];

    parts.push(
      `You are a cross-reference agent. Your job is to read all generated`,
      `documentation files for **${projectName}** and add inter-document links`,
      `to improve navigation between related pages.`,
      "",
      `**You edit files directly using the edit tool.** Do NOT return Markdown content`,
      `in your response text. After making changes, return a JSON manifest.`,
      "",
    );

    parts.push(
      "## Destination directory",
      "",
      `All documentation files are in: \`${destinationPath}\``,
      "",
    );

    parts.push(
      "## Documentation files",
      "",
    );
    for (const file of allDocFiles) {
      parts.push(`- \`${destinationPath}/${file}\``);
    }
    parts.push("");

    parts.push(
      "## Your tasks",
      "",
      "Read ALL the documentation files listed above, then:",
      "",
      "1. **Add \"Related Documentation\" sections**: At the bottom of each page, add",
      "   or update a \"## Related Documentation\" section with links to related pages.",
      "   Use descriptive link text and brief descriptions.",
      "",
      "2. **Add inline cross-references**: Within the body text, add links to other",
      "   documentation pages where concepts are mentioned. For example, if a feature",
      "   page mentions the authentication system, link to the auth documentation.",
      "",
      "3. **TSG bidirectional linking**: Ensure documentation pages link to relevant",
      "   TSG pages and vice versa.",
      "",
      "4. **Use relative paths**: All links must use relative paths between files",
      "   (e.g., `../auth/overview.md` from a TSG page).",
      "",
      "5. **Don't add redundant links**: Only add links that provide genuine",
      "   navigational value. Don't link every mention of every concept.",
      "",
    );

    parts.push(
      "## Output format",
      "",
      "After making changes using the edit tool, respond with ONLY a JSON manifest",
      "listing ALL documentation files that currently exist:",
      "",
      "```json",
      `{ "filesWritten": ["auth/overview.md", "user/overview.md", "tsgs/auth-issues.md"] }`,
      "```",
      "",
      "Key rules:",
      "- Edit files using the edit tool — do NOT return Markdown in your response",
      "- The manifest must list ALL final documentation files",
      "- Paths must be relative to the destination directory",
    );

    return parts.join("\n");
  }
}
