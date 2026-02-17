import { describe, it, expect } from "vitest";
import { getExitCode } from "../../../src/orchestrator.js";
import type { DocumentationPage } from "../../../src/types.js";

describe("orchestrator", () => {
  describe("getExitCode", () => {
    function makePage(status: "generated" | "failed"): DocumentationPage {
      return {
        topicId: "test",
        title: "Test",
        content: status === "generated" ? "# Test" : "",
        outputPath: "features/test.md",
        sections: [],
        relatedFiles: [],
        crossReferences: [],
        status,
        error: status === "failed" ? "error" : undefined,
      };
    }

    it("returns 0 when all pages succeeded", () => {
      const pages = [makePage("generated"), makePage("generated")];
      expect(getExitCode(pages)).toBe(0);
    });

    it("returns 2 when no pages exist", () => {
      expect(getExitCode([])).toBe(2);
    });

    it("returns 2 when all pages failed", () => {
      const pages = [makePage("failed"), makePage("failed")];
      expect(getExitCode(pages)).toBe(2);
    });

    it("returns 1 when some pages failed and some succeeded", () => {
      const pages = [makePage("generated"), makePage("failed"), makePage("generated")];
      expect(getExitCode(pages)).toBe(1);
    });

    it("returns 0 for a single successful page", () => {
      expect(getExitCode([makePage("generated")])).toBe(0);
    });

    it("returns 2 for a single failed page", () => {
      expect(getExitCode([makePage("failed")])).toBe(2);
    });
  });
});
