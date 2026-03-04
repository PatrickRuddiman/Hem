import { describe, it, expect } from "vitest";
import { mergeExplorationFindings } from "../../src/merge-utils.js";
import type { ExplorationFindings } from "../../src/types.js";

function makeFindings(groupId: string, text: string): ExplorationFindings {
  return { groupId, text };
}

describe("mergeExplorationFindings", () => {
  // ── Error handling ──────────────────────────────────────────────────

  it("should throw when findings array is empty", () => {
    expect(() => mergeExplorationFindings([], "g1")).toThrow("at least one");
  });

  // ── Single findings passthrough ─────────────────────────────────────

  it("should return the single findings with overridden groupId", () => {
    const single = makeFindings("old", "A natural language report.");
    const result = mergeExplorationFindings([single], "new");

    expect(result.groupId).toBe("new");
    expect(result.text).toBe("A natural language report.");
  });

  it("should preserve text when only one finding is provided", () => {
    const single = makeFindings("g1", "Report text.");
    const result = mergeExplorationFindings([single], "g1");

    expect(result.text).toBe("Report text.");
  });

  // ── Text concatenation ──────────────────────────────────────────────

  it("should concatenate texts from two findings with double newline", () => {
    const f1 = makeFindings("g1", "First perspective.");
    const f2 = makeFindings("g2", "Second perspective.");

    const result = mergeExplorationFindings([f1, f2], "merged");

    expect(result.text).toBe("First perspective.\n\nSecond perspective.");
  });

  it("should skip empty texts when concatenating", () => {
    const f1 = makeFindings("g1", "");
    const f2 = makeFindings("g2", "Only real report.");

    const result = mergeExplorationFindings([f1, f2], "merged");

    expect(result.text).toBe("Only real report.");
  });

  it("should skip whitespace-only texts when concatenating", () => {
    const f1 = makeFindings("g1", "  \n  ");
    const f2 = makeFindings("g2", "Real content.");

    const result = mergeExplorationFindings([f1, f2], "merged");

    expect(result.text).toBe("Real content.");
  });

  it("should trim each text before concatenating", () => {
    const f1 = makeFindings("g1", "  First.  ");
    const f2 = makeFindings("g2", "  Second.  ");

    const result = mergeExplorationFindings([f1, f2], "merged");

    expect(result.text).toBe("First.\n\nSecond.");
  });

  it("should use the provided groupId", () => {
    const f1 = makeFindings("sub-a", "Part A.");
    const f2 = makeFindings("sub-b", "Part B.");

    const result = mergeExplorationFindings([f1, f2], "parent-group");

    expect(result.groupId).toBe("parent-group");
  });

  // ── Merging more than two ───────────────────────────────────────────

  it("should concatenate three findings in order", () => {
    const f1 = makeFindings("g1", "Part 1.");
    const f2 = makeFindings("g2", "Part 2.");
    const f3 = makeFindings("g3", "Part 3.");

    const result = mergeExplorationFindings([f1, f2, f3], "merged");

    expect(result.text).toBe("Part 1.\n\nPart 2.\n\nPart 3.");
    expect(result.groupId).toBe("merged");
  });
});
