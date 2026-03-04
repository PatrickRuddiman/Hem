/**
 * Merge utilities for combining results from parallel agent runs.
 *
 * When a file group is explored by multiple sub-agents in parallel,
 * their individual ExplorationFindings must be merged into a single
 * combined result for downstream consumption by the DocumentationAgent.
 */

import type { ExplorationFindings } from "./types.js";

// ── Exploration Findings Merge ──────────────────────────────────────────

/**
 * Merges multiple `ExplorationFindings` from parallel exploration agents
 * covering the same file group into a single combined result.
 *
 * The natural-language texts from each agent are concatenated with a
 * double newline separator so all perspectives are preserved.
 *
 * @param findings - Array of findings from multiple exploration agents.
 *                   Must contain at least one element.
 * @param groupId  - The group ID to use for the merged result.
 * @returns A single merged `ExplorationFindings`.
 * @throws If `findings` is empty.
 */
export function mergeExplorationFindings(
  findings: ExplorationFindings[],
  groupId: string,
): ExplorationFindings {
  if (findings.length === 0) {
    throw new Error("mergeExplorationFindings requires at least one findings object");
  }

  if (findings.length === 1) {
    return { ...findings[0]!, groupId };
  }

  const text = findings
    .map((f) => f.text.trim())
    .filter((t) => t.length > 0)
    .join("\n\n");

  return { groupId, text };
}
