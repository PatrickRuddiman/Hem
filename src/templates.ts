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

import type { PageTemplateData } from "./types.js";

// Re-export so existing imports from templates.ts still work.
export type { PageTemplateData } from "./types.js";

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

  const diagramsSection =
    data.diagrams != null && data.diagrams.length > 0
      ? `\n${data.diagrams}\n`
      : "";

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
