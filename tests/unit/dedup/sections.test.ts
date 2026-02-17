import { describe, it, expect, afterEach } from "vitest";
import { parseSections } from "../../../src/dedup.js";
import type { DocumentationPage } from "../../../src/types.js";
import { cleanupTempDirs } from "./_helpers.js";

afterEach(cleanupTempDirs);

describe("dedup", () => {
  // ── parseSections ──────────────────────────────────────────────────

  describe("parseSections", () => {
    /** Helper to create a minimal DocumentationPage with the given content. */
    function makePage(content: string, topicId = "test-page"): DocumentationPage {
      return {
        topicId,
        title: "Test Page",
        content,
        outputPath: "test/page.md",
        sections: [],
        relatedFiles: [],
        crossReferences: [],
        status: "generated",
        error: undefined,
      };
    }

    it("should split content by H2 headings", () => {
      const page = makePage(
        "# Title\n\nIntro text.\n\n## Overview\n\nOverview body.\n\n## Setup\n\nSetup body.\n",
      );
      const sections = parseSections(page);

      expect(sections).toHaveLength(2);
      expect(sections[0]!.heading).toBe("Overview");
      expect(sections[1]!.heading).toBe("Setup");
    });

    it("should set id to the slugified heading", () => {
      const page = makePage("## User Model\n\nSome content.\n");
      const sections = parseSections(page);

      expect(sections).toHaveLength(1);
      expect(sections[0]!.id).toBe("user-model");
    });

    it("should set content to the section body (trimmed)", () => {
      const page = makePage("## Overview\n\n  Body text here.  \n\n## Next\n\nMore.\n");
      const sections = parseSections(page);

      expect(sections[0]!.content).toBe("Body text here.");
    });

    it("should extract concepts from section body", () => {
      const page = makePage(
        "## Auth\n\nThe `AuthState` uses UserService for handleAuth.\n",
      );
      const sections = parseSections(page);

      expect(sections[0]!.concepts).toContain("AuthState");
      expect(sections[0]!.concepts).toContain("UserService");
      expect(sections[0]!.concepts).toContain("handleAuth");
    });

    it("should set vectorId to undefined", () => {
      const page = makePage("## Section\n\nBody.\n");
      const sections = parseSections(page);

      expect(sections[0]!.vectorId).toBeUndefined();
    });

    it("should skip empty sections", () => {
      const page = makePage("## Empty\n\n\n\n## Has Content\n\nReal content.\n");
      const sections = parseSections(page);

      expect(sections).toHaveLength(1);
      expect(sections[0]!.heading).toBe("Has Content");
    });

    it("should ignore content before the first H2", () => {
      const page = makePage(
        "# Title\n\nThis is the intro. It should be ignored.\n\n## First Section\n\nBody.\n",
      );
      const sections = parseSections(page);

      expect(sections).toHaveLength(1);
      expect(sections[0]!.heading).toBe("First Section");
    });

    it("should not split on H3 or deeper headings", () => {
      const page = makePage(
        "## Top\n\nSome text.\n\n### Sub-heading\n\nSub text.\n",
      );
      const sections = parseSections(page);

      expect(sections).toHaveLength(1);
      expect(sections[0]!.heading).toBe("Top");
      expect(sections[0]!.content).toContain("### Sub-heading");
      expect(sections[0]!.content).toContain("Sub text.");
    });

    it("should handle page with no H2 headings", () => {
      const page = makePage("# Title\n\nJust some intro text.\n");
      const sections = parseSections(page);

      expect(sections).toEqual([]);
    });

    it("should handle multiple sections correctly", () => {
      const page = makePage(
        "## Alpha\n\nAlpha body.\n\n## Beta\n\nBeta body.\n\n## Gamma\n\nGamma body.\n",
      );
      const sections = parseSections(page);

      expect(sections).toHaveLength(3);
      expect(sections[0]!.heading).toBe("Alpha");
      expect(sections[0]!.content).toBe("Alpha body.");
      expect(sections[1]!.heading).toBe("Beta");
      expect(sections[1]!.content).toBe("Beta body.");
      expect(sections[2]!.heading).toBe("Gamma");
      expect(sections[2]!.content).toBe("Gamma body.");
    });

    it("should handle content with code blocks", () => {
      const page = makePage(
        "## Example\n\nHere is code:\n\n```ts\nconst x = 1;\n```\n\nAfter code.\n",
      );
      const sections = parseSections(page);

      expect(sections).toHaveLength(1);
      expect(sections[0]!.content).toContain("```ts");
      expect(sections[0]!.content).toContain("const x = 1;");
    });
  });
});
