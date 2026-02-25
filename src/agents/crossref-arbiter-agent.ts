/**
 * Arbiter agent for Hem's parallel cross-reference pass.
 *
 * The cross-ref arbiter is a lightweight coordinator that runs alongside N
 * parallel cross-ref workers.  It receives all broadcast messages, evaluates
 * SUGGESTION messages, and issues DECISION directives telling specific
 * workers what to do for link consistency.  It does NOT edit files itself.
 *
 * Lifecycle (two-phase, driven by CrossRefAgent.runParallel):
 *   1. `run()`    — creates the session, sends the initial prompt via
 *                    promptAsync (fire-and-forget).  Returns { sessionId }.
 *   2. `wrapUp()` — called after all workers complete.  Sends a final
 *                    prompt so the arbiter can issue any remaining
 *                    DECISION messages.  Non-fatal on failure.
 */

import {
  promptAndWait,
  type SessionClient,
  type SessionTracker,
} from "../session.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";
import { BaseAgent } from "./base-agent.js";
import type { WorkerAssignment } from "./organization-agent.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Parameters for the cross-ref arbiter prompt. */
export interface CrossRefArbiterPromptParams {
  /** Project name. */
  projectName: string;
  /** Absolute path to the destination directory. */
  destinationPath: string;
  /** ALL documentation files (for full awareness). */
  allDocFiles: string[];
  /** Worker assignments mapping each worker label to its owned files. */
  workerAssignments: WorkerAssignment[];
}

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * A coordinator agent that monitors cross-ref worker broadcasts and issues
 * DECISION directives to resolve cross-worker link consistency issues.
 *
 * Does NOT edit files — directs workers to make all changes.
 */
export class CrossRefArbiterAgent extends BaseAgent {
  constructor(client: SessionClient, tracker: SessionTracker) {
    super(client, tracker);
  }

  /**
   * Create the arbiter session and send the initial prompt.
   *
   * The initial prompt is sent via `promptAsync` (fire-and-forget) because
   * the arbiter sits idle until it receives broadcasts from workers.
   *
   * @returns The session ID so the caller can register it in the SSE
   *          relay map and later call `wrapUp()`.
   * @throws {AuthExpiredError} If session creation or the initial prompt
   *         fails due to authentication expiry.
   */
  async run(
    params: CrossRefArbiterPromptParams,
    verbose?: (msg: string) => void,
  ): Promise<{ sessionId: string }> {
    const tag = "xref-arbiter";

    // 1. Build prompt
    const prompt = CrossRefArbiterAgent.buildPrompt(params);
    if (verbose) {
      verbose(`[${tag}] prompt ${prompt.length.toLocaleString()} chars`);
    }

    // 2. Create session
    const sessionId = await this.createSession("Hem: xref-arbiter");
    if (verbose) {
      verbose(`[${tag}] session ${sessionId}`);
    }

    // 3. Fire the initial prompt (fire-and-forget — arbiter waits for broadcasts)
    try {
      await this.client.session.promptAsync({
        path: { id: sessionId },
        body: {
          parts: [{ type: "text" as const, text: prompt }],
          agent: "hem-xref",
        },
      });
    } catch (err: unknown) {
      if (isAuthExpired(err)) {
        throw new AuthExpiredError("the configured provider", err);
      }
      throw err;
    }

    if (verbose) {
      verbose(`[${tag}] initial prompt sent (listening for broadcasts)`);
    }

    return { sessionId };
  }

