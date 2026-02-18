import { describe, it, expect } from "vitest";
import { getExitCode } from "../../../src/orchestrator.js";
import type { GenerationResult } from "../../../src/types.js";

describe("orchestrator", () => {
  describe("getExitCode", () => {
    function makeResult(status: "generated" | "failed"): GenerationResult {
      return {
        groupId: "test",
        filesWritten: status === "generated" ? ["test/test.md"] : [],
        status,
        error: status === "failed" ? "error" : undefined,
      };
    }

    it("returns 0 when all pages succeeded", () => {
      const results = [makeResult("generated"), makeResult("generated")];
      expect(getExitCode(results)).toBe(0);
    });

    it("returns 2 when no pages exist", () => {
      expect(getExitCode([])).toBe(2);
    });

    it("returns 2 when all pages failed", () => {
      const results = [makeResult("failed"), makeResult("failed")];
      expect(getExitCode(results)).toBe(2);
    });

    it("returns 1 when some pages failed and some succeeded", () => {
      const results = [makeResult("generated"), makeResult("failed"), makeResult("generated")];
      expect(getExitCode(results)).toBe(1);
    });

    it("returns 0 for a single successful page", () => {
      expect(getExitCode([makeResult("generated")])).toBe(0);
    });

    it("returns 2 for a single failed page", () => {
      expect(getExitCode([makeResult("failed")])).toBe(2);
    });
  });
});
