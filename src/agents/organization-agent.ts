/**
 * LLM-assisted organization agent for hemline.
 *
 * Post-processing agent that runs AFTER all doc agents complete.
 * Reviews all written documentation files, restructures/renames/deduplicates
 * for consistency.
 *
 * Architecture (v2):
 *   - Absorbs the old DeduplicationAgent's responsibility.
 *   - Reads all generated docs from disk.
 *   - Renames, moves, merges, or deletes files as needed.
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

/** Parameters for the organization agent prompt. */
export interface OrgPromptParams {
  /** Project name. */
  projectName: string;
  /** Absolute path to the destination directory. */
  destinationPath: string;
  /** Relative paths of all generated documentation files. */
  allDocFiles: string[];
}

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that reviews all generated documentation and restructures
 * for consistency — deduplicating, renaming, and reorganizing files.
 *
 * Writes/edits files directly via the edit tool and returns a manifest.
 */
export class OrganizationAgent {
  constructor(
    private client: SessionClient,
    private tracker: SessionTracker,
  ) {}

  /**
   * Run the organization pass over all generated documentation.
   *
   * @param params  - Organization parameters including file paths.
   * @param verbose - Optional logging callback (writes to stderr).
   * @returns An `AgentManifest` listing the final set of documentation files.
   * @throws If session creation or prompting fails.
   */
  async run(
    params: OrgPromptParams,
    verbose?: (msg: string) => void,
  ): Promise<AgentManifest> {
    const tag = "org-agent";

    // 1. Build prompt
    const prompt = OrganizationAgent.buildPrompt(params);
    if (verbose) {
      verbose(`[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`);
    }

    // 2. Create a new session
    let createResult: Awaited<
      ReturnType<typeof this.client.session.create>
    >;
    try {
      createResult = await this.client.session.create({
        body: { title: `hemline: organization` },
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
        `Failed to create session for organization: ${String(createResult.error ?? "unknown error")}`,
      );
    }

    const sessionId = createResult.data.id;
    if (verbose) {
      verbose(`[${tag}] Session created: ${sessionId}`);
    }

    // 3. Send prompt — use hemline-org agent
    const responseParts = await promptAndWait(
      this.client,
      sessionId,
      [{ type: "text" as const, text: prompt }],
      { verbose, agent: "hemline-org", tracker: this.tracker, label: "organization" },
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
   * Builds the organization prompt.
   */
  static buildPrompt(params: OrgPromptParams): string {
    const { projectName, destinationPath, allDocFiles } = params;
    const parts: string[] = [];

    parts.push(
      `You are a documentation organization agent. Your job is to review all`,
      `generated documentation files for **${projectName}** and ensure they are`,
      `well-organized, consistent, and free of duplication.`,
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
      "## Documentation files to review",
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
      "1. **Deduplicate**: If multiple files cover the same topic, merge them into a",
      "   single canonical file. Delete or replace duplicates with redirect notes.",
      "",
      "2. **Consistent naming**: Ensure all filenames use kebab-case and are descriptive.",
      "   Rename files if needed (create new file, delete old).",
      "",
      "3. **Consistent structure**: Ensure all pages follow a consistent heading hierarchy",
      "   and section ordering (Overview, Architecture, Key Concepts, etc.).",
      "",
      "4. **Directory organization**: Ensure the directory structure is consistent",
      "   and logical. The doc agents chose their own structure — preserve it if it",
      "   makes sense, or reorganize for clarity. The ONLY hard rule: troubleshooting",
      "   guides MUST remain in the `tsgs/` subdirectory.",
      "",
      "5. **Fix broken links**: If you rename or move files, update all internal links",
      "   in other documents to point to the new locations.",
      "",
      "If the documentation is already well-organized, make no changes.",
      "",
    );

    parts.push(
      "## Output format",
      "",
      "After making any changes using the edit tool, respond with ONLY a JSON manifest",
      "listing ALL documentation files that currently exist (the final set, not just",
      "what you changed):",
      "",
      "```json",
      `{ "filesWritten": ["auth/overview.md", "user/overview.md", "tsgs/common-errors.md"] }`,
      "```",
      "",
      "Key rules:",
      "- Edit files using the edit tool — do NOT return Markdown in your response",
      "- The manifest must list ALL final documentation files (not just changed ones)",
      "- Paths must be relative to the destination directory",
    );

    return parts.join("\n");
  }
}