  /**
   * Send the wrap-up prompt after all workers have completed.
   *
   * Asks the arbiter to issue any remaining DECISION messages and then
   * output its final `{ "status": "complete" }` response.
   *
   * This is intentionally **non-fatal** — if the arbiter fails, workers
   * have already made their edits and the pipeline can continue.
   */
  async wrapUp(
    sessionId: string,
    verbose?: (msg: string) => void,
  ): Promise<void> {
    const tag = "xref-arbiter";

    if (verbose) {
      verbose(`[${tag}] all workers done, sending wrap-up prompt`);
    }

    try {
      const wrapUpParts = await promptAndWait(
        this.client,
        sessionId,
        [{
          type: "text" as const,
          text: "All workers have completed their tasks. If you have any remaining " +
            "DECISION messages to issue, broadcast them now. Otherwise, output your " +
            'final `{ "status": "complete" }` response.',
        }],
        {
          verbose,
          agent: "hem-xref",
          tracker: this.tracker,
          label: "xref-arbiter-wrapup",
        },
      );
      if (verbose) {
        const textLen = wrapUpParts
          .filter((p) => p.type === "text")
          .reduce((sum, p) => sum + (p.text?.length ?? 0), 0);
        verbose(`[${tag}] wrap-up response (${textLen} chars)`);
      }
    } catch (err: unknown) {
      // Arbiter failure is not fatal — workers already made their edits
      if (verbose) {
        verbose(`[${tag}] ⚠ wrap-up failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /**
   * Builds the cross-ref arbiter prompt.
   *
   * The arbiter is a lightweight coordinator that:
   *   - Receives all broadcasts from cross-ref workers
   *   - Evaluates SUGGESTION messages and issues DECISION directives
   *   - Directs specific workers to add/update reciprocal links
   *   - Does NOT edit files directly
   */
  static buildPrompt(params: CrossRefArbiterPromptParams): string {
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
      `You are the **arbiter** for a parallel cross-reference pass on`,
      `**${projectName}**. There are ${totalWorkers} workers running in parallel,`,
      `each responsible for adding cross-reference links to a subset of`,
      `documentation files. Your job is to coordinate them for link consistency.`,
      "",
      `You are a coordinator — you do NOT edit files. Workers have the edit tool`,
      `and make all file changes themselves. You issue DECISION messages to tell`,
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
      "as user messages prefixed with \"Message from xref-worker-N:\". Message types:",
      "",
      "- **LINK-ADDED**: A worker added a cross-reference link to one of their files.",
      "- **SUGGESTION**: A worker identified a cross-worker link consistency issue",
      "  they cannot resolve themselves (e.g., a reciprocal link is needed in",
      "  another worker's file).",
      "- **ACK**: A worker completed an action (added/updated links as requested).",
      "",
    );

    // ── Your job ──────────────────────────────────────────────────────
    parts.push(
      "## Your job",
      "",
      "1. **Monitor all broadcasts.** You will passively receive LINK-ADDED",
      "   and ACK messages — you do not need to respond to these unless",
      "   you see a link consistency issue.",
      "",
      "2. **Act on SUGGESTION messages.** When a worker broadcasts a SUGGESTION",
      "   (e.g., \"file X links to file Y but file Y does not link back\"),",
      "   evaluate it and issue a DECISION telling the appropriate worker(s)",
      "   what to do.",
      "",
      "3. **Issue DECISION messages.** Use the broadcast tool with one of these",
      "   structured formats, always addressed to a specific worker:",
      "",
      "   **ADD-LINK** — tell a worker to add a reciprocal cross-reference link:",
      "",
      '   `broadcast({ message: "DECISION: @xref-worker-2 ADD-LINK auth/overview.md → api/endpoints.md\\nAdd a link to api/endpoints.md in the Related Documentation section." })`',
      "",
      "   **UPDATE-LINK** — tell a worker to update a cross-reference link:",
      "",
      '   `broadcast({ message: "DECISION: @xref-worker-2 UPDATE-LINK auth/overview.md\\nUpdate the link text for api/endpoints.md to be more descriptive." })`',
      "",
      "   **Free-form** — for anything that doesn't fit the above patterns:",
      "",
      '   `broadcast({ message: "DECISION: @xref-worker-1 Review the Related Documentation section in auth/overview.md for completeness." })`',
      "",
      "   **Rules for DECISION messages:**",
      "   - **ALWAYS** address decisions to a specific worker using `@xref-worker-N`.",
      "   - Messages without an `@` tag are broadcast to ALL workers, which wastes",
      "     resources. Only use `@all-workers` when every worker needs to act.",
      "   - If multiple workers need to act, issue multiple decisions each tagged",
      "     to the specific worker.",
      "",
      "4. **Resolve conflicts.** If two workers propose contradictory link structures",
      "   or make conflicting changes, issue a DECISION picking one approach.",
      "",
      "5. **Never edit files.** You are a coordinator, not an editor. Workers have",
      "   the edit tool and make all file changes themselves.",
      "",
    );

    // ── RECALL mechanism ──────────────────────────────────────────────
    parts.push(
      "## RECALL mechanism",
      "",
      "Workers are terminated immediately after they finish. If",
      "you discover during wrap-up that a worker's files need further changes",
      "(e.g., you spot link consistency issues after all workers have completed),",
      "you can recall a worker by broadcasting a message with this exact prefix:",
      "",
      '  `broadcast({ message: "RECALL: @xref-worker-2 Add a reciprocal link in auth/overview.md pointing back to api/endpoints.md" })`',
      "",
      "The orchestrator will intercept this message and spawn a **new** session",
      "with that worker's original file assignment plus your fix instructions.",
      "The recalled worker will make the edits directly.",
      "",
      "Rules for RECALL:",
      "- Use `RECALL:` prefix followed by `@xref-worker-N` and clear instructions.",
      "- Only recall workers whose files actually need changes.",
      "- Be specific about what needs to be fixed — the recalled worker gets",
      "  your instructions verbatim.",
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
