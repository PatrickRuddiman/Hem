import { describe, it, expect } from "vitest";
import { READ_ONLY_BASH } from "../../../src/providers/opencode.js";

/*
 * Tests for READ_ONLY_BASH permission constant from OpenCodeProvider (T005)
 *
 * Verifies that:
 *   - The constant is exported and accessible
 *   - All expected read-only commands are set to "allow"
 *   - The catch-all wildcard "*" is set to "deny"
 *   - The constant has exactly the expected number of keys
 *   - The constant is typed with literal types (as const)
 *   - Git read-only commands (git status, git diff) are allowed
 */

describe("orchestrator", () => {
  describe("READ_ONLY_BASH", () => {
    it("is exported and defined", () => {
      expect(READ_ONLY_BASH).toBeDefined();
      expect(typeof READ_ONLY_BASH).toBe("object");
    });

    it.each([
      "cat *",
      "head *",
      "tail *",
      "grep *",
      "find *",
      "ls *",
      "wc *",
      "file *",
      "tree *",
      "du *",
      "git status *",
      "git diff *",
    ])('allows read-only command "%s"', (command) => {
      expect(
        (READ_ONLY_BASH as Record<string, string>)[command],
      ).toBe("allow");
    });

    it('denies the catch-all wildcard "*"', () => {
      expect(READ_ONLY_BASH["*"]).toBe("deny");
    });

    it("contains exactly 13 permission entries (12 allow + 1 deny)", () => {
      const keys = Object.keys(READ_ONLY_BASH);
      expect(keys).toHaveLength(13);
    });

    it("has no entries other than allow and deny", () => {
      const values = Object.values(READ_ONLY_BASH);
      for (const value of values) {
        expect(["allow", "deny"]).toContain(value);
      }
    });

    it("has exactly 12 allow entries and 1 deny entry", () => {
      const values = Object.values(READ_ONLY_BASH);
      const allowCount = values.filter((v) => v === "allow").length;
      const denyCount = values.filter((v) => v === "deny").length;
      expect(allowCount).toBe(12);
      expect(denyCount).toBe(1);
    });

    it("includes git status and git diff for repository inspection", () => {
      expect((READ_ONLY_BASH as Record<string, string>)["git status *"]).toBe("allow");
      expect((READ_ONLY_BASH as Record<string, string>)["git diff *"]).toBe("allow");
    });
  });
});
