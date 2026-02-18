/**
 * LLM-assisted documentation merge agent for hemline.
 *
 * Compares existing documentation in the destination directory with
 * newly generated documentation and produces merge decisions that
 * preserve accurate existing content while updating stale content
 * and adding new sections.
 *
 * TODO(T032): Phase 09 will replace this stub with the full MergeAgent
 * implementation including session lifecycle, tool-based source
 * verification, and complete merge decision pipeline.
 *
 * The agent:
 *   1. Builds a prompt with existing and generated documentation,
 *      merge principles, and Google style guide reformatting rules.
 *   2. Sends the prompt to an OpenCode session with `agent: "hemline-merge"`.
 *   3. The LLM reads source files via tools to verify accuracy.
 *   4. Extracts and returns the merge decision as JSON.
 */

import { promptAndWait, type SessionClient } from "../session.js";
import type { MergeDecision } from "../types.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Parameters for the merge agent prompt. */
export interface MergePromptParams {
  /** Path to the existing documentation file. */
  existingDocPath: string;
  /** Content of the existing documentation file. */
  existingContent: string;
  /** Newly generated documentation content. */
  generatedContent: string;
  /** Relative output path. */
  outputPath: string;
  /** Absolute path to the source root (for verifying code references). */
  sourceRoot: string;
}

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to merge existing documentation with
 * newly generated documentation for a project.
 *
 * TODO(T032): This is a minimal stub. The full implementation in
 * Phase 09 will add session lifecycle management, proper error
 * handling, and JSON response parsing/validation.
 */
export class MergeAgent {
  constructor(private client: SessionClient) {}

