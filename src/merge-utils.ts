/**
 * Merge utilities for combining results from parallel agent runs.
 *
 * When a file group is explored by multiple sub-agents in parallel,
 * their individual ExplorationFindings must be merged into a single
 * combined result for downstream consumption by the DocumentationAgent.
 */

import type {
  ExplorationFindings,
  CodeQuestion,
  IntegrationDiscovery,
  ComplexitySignal,
  StyleGuideReference,
} from "./types.js";

// ── Exploration Findings Merge ──────────────────────────────────────────

/**
 * Merges multiple `ExplorationFindings` from parallel exploration agents
 * covering the same file group into a single combined result.
 *
 * Deduplication rules:
 * - **Questions**: Deduplicated by exact `question` text (case-insensitive).
 * - **Integrations**: Merged by `name` (case-insensitive) — `sourceLocations`
 *   and `operationalQuestions` are unioned; first non-undefined `officialDocsUrl`
 *   wins; `type` from the first occurrence is kept.
 * - **Complexity signals**: Deduplicated by `type` + `description` combo
 *   (case-insensitive); `involvedFiles` are unioned across duplicates.
 * - **Cross-group dependencies**: Deduplicated (unique strings).
 * - **Style guides**: Deduplicated by `filePath` (exact match).
 * - **Summary**: Concatenated with newline separator (each agent's perspective).
 *
 * @param findings - Array of findings from multiple exploration agents for the same group.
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

  // Deduplicate questions by case-insensitive question text (first wins)
  const questionMap = new Map<string, CodeQuestion>();
  for (const f of findings) {
    for (const q of f.questions) {
      const key = q.question.toLowerCase();
      if (!questionMap.has(key)) {
        questionMap.set(key, q);
      }
    }
  }

  // Merge integrations by case-insensitive name
  const integrationMap = new Map<string, IntegrationDiscovery>();
  for (const f of findings) {
    for (const integration of f.integrations) {
      const key = integration.name.toLowerCase();
      const existing = integrationMap.get(key);
      if (existing) {
        // Union sourceLocations
        const locSet = new Set([...existing.sourceLocations, ...integration.sourceLocations]);
        existing.sourceLocations = [...locSet];
        // Union operationalQuestions
        const qSet = new Set([...existing.operationalQuestions, ...integration.operationalQuestions]);
        existing.operationalQuestions = [...qSet];
        // First non-undefined officialDocsUrl wins
        if (!existing.officialDocsUrl && integration.officialDocsUrl) {
          existing.officialDocsUrl = integration.officialDocsUrl;
        }
      } else {
        // Clone to avoid mutating the input
        integrationMap.set(key, {
          ...integration,
          sourceLocations: [...integration.sourceLocations],
          operationalQuestions: [...integration.operationalQuestions],
        });
      }
    }
  }

  // Deduplicate complexity signals by type + description (case-insensitive)
  const complexityMap = new Map<string, ComplexitySignal>();
  for (const f of findings) {
    for (const signal of f.complexitySignals) {
      const key = `${signal.type}::${signal.description.toLowerCase()}`;
      const existing = complexityMap.get(key);
      if (existing) {
        const fileSet = new Set([...existing.involvedFiles, ...signal.involvedFiles]);
        existing.involvedFiles = [...fileSet];
      } else {
        complexityMap.set(key, {
          ...signal,
          involvedFiles: [...signal.involvedFiles],
        });
      }
    }
  }

  // Deduplicate cross-group dependencies
  const depSet = new Set<string>();
  for (const f of findings) {
    for (const dep of f.crossGroupDependencies) {
      depSet.add(dep);
    }
  }

  // Deduplicate style guides by filePath (exact match, first wins)
  const styleMap = new Map<string, StyleGuideReference>();
  for (const f of findings) {
    for (const sg of f.styleGuides) {
      if (!styleMap.has(sg.filePath)) {
        styleMap.set(sg.filePath, sg);
      }
    }
  }

  // Combine summaries with double newline separator
  const summaries = findings
    .map((f) => f.summary.trim())
    .filter((s) => s.length > 0);
  const mergedSummary = summaries.join("\n\n");

  return {
    groupId,
    questions: [...questionMap.values()],
    integrations: [...integrationMap.values()],
    complexitySignals: [...complexityMap.values()],
    crossGroupDependencies: [...depSet],
    styleGuides: [...styleMap.values()],
    summary: mergedSummary,
  };
}
