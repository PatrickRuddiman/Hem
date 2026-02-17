/**
 * Documentation page templates for docgen-ai.
 *
 * Provides a standardized template for every generated documentation page
 * per FR-016 and specs/001-docgen-ai-cli/contracts/cli-interface.md (lines 67-89).
 *
 * Template sections:
 *   1. Title (H1)
 *   2. Overview — brief description
 *   3. Related Files — bullet list with paths and descriptions
 *   4. Detailed Explanation — in-depth code explanation
 *   5. Usage Examples — TypeScript code blocks
 *   6. Cross-References — links to related pages
 */

/** Data required to fill a documentation page template. */
export interface PageTemplateData {
  /** Page title rendered as H1. */
  title: string;
  /** Brief description of what this module/feature/layer does. */
  overview: string;
  /** Source files documented on this page. */
  relatedFiles: Array<{ path: string; description: string }>;
  /** In-depth explanation of the code, design decisions, and behavior. */
  explanation: string;
  /** Practical usage examples (TypeScript). */
  examples: string;
  /** Links to related documentation pages. */
  crossReferences: Array<{
    title: string;
    path: string;
    description: string;
  }>;
}

/**
 * Returns the documentation page template string.
 *
 * The template contains placeholder tokens (`{title}`, `{overview}`, etc.)
 * that are filled in by {@link formatPageFromTemplate}.
 *
 * Sections match the contract in cli-interface.md lines 67-89:
 *   - Title (H1)
 *   - Overview
 *   - Related Files
 *   - Detailed Explanation
 *   - Usage Examples
 *   - Cross-References
 */
export function getPageTemplate(): string {
  return `# {title}

## Overview
{overview}

## Related Files
{relatedFiles}

## Detailed Explanation
{explanation}

## Usage Examples
\`\`\`typescript
{examples}
\`\`\`

## Cross-References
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
  const relatedFilesSection =
    data.relatedFiles.length > 0
      ? data.relatedFiles
          .map((f) => `- \`${f.path}\` — ${f.description}`)
          .join("\n")
      : "*No related files.*";

  const crossReferencesSection =
    data.crossReferences.length > 0
      ? data.crossReferences
          .map((ref) => `- [${ref.title}](${ref.path}) — ${ref.description}`)
          .join("\n")
      : "*No cross-references.*";

  return `# ${data.title}

## Overview
${data.overview}

## Related Files
${relatedFilesSection}

## Detailed Explanation
${data.explanation}

## Usage Examples
\`\`\`typescript
${data.examples}
\`\`\`

## Cross-References
${crossReferencesSection}
`;
}
