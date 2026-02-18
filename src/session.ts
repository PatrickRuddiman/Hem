/**
 * OpenCode session utilities for hemline.
 *
 * Provides the `SessionClient` interface, the shared `promptAndWait()`
 * helper for sending prompts, and Markdown extraction / parsing helpers
 * used by agent classes.
 *
 * LLM-specific prompt building and session orchestration have been
 * extracted into dedicated agent classes under `src/agents/`.
 */

import type {
  PageSection,
  CrossReference,
} from "./types.js";
import { isAuthExpired, AuthExpiredError } from "./auth.js";

// ── Types ───────────────────────────────────────────────────────────────

/**
 * Minimal client interface required by `generateDocForGroup` and agents.
 *
 * Mirrors the subset of `OpencodeClient` used for session creation,
 * prompting, and message retrieval. Easy to mock in tests without importing
 * the SDK.
 */
export interface SessionClient {
  session: {
    create(options?: {
      body?: { title?: string };
    }): Promise<{ data?: { id: string }; error?: unknown }>;
    prompt(options: {
      path: { id: string };
      body: {
        parts: Array<{ type: "text"; text: string }>;
        agent?: string;
      };
    }): Promise<{
      data?: {
        info: { role: string };
        parts: Array<{ type: string; text?: string }>;
      };
      error?: unknown;
    }>;
    messages(options: {
      path: { id: string };
    }): Promise<{
      data?: Array<{
        info: { role: string };
        parts: Array<{ type: string; text?: string }>;
      }>;
      error?: unknown;
    }>;
  };
}

// ── Prompt helper ────────────────────────────────────────────────────────

/**
 * Sends a prompt to an OpenCode session and returns the complete response.
 *
 * `session.prompt()` is a blocking call — it waits for the LLM to finish
 * and returns the full assistant message directly in the HTTP response.
 *
 * @param client    - The OpenCode SDK client.
 * @param sessionId - The session to prompt.
 * @param parts     - The message parts to send.
 * @param options   - Optional settings: verbose callback and agent selection.
 * @returns The response parts from the assistant message.
 * @throws {AuthExpiredError} If auth expires during the API call.
 * @throws {Error} If the prompt fails.
 */
export async function promptAndWait(
  client: SessionClient,
  sessionId: string,
  parts: Array<{ type: "text"; text: string }>,
  options?: { verbose?: (msg: string) => void; agent?: string },
): Promise<Array<{ type: string; text?: string }>> {
  const verbose = options?.verbose;

  if (verbose) verbose(`[opencode] Sending prompt to session ${sessionId}...`);

  let result: Awaited<ReturnType<typeof client.session.prompt>>;
  try {
    result = await client.session.prompt({
      path: { id: sessionId },
      body: { parts, agent: options?.agent },
    });
  } catch (err: unknown) {
    if (isAuthExpired(err)) {
      throw new AuthExpiredError("the configured provider", err);
    }
    throw err;
  }

  if (result.error) {
    if (isAuthExpired(result.error)) {
      throw new AuthExpiredError("the configured provider", result.error);
    }
    throw new Error(`Prompt failed: ${String(result.error)}`);
  }

  const responseParts = result.data?.parts ?? [];

  if (verbose) {
    const textLen = responseParts
      .filter((p) => p.type === "text")
      .reduce((sum, p) => sum + (p.text?.length ?? 0), 0);
    verbose(`[opencode] Response received (${textLen} chars)`);
  }

  return responseParts;
}

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Extracts the Markdown content from the OpenCode prompt response.
 *
 * Concatenates all text parts from the response, stripping any wrapping
 * code fences if the LLM returned the content inside a fenced block.
 *
 * @param parts - The response parts from `promptAndWait()`.
 * @returns The extracted Markdown string.
 */
