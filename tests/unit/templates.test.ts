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
 *   - getPageTemplate() returns a template with the WHAT/WHY/HOW section headers
 *   - formatPageFromTemplate() produces valid Markdown with populated data
 *   - Conditional sections (Integration Details, Troubleshooting) render only when data present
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

    it("should contain the Source Files section header", () => {
      expect(template).toContain("## Source Files");
    });

    it("should contain the Architecture and Design section header", () => {
      expect(template).toContain("## Architecture and Design");
    });

    it("should contain the Key Concepts section header", () => {
      expect(template).toContain("## Key Concepts");
    });

    it("should contain the Related Documentation section header", () => {
      expect(template).toContain("## Related Documentation");
    });

    it("should contain all required section headers", () => {
      const headers = [
        "## Overview",
        "## Source Files",
        "## Architecture and Design",
        "## Key Concepts",
        "## Related Documentation",
      ];
      for (const header of headers) {
        expect(template).toContain(header);
      }
    });

    it("should start with a title H1 placeholder", () => {
      expect(template.startsWith("# {title}")).toBe(true);
    });

    it("should NOT contain a Usage Examples section", () => {
      expect(template).not.toContain("## Usage Examples");
    });

    it("should NOT contain a Detailed Explanation section", () => {
      expect(template).not.toContain("## Detailed Explanation");
    });

    it("should NOT contain a typescript code fence placeholder", () => {
      expect(template).not.toContain("```typescript");
    });
  });

  // ── formatPageFromTemplate ──────────────────────────────────────────

  describe("formatPageFromTemplate", () => {
    const sampleData: PageTemplateData = {
      title: "User Feature",
      overview:
        "This module handles user registration, authentication, and profile management. It exists to centralize all user-related logic in a single feature slice.",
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
      architectureDesign:
        "The user module follows a controller-service-repository pattern. The controller validates incoming HTTP requests and delegates to the service layer, which enforces business rules before persisting data.",
      keyConcepts:
        "- **UserService**: Core service encapsulating user business logic\n- **UserController**: HTTP request handler for user endpoints\n- **Repository Pattern**: Data access abstraction used for persistence",
      integrationDetails:
        "The user module integrates with Application Insights for telemetry. Dashboard access is available at https://portal.azure.com. Common queries include filtering by userId and correlating with request traces.",
      diagrams:
        "```mermaid\nflowchart LR\n  Controller --> Service --> Repository --> Database\n```\n\nThe diagram above shows the standard request flow through the user module layers.",
      tsgLinks: [
        { title: "User Auth Failures", path: "tsgs/user-auth-failures.md" },
        { title: "Profile Sync Issues", path: "tsgs/profile-sync.md" },
      ],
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

    it("should contain required section headers", () => {
      const result = formatPageFromTemplate(sampleData);
      const headers = [
        "## Overview",
        "## Source Files",
        "## Architecture and Design",
        "## Key Concepts",
        "## Related Documentation",
      ];
      for (const header of headers) {
        expect(result).toContain(header);
      }
    });

    it("should NOT contain old template sections", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).not.toContain("## Detailed Explanation");
      expect(result).not.toContain("## Usage Examples");
    });

    it("should render the overview text", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain(sampleData.overview);
    });

    it("should render source files as a bullet list with code paths", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain(
        "- `user/controller.ts` — HTTP endpoint handlers for user operations",
      );
      expect(result).toContain(
        "- `user/service.ts` — Business logic for user management",
      );
    });

    it("should render the architecture and design text", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain(sampleData.architectureDesign);
    });

    it("should render the key concepts text", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain(sampleData.keyConcepts);
    });

    it("should render integration details section when present", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain("## Integration Details");
      expect(result).toContain(sampleData.integrationDetails);
    });

    it("should render diagrams when present", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain("```mermaid");
      expect(result).toContain(sampleData.diagrams);
    });

    it("should render TSG links as a bullet list of Markdown links", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result).toContain("## Troubleshooting");
      expect(result).toContain(
        "- [User Auth Failures](tsgs/user-auth-failures.md)",
      );
      expect(result).toContain(
        "- [Profile Sync Issues](tsgs/profile-sync.md)",
      );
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
      expect(result).not.toContain("{sourceFiles}");
      expect(result).not.toContain("{architectureDesign}");
      expect(result).not.toContain("{keyConcepts}");
      expect(result).not.toContain("{crossReferences}");
    });

    // ── Conditional sections ────────────────────────────────────────

    it("should omit Integration Details section when integrationDetails is undefined", () => {
      const data: PageTemplateData = {
        ...sampleData,
        integrationDetails: undefined,
      };
      const result = formatPageFromTemplate(data);
      expect(result).not.toContain("## Integration Details");
    });

    it("should omit Integration Details section when integrationDetails is empty", () => {
      const data: PageTemplateData = {
        ...sampleData,
        integrationDetails: "",
      };
      const result = formatPageFromTemplate(data);
      expect(result).not.toContain("## Integration Details");
    });

    it("should omit Troubleshooting section when tsgLinks is empty", () => {
      const data: PageTemplateData = {
        ...sampleData,
        tsgLinks: [],
      };
      const result = formatPageFromTemplate(data);
      expect(result).not.toContain("## Troubleshooting");
    });

    it("should omit diagrams when diagrams is undefined", () => {
      const data: PageTemplateData = {
        ...sampleData,
        diagrams: undefined,
      };
      const result = formatPageFromTemplate(data);
      expect(result).not.toContain("```mermaid");
    });

    it("should omit diagrams when diagrams is empty", () => {
      const data: PageTemplateData = {
        ...sampleData,
        diagrams: "",
      };
      const result = formatPageFromTemplate(data);
      expect(result).not.toContain("```mermaid");
    });

    // ── Edge cases ──────────────────────────────────────────────────

    it("should handle empty related files array", () => {
      const data: PageTemplateData = {
        ...sampleData,
        relatedFiles: [],
      };
      const result = formatPageFromTemplate(data);
      expect(result).toContain("## Source Files");
      expect(result).toContain("*No source files.*");
    });

    it("should handle empty cross-references array", () => {
      const data: PageTemplateData = {
        ...sampleData,
        crossReferences: [],
      };
      const result = formatPageFromTemplate(data);
      expect(result).toContain("## Related Documentation");
      expect(result).toContain("*No related documentation.*");
    });

    it("should handle empty strings in required content fields", () => {
      const data: PageTemplateData = {
        title: "",
        overview: "",
        relatedFiles: [],
        architectureDesign: "",
        keyConcepts: "",
        tsgLinks: [],
        crossReferences: [],
      };
      const result = formatPageFromTemplate(data);
      expect(result).toContain("## Overview");
      expect(result).toContain("## Architecture and Design");
      expect(result).toContain("## Key Concepts");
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

    it("should handle a single TSG link", () => {
      const data: PageTemplateData = {
        ...sampleData,
        tsgLinks: [
          { title: "DB Connectivity", path: "tsgs/db-connectivity.md" },
        ],
      };
      const result = formatPageFromTemplate(data);
      expect(result).toContain("## Troubleshooting");
      expect(result).toContain(
        "- [DB Connectivity](tsgs/db-connectivity.md)",
      );
    });

    it("should end with a trailing newline", () => {
      const result = formatPageFromTemplate(sampleData);
      expect(result.endsWith("\n")).toBe(true);
    });
  });
});
