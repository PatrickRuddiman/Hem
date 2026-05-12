/**
 * Text extraction and parsing utilities for Hem.
 */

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
