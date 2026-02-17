import { describe, it, expect } from "vitest";
import {
  getPageTemplate,
  formatPageFromTemplate,
  type PageTemplateData,
} from "../../src/templates.js";

/*
 * Tests for src/templates.ts
 *
 * Verifies that:
 *   - getPageTemplate() returns a template with all six required section headers
 *   - formatPageFromTemplate() produces valid Markdown with populated data
 *   - Edge cases (empty arrays, special characters) are handled correctly
 */

describe("templates", () => {
  // ── getPageTemplate ─────────────────────────────────────────────────

  describe("getPageTemplate", () => {
    const template = getPageTemplate();

    it("should return a non-empty string", () => {
      expect(template).toBeTruthy();
      expect(typeof template).toBe("string");
    });

    it("should contain a title placeholder", () => {
      expect(template).toContain("{title}");
    });

    it("should contain the Overview section header", () => {
      expect(template).toContain("## Overview");
    });

    it("should contain the Related Files section header", () => {
      expect(template).toContain("## Related Files");
    });

    it("should contain the Detailed Explanation section header", () => {
      expect(template).toContain("## Detailed Explanation");
    });

    it("should contain the Usage Examples section header", () => {
      expect(template).toContain("## Usage Examples");
    });

    it("should contain the Cross-References section header", () => {
      expect(template).toContain("## Cross-References");
    });

    it("should contain all six section headers", () => {
      const headers = [
        "## Overview",
        "## Related Files",
        "## Detailed Explanation",
        "## Usage Examples",
        "## Cross-References",
      ];
      for (const header of headers) {
        expect(template).toContain(header);
      }
    });

    it("should start with a title H1 placeholder", () => {
      expect(template.startsWith("# {title}")).toBe(true);
    });

    it("should contain a typescript code fence placeholder", () => {
      expect(template).toContain("```typescript");
      expect(template).toContain("```");
    });
  });

  // ── formatPageFromTemplate ──────────────────────────────────────────

  describe("formatPageFromTemplate", () => {
    const sampleData: PageTemplateData = {
      title: "User Feature",
      overview:
        "This module handles user registration, authentication, and profile management.",
      relatedFiles: [
        {
          path: "user/controller.ts",
          description: "HTTP endpoint handlers for user operations",
        },
        {
          path: "user/service.ts",
          description: "Business logic for user management",
        },
      ],
      explanation:
        "The user module follows a controller-service-repository pattern. The controller validates incoming HTTP requests and delegates to the service layer.",
      examples:
        'import { UserService } from "./user/service.js";\n\nconst service = new UserService();\nconst user = await service.create({ name: "Alice" });',
      crossReferences: [
        {
          title: "Authentication",
          path: "../features/auth.md",
          description: "How authentication integrates with user accounts",
        },
        {
          title: "Database Layer",
          path: "../layers/database.md",
          description: "Shared repository pattern used by user module",
        },
      ],
    };

    it("should return a non-empty string", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toBeTruthy();
      expect(typeof result).toBe("string");
    });

    it("should start with the title as an H1 heading", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result.startsWith("# User Feature")).toBe(true);
    });

    it("should contain all section headers", () => {
      const result = formatPageFromTemplate(sampleData);
      const headers = [
        "## Overview",
        "## Related Files",
        "## Detailed Explanation",
        "## Usage Examples",
        "## Cross-References",
      ];
      for (const header of headers) {
        expect(result).toContain(header);
      }
    });

    it("should render the overview text", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain(sampleData.overview);
    });

    it("should render related files as a bullet list with code paths", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain(
        "- `user/controller.ts` — HTTP endpoint handlers for user operations",
      );
      expect(result).toContain(
        "- `user/service.ts` — Business logic for user management",
      );
    });

    it("should render the explanation text", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain(sampleData.explanation);
    });

    it("should render examples inside a typescript code fence", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain("```typescript");
      expect(result).toContain(sampleData.examples);
    });

    it("should render cross-references as Markdown links", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain(
        "- [Authentication](../features/auth.md) — How authentication integrates with user accounts",
      );
      expect(result).toContain(
        "- [Database Layer](../layers/database.md) — Shared repository pattern used by user module",
      );
    });

    it("should produce valid Markdown (no template placeholders remain)", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).not.toContain("{title}");
      expect(result).not.toContain("{overview}");
      expect(result).not.toContain("{relatedFiles}");
      expect(result).not.toContain("{explanation}");
      expect(result).not.toContain("{examples}");
      expect(result).not.toContain("{crossReferences}");
    });

    // ── Edge cases ──────────────────────────────────────────────────

    it("should handle empty related files array", () => {
      const data: PageTemplateData = {
        ...sampleData,
        relatedFiles: [],
      };
      const result = formatPageFromTemplate(data);
      expect(result).toContain("## Related Files");
      expect(result).toContain("*No related files.*");
    });

    it("should handle empty cross-references array", () => {
      const data: PageTemplateData = {
        ...sampleData,
        crossReferences: [],
      };
      const result = formatPageFromTemplate(data);
      expect(result).toContain("## Cross-References");
      expect(result).toContain("*No cross-references.*");
    });

    it("should handle empty strings in content fields", () => {
      const data: PageTemplateData = {
        title: "",
        overview: "",
        relatedFiles: [],
        explanation: "",
        examples: "",
        crossReferences: [],
      };
      const result = formatPageFromTemplate(data);
      expect(result).toContain("## Overview");
      expect(result).toContain("## Detailed Explanation");
      expect(result).toContain("## Usage Examples");
    });

    it("should handle special Markdown characters in file paths", () => {
      const data: PageTemplateData = {
        ...sampleData,
        relatedFiles: [
          {
            path: "src/utils/[id].ts",
            description: "Dynamic route handler with `brackets`",
          },
        ],
      };
      const result = formatPageFromTemplate(data);
      expect(result).toContain("- `src/utils/[id].ts`");
    });

    it("should handle a single related file", () => {
      const data: PageTemplateData = {
        ...sampleData,
        relatedFiles: [
          { path: "index.ts", description: "Entry point" },
        ],
      };
      const result = formatPageFromTemplate(data);
      expect(result).toContain("- `index.ts` — Entry point");
    });

    it("should handle a single cross-reference", () => {
      const data: PageTemplateData = {
        ...sampleData,
        crossReferences: [
          {
            title: "Setup",
            path: "./setup.md",
            description: "Initial setup guide",
          },
        ],
      };
      const result = formatPageFromTemplate(data);
      expect(result).toContain(
        "- [Setup](./setup.md) — Initial setup guide",
      );
    });

    it("should end with a trailing newline", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result.endsWith("\n")).toBe(true);
    });
  });
});