export function extractMarkdown(
  parts: Array<{ type: string; text?: string }>,
): string {
  const textParts = parts.filter(
    (p): p is { type: "text"; text: string } =>
      p.type === "text" && typeof p.text === "string",
  );

  let content = textParts.map((p) => p.text).join("\n");

  // Strip wrapping ```markdown ... ``` fences if present
  const fencePattern = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/;
  const match = content.match(fencePattern);
  if (match) {
    content = match[1]!;
  }

  // Strip preamble text before the first Markdown heading.
  // LLMs sometimes produce commentary like "Now I have a thorough
  // understanding of the codebase..." before the actual document.
  const h1Match = content.search(/^# .+/m);
  if (h1Match > 0) {
    content = content.slice(h1Match);
  }

  return content.trim();
}

/**
 * Extracts a JSON string from an LLM response that may contain preamble text.
 *
 * LLMs often prepend commentary (e.g., "Now I have all the information I need.")
 * before the actual JSON payload.  This function tries three strategies in order:
 *
 * 1. Fenced code block — extracts content from `` ```json ... ``` `` fences.
 * 2. First brace / bracket — locates the first `{` or `[` and the last matching
 *    `}` or `]` to isolate the JSON object/array from surrounding text.
 * 3. Entire string — falls back to returning the full input (for responses that
 *    are already pure JSON).
 *
 * @param response - The raw LLM response string.
 * @returns The extracted JSON substring (not yet parsed).
 */
export function extractJSON(response: string): string {
  // Strategy 1: fenced ```json block
  const fencePattern = /```(?:json)?\s*\n([\s\S]*?)\n```/;
  const fenceMatch = response.match(fencePattern);
  if (fenceMatch) {
    return fenceMatch[1]!;
  }

  // Strategy 2: locate first { or [ and matching last } or ]
  const braceIdx = response.indexOf("{");
  const bracketIdx = response.indexOf("[");

  let startChar: "{" | "[" | null = null;
  let startIdx = -1;

  if (braceIdx >= 0 && (bracketIdx < 0 || braceIdx < bracketIdx)) {
    startChar = "{";
    startIdx = braceIdx;
  } else if (bracketIdx >= 0) {
    startChar = "[";
    startIdx = bracketIdx;
  }

  if (startChar !== null && startIdx >= 0) {
    const endChar = startChar === "{" ? "}" : "]";
    const endIdx = response.lastIndexOf(endChar);
    if (endIdx > startIdx) {
      return response.slice(startIdx, endIdx + 1);
    }
  }

  // Strategy 3: return full string (caller's JSON.parse will validate)
  return response;
}

/**
 * Parses `relatedFiles` from generated Markdown content.
 *
 * Looks for the "Source Files" or "Related Files" section and extracts file
 * paths from backtick-quoted entries (e.g., `` `src/user/controller.ts` ``).
 *
 * @param content - The generated Markdown content.
 * @returns Array of relative file paths found in the Source Files section.
 */
export function parseRelatedFiles(content: string): string[] {
  const files: string[] = [];
  const lines = content.split("\n");
  let inSection = false;

  for (const line of lines) {
    // Detect start of Source Files / Related Files section
    if (/^##\s+(Source|Related) Files/i.test(line)) {
      inSection = true;
      continue;
    }
    // End section at next heading
    if (inSection && /^##\s+/.test(line)) {
      break;
    }
    // Extract file paths from backtick-quoted list items
    if (inSection) {
      const match = line.match(/`([^`]+)`/);
      if (match) {
        files.push(match[1]!);
      }
    }
  }

  return files;
}

// ── Section Parsing ─────────────────────────────────────────────────────

/**
 * Parses sections from generated Markdown for dedup analysis.
 *
 * Identifies H2 headings and captures the content between them.
 *
 * @param content - The full Markdown content.
 * @returns An array of `PageSection` objects.
 */
export function parseSections(content: string): PageSection[] {
  const sections: PageSection[] = [];
  const lines = content.split("\n");
  let currentHeading = "";
  let currentId = "";
  let currentLines: string[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^##\s+(.+)$/);
    if (headingMatch) {
      // Save the previous section (if any)
      if (currentHeading) {
        sections.push({
          id: currentId,
          heading: currentHeading,
          content: currentLines.join("\n").trim(),
          concepts: extractConcepts(currentLines.join("\n")),
          vectorId: undefined,
        });
      }
      currentHeading = headingMatch[1]!;
      currentId = toSlug(currentHeading);
      currentLines = [];
    } else if (currentHeading) {
      currentLines.push(line);
    }
  }

  // Flush the last section
  if (currentHeading) {
    sections.push({
      id: currentId,
      heading: currentHeading,
      content: currentLines.join("\n").trim(),
      concepts: extractConcepts(currentLines.join("\n")),
      vectorId: undefined,
    });
  }

  return sections;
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
 * Extracts key concept names from section content.
 *
 * Looks for backtick-quoted identifiers as a heuristic for concepts.
 *
 * @param content - The section body text.
 * @returns Array of unique concept strings.
 */
export function extractConcepts(content: string): string[] {
  const matches = content.match(/`([^`]+)`/g);
  if (!matches) return [];

  const unique = new Set(
    matches
      .map((m) => m.slice(1, -1))
      .filter((c) => c.length > 0 && !/^\s|\s$/.test(c) && !c.includes("  ")),
  );
  return Array.from(unique);
}

/**
 * Parses cross-references from the generated Markdown.
 *
 * Looks for links in the "Related Documentation" or "Cross-References"
 * section and creates `CrossReference` objects from them.
 *
 * @param content - The full Markdown content.
 * @param fromPageId - The topic ID of the current page.
 * @returns Array of parsed cross-references.
 */
export function parseCrossReferences(
  content: string,
  fromPageId: string,
): CrossReference[] {
  const refs: CrossReference[] = [];
  const lines = content.split("\n");
  let inSection = false;

  for (const line of lines) {
    if (/^##\s+(Related Documentation|Cross-References)/i.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && /^##\s+/.test(line)) {
      break;
    }
    if (inSection) {
      // Match markdown links: [Title](path) — description
      const match = line.match(
        /\[([^\]]+)\]\(([^)]+)\)\s*(?:—|-)\s*(.*)/,
      );
      if (match) {
        const title = match[1]!;
        const path = match[2]!;
        const concept = match[3]!.trim() || title;

        // Extract anchor if present
        const anchorMatch = path.match(/#(.+)$/);
        const anchor = anchorMatch ? `#${anchorMatch[1]}` : "";

        // Derive target page ID from path (e.g., features/user.md → user)
        // Strip anchor and .md extension first
        const cleanPath = path.replace(/#.+$/, "").replace(/\.md$/, "");
        const pathParts = cleanPath.split("/");
        const toPageId = pathParts[pathParts.length - 1] ?? path;

        refs.push({
          fromPageId,
          toPageId,
          concept,
          anchor,
        });
      }
    }
  }

  return refs;
}
