/**
 * Documentation plan generation module for hemline.
 *
 * Transforms file groups into a structured documentation plan that maps
 * each group to a topic, assigns output paths, and builds a hierarchy
 * tree for table-of-contents generation.
 *
 * Also plans TSG (Troubleshooting Guide) topics from exploration findings:
 * integrations with troubleshooting questions and complexity signals
 * indicating operational issues.
 *
 * Reference: FR-004, FR-005, data-model.md lines 117-148.
 */

import type {
  FileGroup,
  PlannedTopic,
  DocumentationPlan,
  HierarchyNode,
  ExplorationFindings,
  IntegrationDiscovery,
  ComplexitySignal,
} from "./types.js";

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Derives a documentation page title from a `FileGroup` label.
 *
 * @param label - The group's display label (e.g., "User", "Controllers").
 * @returns A suitable page title.
 */
function titleFromLabel(label: string): string {
  return label;
}

/**
 * Determines the output path for a planned topic based on its group type.
 *
 * - Vertical (feature) groups: `features/<id>.md`
 * - Horizontal (layer) groups: `layers/<id>.md`
 *
 * @param group - The file group.
 * @returns Relative output path within the destination directory.
 */
function outputPathForGroup(group: FileGroup): string {
  const subdir = group.type === "vertical" ? "features" : "layers";
  return `${subdir}/${group.id}.md`;
}

// ── TSG Planning Helpers ────────────────────────────────────────────────

/**
 * Converts an integration or complexity signal name to a kebab-case
 * problem-domain identifier suitable for file naming.
 *
 * @param name - Human-readable name (e.g., "Application Insights", "PostgreSQL").
 * @returns Kebab-cased identifier (e.g., "application-insights", "postgresql").
 */
