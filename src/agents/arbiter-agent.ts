/**
 * Arbiter agent for hemline's parallel organization pass.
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
 */

import {
  promptAndWait,
  type SessionClient,
  type SessionTracker,
} from "../session.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";
import type { WorkerAssignment } from "./organization-agent.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Parameters for the arbiter prompt. */
export interface ArbiterPromptParams {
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
 * A coordinator agent that monitors worker broadcasts and issues
 * DECISION directives to resolve cross-subset issues.
 *
 * Does NOT edit files — directs workers to make all changes.
 */
export class ArbiterAgent {
  constructor(
    private client: SessionClient,
    private tracker: SessionTracker,
  ) {}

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
    params: ArbiterPromptParams,
    verbose?: (msg: string) => void,
  ): Promise<{ sessionId: string }> {
    const tag = "arbiter";

    // 1. Build prompt
    const prompt = ArbiterAgent.buildPrompt(params);
    if (verbose) {
      verbose(`[${tag}] prompt ${prompt.length.toLocaleString()} chars`);
    }

    // 2. Create session
    let createResult: Awaited<ReturnType<typeof this.client.session.create>>;
    try {
      createResult = await this.client.session.create({
        body: { title: "hemline: arbiter" },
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
        `Failed to create arbiter session: ${String(createResult.error ?? "unknown error")}`,
      );
    }

    const sessionId = createResult.data.id;
    if (verbose) {
      verbose(`[${tag}] session ${sessionId}`);
    }

    // 3. Fire the initial prompt (fire-and-forget — arbiter waits for broadcasts)
    try {
      await this.client.session.promptAsync({
        path: { id: sessionId },
        body: {
          parts: [{ type: "text" as const, text: prompt }],
          agent: "hemline-org",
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
   * have already produced their manifests and the pipeline can continue.
   */
  async wrapUp(
    sessionId: string,
    verbose?: (msg: string) => void,
  ): Promise<void> {
    const tag = "arbiter";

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
          agent: "hemline-org",
          tracker: this.tracker,
          label: "arbiter-wrapup",
        },
      );
      if (verbose) {
        const textLen = wrapUpParts
          .filter((p) => p.type === "text")
          .reduce((sum, p) => sum + (p.text?.length ?? 0), 0);
        verbose(`[${tag}] wrap-up response (${textLen} chars)`);
      }
    } catch (err: unknown) {
      // Arbiter failure is not fatal — workers already produced manifests
      if (verbose) {
        verbose(`[${tag}] ⚠ wrap-up failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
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
      `You are the **arbiter** for a parallel documentation organization pass on`,
      `**${projectName}**. There are ${totalWorkers} workers running in parallel,`,
      `each responsible for a subset of files. Your job is to coordinate them.`,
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
