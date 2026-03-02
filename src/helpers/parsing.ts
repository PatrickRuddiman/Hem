/**
 * Text extraction and parsing utilities for Hem.
 *
 * Provides helpers for extracting structured content (Markdown, JSON,
 * file lists, concepts) from LLM response text.
 */

import type { MessagePart } from "../session.js";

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
  parts: Array<MessagePart>,
): string {
  const textParts = parts.filter(
    (p): p is MessagePart & { text: string } =>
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
 * Extracts `relatedFiles` from generated Markdown content.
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
