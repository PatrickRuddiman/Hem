/**
 * String transformation utilities for Hem.
 *
 * Consolidated from output.ts, grouping.ts, and session.ts to eliminate
 * duplication and improve discoverability.
 */

/**
 * Converts a string to kebab-case.
 *
 * Handles camelCase splitting, underscores, spaces, and special characters.
 *
 * @param input - The string to convert.
 * @returns kebab-cased string.
 */
export function toKebabCase(input: string): string {
  return input
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-zA-Z0-9-]/g, "")
    .toLowerCase()
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Converts a heading string to a URL-friendly slug.
 *
 * @param heading - The heading text.
 * @returns A kebab-case slug (e.g., "Related Files" → "related-files").
 */
export function toSlug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Converts a directory name to a section heading.
 *
 * Converts kebab-case directory names to Title Case:
 *   `user-auth` → `User Auth`
 *   `api` → `Api`
 *
 * @param dir - The directory name (without trailing slash).
 * @returns A human-readable heading string.
 */
export function dirToHeading(dir: string): string {
  return dir
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Known acronyms and special-cased words for title generation.
 *
 * When converting kebab-case filenames to Title Case, these words are
 * replaced with their canonical casing rather than naive first-letter
 * capitalization (e.g., `llm` → `LLM`, not `Llm`).
 */
const ACRONYM_MAP: Record<string, string> = {
  llm: "LLM",
  cli: "CLI",
  sdk: "SDK",
  sse: "SSE",
  mcp: "MCP",
  api: "API",
  ui: "UI",
  opencode: "OpenCode",
};

/**
 * Derives a display title from a file path.
 *
 * Converts kebab-case filenames to Title Case with acronym awareness:
 *   `features/user-authentication.md` → `User Authentication`
 *   `llm-grouping-agent.md`          → `LLM Grouping Agent`
 *   `sse-relay-lifecycle.md`          → `SSE Relay Lifecycle`
 *
 * @param filePath - Relative file path.
 * @returns A human-readable title.
 */
export function fileToTitle(filePath: string): string {
  // Extract filename without extension and directory
  const parts = filePath.split("/");
  const filename = parts[parts.length - 1] ?? filePath;
  const stem = filename.replace(/\.md$/, "");

  // Convert kebab-case to Title Case with acronym awareness
  return stem
    .split("-")
    .map((word) => {
      const lower = word.toLowerCase();
      if (ACRONYM_MAP[lower]) return ACRONYM_MAP[lower];
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}
