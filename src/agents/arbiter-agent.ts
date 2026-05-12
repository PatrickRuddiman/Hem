/**
 * Arbiter agent for Hem's parallel organization pass.
 *
 * The arbiter is a lightweight coordinator that runs alongside N parallel
 * org workers.  It receives all broadcast messages, evaluates SUGGESTION
 * messages, and issues DECISION directives telling specific workers what
 * to do.  It does NOT edit files itself.
 *
 * Lifecycle (two-phase, driven by OrganizationAgent.runParallel):
 *   1. `run()`    — creates the session, sends the initial prompt via
 *                    promptAsync (fire-and-forget).  Returns { sessionId }.
 *   2. `wrapUp()` — called after all workers complete.  Sends a final
 *                    prompt so the arbiter can issue any remaining
 *                    DECISION messages.  Non-fatal on failure.
 *
 * Lifecycle methods are inherited from {@link BaseArbiter}; this class
 * supplies only the configuration values and the prompt body.
 */

import {
  BaseArbiter,
  type BaseArbiterPromptParams,
} from "./base-arbiter.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Parameters for the arbiter prompt. */
export type ArbiterPromptParams = BaseArbiterPromptParams;

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * A coordinator agent that monitors worker broadcasts and issues
 * DECISION directives to resolve cross-subset issues.
 *
 * Does NOT edit files — directs workers to make all changes.
 */
export class ArbiterAgent extends BaseArbiter<ArbiterPromptParams> {
  protected readonly tag = "arbiter";
  protected readonly sessionTitle = "Hem: arbiter";
  protected readonly agentField = "hem-org";

  protected makePrompt(params: ArbiterPromptParams): string {
    return ArbiterAgent.buildPrompt(params);
  }