  /**
   * Run the merge decision pipeline.
   *
   * TODO(T032): Implement full pipeline — session creation, prompt
   * dispatch, response extraction, and JSON parsing into MergeDecision.
   *
   * @param params  - All inputs needed for the merge prompt.
   * @param verbose - Optional logging callback (writes to stderr).
   * @returns The merge decision for this documentation page.
   * @throws If session creation, prompting, or response extraction fails.
   */
  async run(
    params: MergePromptParams,
    verbose?: (msg: string) => void,
  ): Promise<MergeDecision> {
    const tag = "merge-agent";

    // 1. Build prompt
    const prompt = MergeAgent.buildPrompt(params);
    if (verbose) {
      verbose(`[${tag}] Prompt: ${prompt.length.toLocaleString()} chars`);
    }

    // 2. Create a new session
    let createResult: Awaited<
      ReturnType<typeof this.client.session.create>
    >;
    try {
      createResult = await this.client.session.create({
        body: { title: `hemline: merge ${params.outputPath}` },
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
        `Failed to create session for merge ${params.outputPath}: ${String(createResult.error ?? "unknown error")}`,
      );
    }

    const sessionId = createResult.data.id;
    if (verbose) {
      verbose(`[${tag}] Session created: ${sessionId}`);
    }

    // 3. Send prompt and wait for response — use hemline-merge agent
    const responseParts = await promptAndWait(
      this.client,
      sessionId,
      [{ type: "text" as const, text: prompt }],
      { verbose, agent: "hemline-merge" },
    );

    // 4. Extract JSON from response
    const decision = MergeAgent.extractDecision(responseParts);

    if (verbose) {
      verbose(
        `[${tag}] Decision: action=${decision.action}, rationale=${decision.rationale.slice(0, 100)}...`,
      );
    }

    return decision;
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Builds the merge prompt from existing and generated documentation
   * per the merge-agent-prompt contract.
   *
   * Includes Google Markdown style guide reformatting rules as merge
   * principle #4 (per FR-010 / User Story 5).
   */
  static buildPrompt(params: MergePromptParams): string {
    const {
      existingContent,
      generatedContent,
      outputPath,
      sourceRoot,
    } = params;

    const parts: string[] = [];

    // 1. System-level instructions
    parts.push(
      `You are a documentation merge agent. Your job is to compare existing`,
      `documentation with newly generated documentation and decide how to merge them.`,
      "",
    );

    // 2. Merge principles (including Google style guide as #4)
    parts.push("## Merge principles", "");
    parts.push(
      `1. **Preserve institutional knowledge**: Existing documentation may contain`,
      `   human-written insights, context, or decisions that the code alone cannot`,
      `   reveal. Preserve these when they are accurate.`,
      "",
      `2. **Codebase is source of truth**: When existing documentation contradicts the`,
      `   current codebase, favor the codebase. Update the documentation to reflect`,
      `   reality.`,
      "",
      `3. **Additive merging**: Prefer adding new sections to fill gaps rather than`,
      `   replacing entire documents. The goal is enhancement, not replacement.`,
      "",
      `4. **Style consistency (Google Markdown style guide)**: If existing content is`,
      `   accurate but formatted differently from the Google Markdown style guide,`,
      `   reformat it to match. Apply these reformatting rules:`,
      `   - Convert any Setext headings to ATX-style (\`#\` syntax)`,
      `   - Ensure single H1 per document (the document title)`,
      `   - Replace "click here" links with informative titles (e.g.,`,
      `     \`[Database configuration](features/database.md)\` not`,
      `     \`[click here](features/database.md)\`)`,
      `   - Normalize list indentation to 4-space`,
      `   - Replace HTML with Markdown equivalents (no \`<br>\`, \`<b>\`,`,
      `     \`<table>\` etc. where Markdown suffices)`,
      `   - Document layout: title → introduction → body. Add a table of contents`,
      `     for documents with 4+ sections`,
      `   - Prefer short, focused documents over monolithic pages`,
      `   - Add blank line before and after headings, lists, and code blocks`,
      "",
      `5. **Deprecation handling**: If existing docs describe features that no longer`,
      `   exist in the codebase, either mark them as deprecated with a clear notice`,
      `   or recommend removal.`,
      "",
    );

    // 3. Your task
    parts.push("## Your task", "");
    parts.push(
      `Compare the existing documentation with the newly generated version and produce`,
      `a merge decision.`,
      "",
      `**Output path**: ${outputPath}`,
      "",
      `**Source root**: ${sourceRoot}`,
      "",
    );

    // 4. Existing documentation
    parts.push("### Existing documentation", "");
    parts.push(existingContent, "");

    // 5. Newly generated documentation
    parts.push("### Newly generated documentation", "");
    parts.push(generatedContent, "");

    // 6. How to decide
    parts.push("## How to decide", "");
    parts.push(
      `Use the source code to verify claims in both documents. Read relevant source`,
      `files using your tools.`,
      "",
      `**Decision matrix**:`,
      "",
      `- **use-generated**: The existing document is empty, entirely stale, or the`,
      `  generated version is strictly superior. Use the generated version as-is.`,
      `- **preserve-existing**: The existing document is accurate, complete, and`,
      `  well-formatted. Keep it, possibly with minor style reformatting.`,
      `- **merge**: Both documents have valuable content. Combine them: keep accurate`,
      `  existing sections, update stale sections with generated content, add new`,
      `  sections from the generated version.`,
      `- **mark-deprecated**: The existing document describes a feature that no longer`,
      `  exists in code. Add a deprecation notice at the top.`,
      `- **remove**: The existing document is entirely about a removed feature and has`,
      `  no historical value. Recommend deletion.`,
      "",
    );

    // 7. Output format
    parts.push("## Output format", "");
    parts.push(
      `Respond with a single JSON object conforming to the MergeDecision schema.`,
      `Do NOT wrap in markdown code fences. Return raw JSON only.`,
      "",
      `When action is "merge", the \`mergedContent\` field MUST contain the complete`,
      `final merged document, ready to write to disk.`,
      "",
      `When action is "preserve-existing" or "use-generated", the \`mergedContent\``,
      `field should be undefined.`,
      "",
      `Always provide a clear \`rationale\` explaining your decision.`,
      `List all \`preservedSections\`, \`updatedSections\`, and \`addedSections\` by heading.`,
    );

    return parts.join("\n");
  }

  /**
   * Extracts a MergeDecision from an OpenCode session response.
   *
   * Parses the JSON from the text parts of the response, stripping
   * any wrapping code fences if the LLM returned JSON inside a
   * fenced block.
   */
  static extractDecision(
    parts: Array<{ type: string; text?: string }>,
  ): MergeDecision {
    const textParts = parts.filter(
      (p): p is { type: "text"; text: string } =>
        p.type === "text" && typeof p.text === "string",
    );

    let content = textParts.map((p) => p.text).join("\n").trim();

    // Strip wrapping ```json ... ``` fences if present
    const fencePattern = /^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/;
    const match = content.match(fencePattern);
    if (match) {
      content = match[1]!;
    }

    if (content.length === 0) {
      throw new Error(
        "Empty response received from merge agent. The model did not generate any content.",
      );
    }

    try {
      const decision = JSON.parse(content) as MergeDecision;

      // Validate required fields
      if (!decision.outputPath) {
        throw new Error("Missing required field: outputPath");
      }
      if (!decision.action) {
        throw new Error("Missing required field: action");
      }
      if (!decision.rationale) {
        throw new Error("Missing required field: rationale");
      }

      return decision;
    } catch (err: unknown) {
      if (err instanceof SyntaxError) {
        throw new Error(
          `Failed to parse merge decision as JSON: ${err.message}. Response was: ${content.slice(0, 200)}`,
        );
      }
      throw err;
    }
  }
}
