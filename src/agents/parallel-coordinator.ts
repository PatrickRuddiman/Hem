/**
 * parallel-coordinator.ts
 * ────────────────────────
 * Shared helpers for the parallel-worker pipelines used by
 * `OrganizationAgent.runParallel` and `CrossRefAgent.runParallel`.
 *
 * These helpers cover the truly identical pieces:
 *
 *   - {@link killSession}        — abort+delete a session, best-effort.
 *   - {@link buildRecallPrompt}  — build the focused recall prompt that
 *                                   the arbiter triggers via "RECALL: @worker-N".
 *
 * The SSE event-loop and the per-worker dispatch loop remain inline in each
 * agent — they close over too much per-call state (allSessions,
 * completedSessions, decisionQueue, arbiterSessionId, …) for an extracted
 * coordinator to deepen comprehension.  See `vibe-clean-audit.md` §2.4 for
 * the deliberate scope of this commit.
 */

import type { Provider } from "../providers/types.js";

/**
 * Best-effort session shutdown: abort any in-flight prompt, then delete the
 * session.  Both calls are wrapped — abort failures are silent (the session
 * may already be idle), delete failures are logged via `verbose`.
 *
 * @param tag    A short tag used as the verbose log prefix
 *               (e.g. "org-parallel" or "xref-parallel").
 */
export async function killSession(
  provider: Provider,
  sessionId: string,
  label: string,
  tag: string,
  verbose?: (msg: string) => void,
): Promise<void> {
  try {
    await provider.session.abort({ path: { id: sessionId } });
  } catch {
    // Session may already be idle — abort failing is fine
  }
  try {
    await provider.session.delete({ path: { id: sessionId } });
    if (verbose) {
      verbose(`[${tag}] 🗑 Killed session ${label} (${sessionId.slice(0, 8)}…)`);
    }
  } catch (err: unknown) {
    if (verbose) {
      verbose(`[${tag}] ⚠ Failed to delete session ${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/**
 * Build the focused recall prompt for a worker the arbiter has requested
 * be respawned to apply specific fixes.
 *
 * @param intro  Two intro lines describing what the worker did originally
 *               and why it was recalled.  Provided per-agent because the
 *               wording differs (org vs crossref).
 * @param outro  The final "Rules" bullet list.  Provided per-agent because
 *               the wording differs slightly (assignment-list vs
 *               your-assigned-list, etc.).
 */
export function buildRecallPrompt(opts: {
  destinationPath: string;
  assignmentLabel: string;
  assignmentFiles: ReadonlyArray<string>;
  instructions: string;
  intro: ReadonlyArray<string>;
  rules: ReadonlyArray<string>;
}): string {
  return [
    ...opts.intro,
    "",
    "## Destination directory",
    "",
    `All documentation files are in: \`${opts.destinationPath}\``,
    "",
    "## Your assigned files",
    "",
    ...opts.assignmentFiles.map((f) => `- \`${opts.destinationPath}/${f}\``),
    "",
    "## Fix instructions from the arbiter",
    "",
    opts.instructions,
    "",
    "## Rules",
    "",
    ...opts.rules,
  ].join("\n");
}
