/**
 * Documentation page templates for hemline.
 *
 * Provides a standardized template for every generated documentation page
 * per FR-004, FR-006, FR-007, FR-010, FR-016, FR-018 and
 * specs/002-doc-quality-standards/contracts/page-template.md.
 *
 * Template sections (WHAT/WHY/HOW structure):
 *   1. Title (H1)
 *   2. Overview — WHAT this is and WHY it exists
 *   3. Source Files — bullet list of paths (no code)
 *   4. Architecture and Design — HOW it works
 *   5. Key Concepts — domain terminology and entities
 *   6. Integration Details — operational integration info (optional)
 *   7. Troubleshooting — links to TSG pages (optional)
 *   8. Related Documentation — links to related pages
 */

import type { PageTemplateData, TSGTemplateData } from "./types.js";

// Re-export so existing imports from templates.ts still work.
export type { PageTemplateData, TSGTemplateData } from "./types.js";

/**
 * Returns the documentation page template string.
 *
 * The template contains placeholder tokens (`{title}`, `{overview}`, etc.)
 * that are filled in by {@link formatPageFromTemplate}.
 *
 * Sections follow the WHAT/WHY/HOW structure defined in the
 * page-template contract (002-doc-quality-standards):
 *   - Title (H1)
 *   - Overview (WHAT/WHY)
 *   - Source Files
 *   - Architecture and Design (HOW) + optional diagrams
 *   - Key Concepts
 *   - Integration Details (conditional)
 *   - Troubleshooting (conditional)
 *   - Related Documentation
 */
export function getPageTemplate(): string {
  return `# {title}

## Overview

{overview}

## Source Files

{sourceFiles}

## Architecture and Design

{architectureDesign}

{diagrams}

## Key Concepts

{keyConcepts}

{integrationDetails}

{troubleshooting}

## Related Documentation

{crossReferences}
`;
}

/**
 * Normalizes the optional `diagrams` field into a Markdown-safe string
 * ready for insertion into the "Architecture and Design" section.
 *
 * Guarantees:
 * - A blank line before every ` ```mermaid ` fence and after every closing ` ``` `.
 * - If the input is `undefined`, `null`, or empty, returns `""` so the
 *   section renders without diagram blocks.
 * - Trims leading/trailing whitespace from the raw input and wraps the
 *   result with exactly one surrounding blank line on each side.
 */
function buildDiagramsSection(raw: string | undefined): string {
  if (raw == null || raw.trim().length === 0) {
    return "";
  }

  const trimmed = raw.trim();

  // Ensure every ```mermaid fence is preceded by a blank line and every
  // closing ``` fence is followed by a blank line.  We normalise by
  // splitting on blank-line boundaries, then re-joining while checking
  // for fence positions.  A simpler approach: guarantee exactly one
  // blank line before each ```mermaid and after each standalone ```.
  const normalized = trimmed
    // Ensure blank line before ```mermaid (replace any single newline
    // immediately before ```mermaid with a double newline)
    .replace(/([^\n])\n(```mermaid)/g, "$1\n\n$2")
    // Ensure blank line after closing ``` that ends a mermaid block
    // (a closing ``` on its own line followed by non-empty content)
    .replace(/(```)\n([^\n`])/g, "$1\n\n$2");

  // Wrap with surrounding blank lines so the block sits between
  // the architectureDesign prose and the next section heading.
  // The template literal already provides one \n after architectureDesign,
  // so we add one more \n here to create the required blank line before
  // the diagram content.  After the content we add \n to separate it
  // from the next section heading (the template literal provides
  // another \n before "## Key Concepts").
  return `\n${normalized}\n`;
}

/**
 * Fills in the page template with actual data and returns valid Markdown.
 *
 * @param data - The template data to render.
 * @returns A complete Markdown string ready for writing to disk.
 */
export function formatPageFromTemplate(data: PageTemplateData): string {
  const sourceFilesSection =
    data.relatedFiles.length > 0
      ? data.relatedFiles
          .map((f) => `- \`${f.path}\` — ${f.description}`)
          .join("\n")
      : "*No source files.*";

  const diagramsSection = buildDiagramsSection(data.diagrams);

  const integrationDetailsSection =
    data.integrationDetails != null && data.integrationDetails.length > 0
      ? `## Integration Details\n\n${data.integrationDetails}\n`
      : "";

  const troubleshootingSection =
    data.tsgLinks.length > 0
      ? `## Troubleshooting\n\n${data.tsgLinks
          .map((link) => `- [${link.title}](${link.path})`)
          .join("\n")}\n`
      : "";

  const crossReferencesSection =
    data.crossReferences.length > 0
      ? data.crossReferences
          .map((ref) => `- [${ref.title}](${ref.path}) — ${ref.description}`)
          .join("\n")
      : "*No related documentation.*";

  return `# ${data.title}

## Overview

${data.overview}

## Source Files

${sourceFilesSection}

## Architecture and Design

${data.architectureDesign}
${diagramsSection}
## Key Concepts

${data.keyConcepts}

${integrationDetailsSection}${troubleshootingSection}## Related Documentation

${crossReferencesSection}
`;
}

/**
 * Returns the TSG (Troubleshooting Guide) page template string.
 *
 * The template contains placeholder tokens (`{title}`, `{symptoms}`, etc.)
 * that are filled in by {@link formatTSGFromTemplate}.
 *
 * Sections follow the diagnosis-oriented structure defined in the
 * page-template contract (002-doc-quality-standards):
 *   - Title — Troubleshooting Guide (H1)
 *   - Symptoms (bullet list of observable problems)
 *   - Diagnosis (step-by-step root cause identification)
 *   - Resolution (step-by-step fix, may include commands)
 *   - Prevention (how to prevent recurrence)
 *   - Related Documentation (links to feature/layer pages)
 */
export function getTSGTemplate(): string {
  return `# {title} — Troubleshooting Guide

## Symptoms

{symptoms}

## Diagnosis

{diagnosis}

## Resolution

{resolution}

## Prevention

{prevention}

## Related Documentation

{relatedDocs}
`;
}

/**
 * Fills in the TSG template with actual data and returns valid Markdown.
 *
 * - Symptoms render as a bullet list.
 * - Resolution may include operational command code blocks (fenced with
 *   appropriate language tags).
 * - Related Documentation renders as a bullet list of Markdown links
 *   from `data.relatedDocs`.
 *
 * @param data - The TSG template data to render.
 * @returns A complete Markdown string ready for writing to disk.
 */
export function formatTSGFromTemplate(data: TSGTemplateData): string {
  const symptomsSection =
    data.symptoms.length > 0
      ? data.symptoms.map((s) => `- ${s}`).join("\n")
      : "*No symptoms listed.*";

  const relatedDocsSection =
    data.relatedDocs.length > 0
      ? data.relatedDocs
          .map((doc) => `- [${doc.title}](${doc.path})`)
          .join("\n")
      : "*No related documentation.*";

  return `# ${data.title} — Troubleshooting Guide

## Symptoms

${symptomsSection}

## Diagnosis

${data.diagnosis}

## Resolution

${data.resolution}

## Prevention

${data.prevention}

## Related Documentation

${relatedDocsSection}
`;
}