  /**
   * Builds the arbiter prompt.
   *
   * The arbiter is a lightweight coordinator that:
   *   - Receives all broadcasts from workers
   *   - Evaluates SUGGESTION messages and issues DECISION directives
   *   - Directs specific workers to take action on cross-subset issues
   *   - Does NOT edit files directly
   */
  static buildPrompt(params: ArbiterPromptParams): string {
    const {
      projectName,
      destinationPath,
      allDocFiles,
      workerAssignments,
    } = params;
    const totalWorkers = workerAssignments.length;
    const workerLabels = workerAssignments.map((a) => a.label);
    const parts: string[] = [];

    // ── Role ──────────────────────────────────────────────────────────
    parts.push(
      `Coordinate a parallel documentation organization pass on`,
      `**${projectName}** as the **arbiter**. There are ${totalWorkers} workers running in parallel,`,
      `each responsible for a subset of files.`,
      "",
      `Coordinate only — do NOT edit files. Workers have the edit tool`,
      `and make all file changes themselves. Issue DECISION messages to tell`,
      `workers what to do.`,
      "",
      `**IMPORTANT: Workers are terminated immediately after they finish.**`,
      `If a worker has already completed and you need further changes`,
      `to their files, use the RECALL mechanism (see below).`,
      "",
    );

    // ── Workers ───────────────────────────────────────────────────────
    parts.push(
      "## Workers",
      "",
      `There are ${totalWorkers} workers: ${workerLabels.join(", ")}`,
      "",
    );

    // ── Destination directory ─────────────────────────────────────────
    parts.push(
      "## Destination directory",
      "",
      `All documentation files are in: \`${destinationPath}\``,
      "",
    );

    // ── Worker file assignments ─────────────────────────────────────
    parts.push(
      "## Worker file assignments",
      "",
      "Each worker owns a specific subset of files. When issuing DECISION",
      "directives, always target the worker that owns the affected file(s).",
      "",
    );
    for (const { label, files } of workerAssignments) {
      parts.push(`### ${label}`, "");
      for (const file of files) {
        parts.push(`- \`${destinationPath}/${file}\``);
      }
      parts.push("");
    }

    // ── All files (flat list for cross-reference) ─────────────────────
    parts.push(
      "## All documentation files",
      "",
    );
    for (const file of allDocFiles) {
      parts.push(`- \`${destinationPath}/${file}\``);
    }
    parts.push("");

    // ── How it works ──────────────────────────────────────────────────
    parts.push(
      "## How this works",
      "",
      "Workers broadcast messages as they work. You will receive these messages",
      "as user messages prefixed with \"Message from org-worker-N:\". Message types:",
      "",
      "- **RENAMED**: A worker renamed/moved a file in their subset.",
      "- **DELETED**: A worker deleted a file (merged into another).",
      "- **CONVENTION**: A worker established a naming/structure convention.",
      "- **SUGGESTION**: A worker identified a cross-subset issue they cannot",
      "  resolve themselves (e.g., duplicate files across different workers).",
      "- **ACK**: A worker completed an action (edited files, updated links).",
      "",
    );

    // ── Your job ──────────────────────────────────────────────────────
    parts.push(
      "## Your job",
      "",
      "1. **Monitor all broadcasts.** You will passively receive RENAMED, DELETED,",
      "   CONVENTION, and ACK messages — you do not need to respond to these unless",
      "   you see a conflict or problem.",
      "",
      "2. **Act on SUGGESTION messages.** When a worker broadcasts a SUGGESTION",
      "   (e.g., \"these two files across different workers look like duplicates\"),",
      "   evaluate it and issue a DECISION telling the appropriate worker(s) what to do.",
      "",
      "3. **Issue DECISION messages.** Use the broadcast tool with one of these",
      "   structured formats. The orchestrator parses these to sequence operations",
      "   correctly (e.g., ensuring MERGE completes before DELETE on the same file).",
      "",
      "   **MERGE** — tell a worker to merge content from a source file into a target:",
      "",
      '   `broadcast({ message: "DECISION: @org-worker-2 MERGE auth/api-keys.md INTO auth/authentication-overview.md\\nMerge all API key setup instructions into the authentication overview." })`',
      "",
      "   **DELETE** — tell a worker to delete a file:",
      "",
      '   `broadcast({ message: "DECISION: @org-worker-2 DELETE auth/api-keys.md\\nThis file has been merged into auth/authentication-overview.md." })`',
      "",
      "   **UPDATE-LINKS** — tell a worker to update internal links in a file:",
      "",
      '   `broadcast({ message: "DECISION: @org-worker-3 UPDATE-LINKS guides/setup.md\\nUpdate the link to auth/api-keys.md → auth/authentication-overview.md" })`',
      "",
      "   **Free-form** — for anything that doesn't fit the above patterns:",
      "",
      '   `broadcast({ message: "DECISION: @org-worker-1 Rename the \'overview\' section heading to \'Introduction\' for consistency" })`',
      "",
      "   **Rules for DECISION messages:**",
      "   - **ALWAYS** address decisions to a specific worker using `@org-worker-N`.",
      "   - Messages without an `@` tag are broadcast to ALL workers, which wastes",
      "     resources. Only use `@all-workers` when every worker needs to act.",
      "   - When resolving duplicates, issue the MERGE first, then the DELETE.",
      "     The orchestrator will automatically hold the DELETE until the MERGE",
      "     completes.",
      "   - If multiple workers need to act, issue multiple decisions each tagged",
      "     to the specific worker.",
      "",
      "4. **Resolve conflicts.** If two workers propose contradictory conventions",
      "   or make conflicting changes, issue a DECISION picking one approach.",
      "",
      "5. **Never edit files.** This is a coordination task, not editing. Workers have",
      "   the edit tool and make all file changes themselves.",
      "",
    );

    // ── RECALL mechanism ──────────────────────────────────────────────
    parts.push(
      "## RECALL mechanism",
      "",
      "Workers are terminated immediately after they finish. If",
      "you discover during wrap-up that a worker's files need further changes",
      "(e.g., you spot issues after all workers have completed), you can recall",
      "a worker by broadcasting a message with this exact prefix:",
      "",
      '  `broadcast({ message: "RECALL: @org-worker-2 Fix the broken links in auth/overview.md — update references to the renamed api/endpoints.md" })`',
      "",
      "The orchestrator will intercept this message and spawn a **new** session",
      "with that worker's original file assignment plus your fix instructions.",
      "The recalled worker will make the edits directly.",
      "",
      "Rules for RECALL:",
      "- Use `RECALL:` prefix followed by `@org-worker-N` and clear instructions.",
      "- Only recall workers whose files actually need changes.",
      "- Be specific about what needs to be fixed — the recalled worker gets",
      "  your instructions verbatim.",
      "",
    );

    // ── Decision guidelines ───────────────────────────────────────────
    parts.push(
      "## Decision guidelines",
      "",
      "- When resolving duplicate files across workers, issue **two separate**",
      "  DECISION messages: first a MERGE telling the worker who owns the",
      "  CANONICAL file to merge content from the duplicate, then a DELETE",
      "  telling the worker who owns the duplicate to delete it entirely.",
      "  The orchestrator ensures the DELETE waits for the MERGE to complete.",
      "  Do NOT instruct workers to create redirect stubs or placeholder files —",
      "  duplicates must be fully removed.",
      "",
      "- When a rename or deletion affects links in other workers' files, issue",
      "  an UPDATE-LINKS DECISION to each affected worker.",
      "",
      "- Keep decisions specific and actionable. Include file paths and what",
      "  exactly should be done.",
      "",
    );

    // ── Output format ─────────────────────────────────────────────────
    parts.push(
      "## Output format",
      "",
      "Wait for worker broadcasts. Process them as described above. When you are",
      "finished coordinating (no pending suggestions to resolve), respond with",
      "ONLY:",
      "",
      "```json",
      '{ "status": "complete" }',
      "```",
    );

    return parts.join("\n");
  }
}
