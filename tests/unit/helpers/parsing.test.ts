import { describe, it, expect } from "vitest";
import { extractJSON } from "../../../src/helpers/parsing.js";

describe("helpers/parsing", () => {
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
});
