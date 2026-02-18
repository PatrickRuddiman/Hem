/**
 * Documentation plan generation module for hemline.
 *
 * Transforms file groups into a structured documentation plan that maps
 * each group to a topic, assigns output paths, and builds a hierarchy
 * tree for table-of-contents generation.
 *
 * Reference: FR-004, data-model.md lines 117-148.
 */

import type {
  FileGroup,
  PlannedTopic,
  DocumentationPlan,
  HierarchyNode,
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