export function toKebabCase(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Maps an `IntegrationDiscovery.type` to a problem-domain suffix
 * for TSG naming. E.g., a "database" integration named "PostgreSQL"
 * becomes "postgresql-connectivity".
 */
function tsgSuffixForIntegrationType(
  type: IntegrationDiscovery["type"],
): string {
  switch (type) {
    case "database":
      return "connectivity";
    case "auth":
      return "failures";
    case "messaging":
      return "delivery";
    case "cloud-service":
      return "issues";
    case "monitoring":
      return "issues";
    case "storage":
      return "issues";
    case "other":
      return "issues";
  }
}

/**
 * Maps a `ComplexitySignal.type` to a problem-domain name for TSG topics.
 */
function tsgNameForComplexityType(type: ComplexitySignal["type"]): string {
  switch (type) {
    case "multi-service":
      return "Service Integration";
    case "database-schema":
      return "Database Schema";
    case "data-flow":
      return "Data Pipeline";
    case "infrastructure":
      return "Infrastructure";
    case "state-machine":
      return "State Management";
  }
}

/**
 * Checks whether a `ComplexitySignal` indicates potential operational issues
 * that warrant a TSG page.
 *
 * Operational signals: `multi-service`, `infrastructure`, `database-schema`.
 * Non-operational signals (architectural only): `data-flow`, `state-machine`.
 */
function isOperationalComplexity(signal: ComplexitySignal): boolean {
  return ["multi-service", "infrastructure", "database-schema"].includes(
    signal.type,
  );
}

/**
 * Collects troubleshooting-category questions from an `IntegrationDiscovery`.
 * Includes the integration's `operationalQuestions` plus any
 * "troubleshooting"-category questions from the parent findings
 * that reference this integration by name.
 */
function collectTroubleshootingQuestions(
  integration: IntegrationDiscovery,
  findings: ExplorationFindings,
): string[] {
  const questions: string[] = [];

  // Operational questions from the integration itself
  questions.push(...integration.operationalQuestions);

  // Troubleshooting-category questions from the findings that mention
  // this integration (by name or source locations)
  for (const q of findings.questions) {
    if (q.category !== "troubleshooting") continue;
    const mentionsIntegration =
      q.question.toLowerCase().includes(integration.name.toLowerCase()) ||
      q.context.toLowerCase().includes(integration.name.toLowerCase());
    if (mentionsIntegration) {
      questions.push(q.question);
    }
  }

  // Deduplicate
  return Array.from(new Set(questions));
}

/**
 * Plans TSG (Troubleshooting Guide) topics from exploration findings.
 *
 * Generates TSG `PlannedTopic` entries based on:
 * 1. `IntegrationDiscovery` entries that have troubleshooting-category
 *    questions or operational questions in the exploration findings.
 * 2. `ComplexitySignal` entries that indicate potential operational issues
 *    (multi-service, infrastructure, database-schema).
 *
 * TSG topics are named after problem domains (per output-structure contract),
 * not after features. Each topic gets a unique kebab-case ID, an output path
 * under `tsgs/`, and populated `tsgSymptoms`.
 *
 * @param findings - All exploration findings from Phase 5A.
 * @param existingGroups - The file groups for creating stub FileGroup refs.
 * @returns Array of `PlannedTopic` entries with `level: "tsg"`.
 */
export function planTSGTopics(
  findings: ExplorationFindings[],
  existingGroups: FileGroup[],
): PlannedTopic[] {
  const tsgMap = new Map<
    string,
    { title: string; symptoms: string[]; sourceGroupIds: string[] }
  >();

  // ── 1. TSGs from IntegrationDiscovery entries ─────────────────────

  for (const finding of findings) {
    for (const integration of finding.integrations) {
      // Collect troubleshooting questions for this integration
      const questions = collectTroubleshootingQuestions(integration, finding);

      // Only create a TSG if there are operational/troubleshooting questions
      if (questions.length === 0) continue;

      // Build problem-domain name: "<integration> <suffix>"
      const suffix = tsgSuffixForIntegrationType(integration.type);
      const domainName = `${integration.name} ${suffix.charAt(0).toUpperCase() + suffix.slice(1)}`;
      const tsgId = toKebabCase(domainName);

      if (tsgMap.has(tsgId)) {
        // Merge into existing TSG entry
        const existing = tsgMap.get(tsgId)!;
        for (const q of questions) {
          if (!existing.symptoms.includes(q)) {
            existing.symptoms.push(q);
          }
        }
        if (!existing.sourceGroupIds.includes(finding.groupId)) {
          existing.sourceGroupIds.push(finding.groupId);
        }
      } else {
        tsgMap.set(tsgId, {
          title: domainName,
          symptoms: [...questions],
          sourceGroupIds: [finding.groupId],
        });
      }
    }
  }

  // ── 2. TSGs from ComplexitySignal entries ──────────────────────────

  for (const finding of findings) {
    for (const signal of finding.complexitySignals) {
      if (!isOperationalComplexity(signal)) continue;

      const domainName = `${tsgNameForComplexityType(signal.type)} Issues`;
      const tsgId = toKebabCase(domainName);

      // Build symptoms from the signal description
      const symptom = signal.description;

      if (tsgMap.has(tsgId)) {
        const existing = tsgMap.get(tsgId)!;
        if (!existing.symptoms.includes(symptom)) {
          existing.symptoms.push(symptom);
        }
        if (!existing.sourceGroupIds.includes(finding.groupId)) {
          existing.sourceGroupIds.push(finding.groupId);
        }
      } else {
        tsgMap.set(tsgId, {
          title: domainName,
          symptoms: [symptom],
          sourceGroupIds: [finding.groupId],
        });
      }
    }
  }

  // ── 3. Convert map to PlannedTopic array ──────────────────────────

  const tsgTopics: PlannedTopic[] = [];

  for (const [tsgId, entry] of Array.from(tsgMap.entries())) {
    // Find the first matching source group to use as the group reference.
    // TSG topics don't map 1:1 to file groups, so we pick the first
    // contributing group as the primary reference.
    const sourceGroup =
      existingGroups.find((g) => entry.sourceGroupIds.includes(g.id)) ??
      existingGroups[0];

    // If no groups exist at all (edge case), create a stub group
    const group: FileGroup = sourceGroup ?? {
      id: tsgId,
      label: entry.title,
      type: "vertical" as const,
      files: [],
      directory: ".",
    };

    tsgTopics.push({
      id: tsgId,
      title: entry.title,
      group,
      outputPath: `tsgs/${tsgId}.md`,
      level: "tsg",
      dependsOn: entry.sourceGroupIds,
      tsgSymptoms: entry.symptoms,
    });
  }

  return tsgTopics;
}

/**
 * Adds TSG topics and a "Troubleshooting Guides" hierarchy branch
 * to an existing `DocumentationPlan`.
 *
 * Call this after exploration findings are available (Phase 5A).
 *
 * @param plan - The existing documentation plan (mutated in place).
 * @param findings - All exploration findings from Phase 5A.
 * @returns The updated plan (same reference, for convenience).
 */
export function enrichPlanWithTSGs(
  plan: DocumentationPlan,
  findings: ExplorationFindings[],
): DocumentationPlan {
  const tsgTopics = planTSGTopics(
    findings,
    plan.groups.map((t) => t.group),
  );

  plan.tsgTopics = tsgTopics;

  // Add TSG branch to the hierarchy if there are any TSG topics
  if (tsgTopics.length > 0) {
    const tsgChildren: HierarchyNode[] = tsgTopics.map((t) => ({
      id: t.id,
      label: t.title,
      children: [],
      outputPath: t.outputPath,
    }));

    plan.hierarchy.children.push({
      id: "tsgs",
      label: "Troubleshooting Guides",
      children: tsgChildren,
      outputPath: null,
    });
  }

  return plan;
}

// ── Main ────────────────────────────────────────────────────────────────

/**
 * Creates a documentation plan from file groups.
 *
 * The plan maps each `FileGroup` to a `PlannedTopic` with an output path,
 * builds a `HierarchyNode` tree with "Features" and "Layers" branches,
 * and calculates the total file count.
 *
 * @param groups - File groups produced by {@link groupFiles}.
 * @param projectName - Name of the project being documented.
 * @returns A `DocumentationPlan` ready for generation.
 */
export function createPlan(
  groups: FileGroup[],
  projectName: string,
): DocumentationPlan {
  // Map each FileGroup to a PlannedTopic
  const topics: PlannedTopic[] = groups.map((group) => ({
    id: group.id,
    title: titleFromLabel(group.label),
    group,
    outputPath: outputPathForGroup(group),
    level: "module" as const,
    dependsOn: [],
  }));

  // Build hierarchy tree
  const featureTopics = topics.filter((t) => t.group.type === "vertical");
  const layerTopics = topics.filter((t) => t.group.type === "horizontal");

  const featureChildren: HierarchyNode[] = featureTopics.map((t) => ({
    id: t.id,
    label: t.title,
    children: [],
    outputPath: t.outputPath,
  }));

  const layerChildren: HierarchyNode[] = layerTopics.map((t) => ({
    id: t.id,
    label: t.title,
    children: [],
    outputPath: t.outputPath,
  }));

  const rootChildren: HierarchyNode[] = [];

  if (featureChildren.length > 0) {
    rootChildren.push({
      id: "features",
      label: "Features",
      children: featureChildren,
      outputPath: null,
    });
  }

  if (layerChildren.length > 0) {
    rootChildren.push({
      id: "layers",
      label: "Layers",
      children: layerChildren,
      outputPath: null,
    });
  }

  const hierarchy: HierarchyNode = {
    id: "root",
    label: projectName + " Documentation",
    children: rootChildren,
    outputPath: null,
  };

  // Count total files across all groups
  const totalFiles = groups.reduce((sum, g) => sum + g.files.length, 0);

  return {
    title: projectName + " Documentation",
    groups: topics,
    hierarchy,
    totalFiles,
    tsgTopics: [],
    explorationRequired: true,
  };
}
