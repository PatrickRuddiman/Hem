import { describe, it, expect } from "vitest";
import { extractMarkdown, extractJSON, parseRelatedFiles, extractConcepts } from "../../../src/helpers/parsing.js";
import type { MessagePart } from "../../../src/session.js";

describe("helpers/parsing", () => {
  describe("extractMarkdown", () => {
    it("returns empty string for empty parts array", () => {
      expect(extractMarkdown([])).toBe("");
    });

    it("concatenates multiple text parts", () => {
      const parts: MessagePart[] = [
        { type: "text", text: "# Hello" },
        { type: "text", text: "World" },
      ];
      expect(extractMarkdown(parts)).toContain("# Hello");
      expect(extractMarkdown(parts)).toContain("World");
    });

    it("strips ```markdown fences", () => {
      const parts: MessagePart[] = [
        { type: "text", text: "```markdown\n# Title\nBody\n```" },
      ];
      expect(extractMarkdown(parts)).toBe("# Title\nBody");
    });

    it("strips ```md fences", () => {
      const parts: MessagePart[] = [
        { type: "text", text: "```md\n# Title\nBody\n```" },
      ];
      expect(extractMarkdown(parts)).toBe("# Title\nBody");
    });

    it("strips preamble text before first # heading", () => {
      const parts: MessagePart[] = [
        { type: "text", text: "Some preamble commentary.\n# Actual Title\nContent here." },
      ];
      const result = extractMarkdown(parts);
      expect(result).toBe("# Actual Title\nContent here.");
      expect(result).not.toContain("preamble");
    });

    it("ignores non-text parts", () => {
      const parts: MessagePart[] = [
        { type: "tool_use" } as MessagePart,
        { type: "text", text: "# Hello" },
      ];
      expect(extractMarkdown(parts)).toBe("# Hello");
    });

    it("trims whitespace", () => {
      const parts: MessagePart[] = [
        { type: "text", text: "  # Hello  \n  " },
      ];
      expect(extractMarkdown(parts)).toBe("# Hello");
    });
  });

  describe("extractJSON", () => {
    it("extracts JSON from ```json fenced block", () => {
      const input = "Here is the data:\n```json\n{\"key\": \"value\"}\n```\nDone.";
      expect(extractJSON(input)).toBe("{\"key\": \"value\"}");
    });

    it("extracts object from text with preamble", () => {
      const input = "Some text { \"key\": \"value\" } done";
      expect(extractJSON(input)).toBe("{ \"key\": \"value\" }");
    });

    it("extracts array from text", () => {
      const input = "Result: [1, 2, 3] end";
      expect(extractJSON(input)).toBe("[1, 2, 3]");
    });

    it("returns full string when no JSON found", () => {
      const input = "just plain text";
      expect(extractJSON(input)).toBe("just plain text");
    });

    it("prefers fenced block over bare braces", () => {
      const input = "{ \"outside\": true }\n```json\n{\"inside\": true}\n```";
      expect(extractJSON(input)).toBe("{\"inside\": true}");
    });
  });

  describe("parseRelatedFiles", () => {
    it("extracts files from ## Source Files section", () => {
      const content = "# Title\n\n## Source Files\n\n- `src/index.ts`\n- `src/utils.ts`\n\n## Other";
      const result = parseRelatedFiles(content);
      expect(result).toEqual(["src/index.ts", "src/utils.ts"]);
    });

    it("extracts files from ## Related Files section", () => {
      const content = "# Title\n\n## Related Files\n\n- `src/auth.ts`\n";
      const result = parseRelatedFiles(content);
      expect(result).toEqual(["src/auth.ts"]);
    });

    it("stops at next ## heading", () => {
      const content = "## Source Files\n- `src/a.ts`\n## Next Section\n- `src/b.ts`\n";
      const result = parseRelatedFiles(content);
      expect(result).toEqual(["src/a.ts"]);
    });

    it("returns empty array when no section found", () => {
      const content = "# Title\n\nSome content without source files section.";
      expect(parseRelatedFiles(content)).toEqual([]);
    });

    it("returns empty array for empty string", () => {
      expect(parseRelatedFiles("")).toEqual([]);
    });
  });

  describe("extractConcepts", () => {
    it("extracts backtick-quoted identifiers", () => {
      const content = "Uses `UserService` and `AuthController` for auth.";
      const result = extractConcepts(content);
      expect(result).toContain("UserService");
      expect(result).toContain("AuthController");
    });

    it("returns unique values only", () => {
      const content = "The `foo` and `foo` and `bar` items.";
      const result = extractConcepts(content);
      expect(result.filter((c) => c === "foo")).toHaveLength(1);
      expect(result).toContain("bar");
    });

    it("returns empty array when no backtick content", () => {
      const content = "No backtick identifiers here.";
      expect(extractConcepts(content)).toEqual([]);
    });

    it("filters out whitespace-padded entries", () => {
      const content = "` padded ` and `clean`";
      const result = extractConcepts(content);
      expect(result).not.toContain(" padded ");
      expect(result).toContain("clean");
    });
  });
});
