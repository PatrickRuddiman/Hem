import { describe, it, expect } from "vitest";
import {
  getPageTemplate,
  formatPageFromTemplate,
  getTSGTemplate,
  formatTSGFromTemplate,
  type PageTemplateData,
  type TSGTemplateData,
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

    // ── Diagram rendering (T031) ────────────────────────────────────

    describe("diagram rendering", () => {
      it("should insert diagrams inside the Architecture and Design section", () => {
        const result = formatPageFromTemplate(sampleData);
        const archIndex = result.indexOf("## Architecture and Design");
        const keyConceptsIndex = result.indexOf("## Key Concepts");
        const mermaidIndex = result.indexOf("```mermaid");
        expect(mermaidIndex).toBeGreaterThan(archIndex);
        expect(mermaidIndex).toBeLessThan(keyConceptsIndex);
      });

      it("should place a blank line before Mermaid code blocks", () => {
        const diagramContent =
          "```mermaid\nflowchart LR\n  A --> B\n```\n\nShows the data flow.";
        const data: PageTemplateData = {
          ...sampleData,
          diagrams: diagramContent,
        };
        const result = formatPageFromTemplate(data);
        // There must be a blank line (\n\n) before ```mermaid
        expect(result).toContain("\n\n```mermaid");
      });

      it("should place a blank line after closing fence of Mermaid code blocks", () => {
        const diagramContent =
          "```mermaid\nflowchart LR\n  A --> B\n```\n\nShows the data flow.";
        const data: PageTemplateData = {
          ...sampleData,
          diagrams: diagramContent,
        };
        const result = formatPageFromTemplate(data);
        // The closing ``` followed by prose must have a blank line
        expect(result).toContain("```\n\nShows the data flow.");
      });

      it("should render Architecture and Design with just prose when diagrams is undefined", () => {
        const data: PageTemplateData = {
          ...sampleData,
          diagrams: undefined,
        };
        const result = formatPageFromTemplate(data);
        expect(result).toContain("## Architecture and Design");
        expect(result).toContain(data.architectureDesign);
        expect(result).not.toContain("```mermaid");
      });

      it("should render Architecture and Design with just prose when diagrams is empty string", () => {
        const data: PageTemplateData = {
          ...sampleData,
          diagrams: "",
        };
        const result = formatPageFromTemplate(data);
        expect(result).toContain("## Architecture and Design");
        expect(result).toContain(data.architectureDesign);
        expect(result).not.toContain("```mermaid");
      });

      it("should render Architecture and Design with just prose when diagrams is whitespace-only", () => {
        const data: PageTemplateData = {
          ...sampleData,
          diagrams: "   \n\n  ",
        };
        const result = formatPageFromTemplate(data);
        expect(result).toContain("## Architecture and Design");
        expect(result).toContain(data.architectureDesign);
        expect(result).not.toContain("```mermaid");
      });

      it("should ensure ```mermaid fence is on its own line", () => {
        const data: PageTemplateData = {
          ...sampleData,
          diagrams:
            "```mermaid\nsequenceDiagram\n  A->>B: request\n```\n\nSequence of calls.",
        };
        const result = formatPageFromTemplate(data);
        // Find the line containing ```mermaid — it must be the only content on that line
        const lines = result.split("\n");
        const mermaidLine = lines.find((l) => l.includes("```mermaid"));
        expect(mermaidLine).toBe("```mermaid");
      });

      it("should ensure closing ``` fence is on its own line", () => {
        const data: PageTemplateData = {
          ...sampleData,
          diagrams:
            "```mermaid\nerDiagram\n  USER ||--o{ ORDER : places\n```\n\nER diagram.",
        };
        const result = formatPageFromTemplate(data);
        const archSection = result.slice(
          result.indexOf("## Architecture and Design"),
          result.indexOf("## Key Concepts"),
        );
        // Find lines that are exactly ``` (the closing fence)
        const lines = archSection.split("\n");
        const closingFences = lines.filter((l) => l.trim() === "```");
        expect(closingFences.length).toBeGreaterThanOrEqual(1);
      });

      it("should normalize missing blank line before ```mermaid in raw input", () => {
        // Input has only a single newline before ```mermaid (no blank line)
        const data: PageTemplateData = {
          ...sampleData,
          diagrams:
            "Some prose intro\n```mermaid\nflowchart TD\n  A --> B\n```",
        };
        const result = formatPageFromTemplate(data);
        // After normalization, there must be a blank line before ```mermaid
        expect(result).toContain("Some prose intro\n\n```mermaid");
      });

      it("should normalize missing blank line after closing ``` in raw input", () => {
        // Input has only a single newline after closing ``` before prose
        const data: PageTemplateData = {
          ...sampleData,
          diagrams:
            "```mermaid\nflowchart TD\n  A --> B\n```\nFollowing prose.",
        };
        const result = formatPageFromTemplate(data);
        // After normalization, there must be a blank line after ```
        expect(result).toContain("```\n\nFollowing prose.");
      });

      it("should handle multiple Mermaid blocks with prose descriptions", () => {
        const data: PageTemplateData = {
          ...sampleData,
          diagrams: [
            "```mermaid",
            "flowchart LR",
            "  A --> B",
            "```",
            "",
            "The topology diagram above shows service interactions.",
            "",
            "```mermaid",
            "erDiagram",
            "  USER ||--o{ ORDER : places",
            "```",
            "",
            "The ER diagram shows the database schema.",
          ].join("\n"),
        };
        const result = formatPageFromTemplate(data);
        // Both diagrams should be present
        const mermaidCount = (result.match(/```mermaid/g) ?? []).length;
        expect(mermaidCount).toBe(2);
        // Both prose descriptions should be present
        expect(result).toContain(
          "The topology diagram above shows service interactions.",
        );
        expect(result).toContain(
          "The ER diagram shows the database schema.",
        );
      });

      it("should have a blank line between architectureDesign prose and diagram block", () => {
        const data: PageTemplateData = {
          ...sampleData,
          architectureDesign: "The system uses a layered architecture.",
          diagrams:
            "```mermaid\nflowchart LR\n  A --> B\n```\n\nShows the layers.",
        };
        const result = formatPageFromTemplate(data);
        // Between the prose and the mermaid block there must be a blank line
        expect(result).toContain(
          "The system uses a layered architecture.\n\n```mermaid",
        );
      });

      it("should have a blank line between diagram block and Key Concepts heading", () => {
        const data: PageTemplateData = {
          ...sampleData,
          diagrams:
            "```mermaid\nflowchart LR\n  A --> B\n```\n\nShows the flow.",
        };
        const result = formatPageFromTemplate(data);
        // The last line of the diagrams section followed by ## Key Concepts
        // must have a blank line between them
        expect(result).toContain("Shows the flow.\n\n## Key Concepts");
      });
    });
  });

  // ── getTSGTemplate ───────────────────────────────────────────────────

  describe("getTSGTemplate", () => {
    const template = getTSGTemplate();

    it("should return a non-empty string", () => {
      expect(template).toBeTruthy();
      expect(typeof template).toBe("string");
    });

    it("should contain a title placeholder with TSG suffix", () => {
      expect(template).toContain("{title}");
      expect(template).toContain("— Troubleshooting Guide");
    });

    it("should start with an H1 title placeholder", () => {
      expect(template.startsWith("# {title} — Troubleshooting Guide")).toBe(
        true,
      );
    });

    it("should contain all required TSG section headers", () => {
      const headers = [
        "## Symptoms",
        "## Diagnosis",
        "## Resolution",
        "## Prevention",
        "## Related Documentation",
      ];
      for (const header of headers) {
        expect(template).toContain(header);
      }
    });

    it("should contain the symptoms placeholder", () => {
      expect(template).toContain("{symptoms}");
    });

    it("should contain the diagnosis placeholder", () => {
      expect(template).toContain("{diagnosis}");
    });

    it("should contain the resolution placeholder", () => {
      expect(template).toContain("{resolution}");
    });

    it("should contain the prevention placeholder", () => {
      expect(template).toContain("{prevention}");
    });

    it("should contain the relatedDocs placeholder", () => {
      expect(template).toContain("{relatedDocs}");
    });

    it("should NOT contain page template sections", () => {
      expect(template).not.toContain("## Overview");
      expect(template).not.toContain("## Source Files");
      expect(template).not.toContain("## Architecture and Design");
      expect(template).not.toContain("## Key Concepts");
    });
  });

  // ── formatTSGFromTemplate ────────────────────────────────────────────

  describe("formatTSGFromTemplate", () => {
    const sampleTSGData: TSGTemplateData = {
      title: "Database Connectivity Issues",
      symptoms: [
        "Connection timeout errors in application logs",
        "Queries failing with ECONNREFUSED",
        "Increased latency on database operations",
      ],
      diagnosis:
        "1. Check database server status with `systemctl status postgresql`.\n2. Verify network connectivity with `pg_isready -h dbhost -p 5432`.\n3. Review connection pool metrics in the monitoring dashboard.",
      resolution:
        "1. Restart the database service if it is down:\n\n```bash\nsudo systemctl restart postgresql\n```\n\n2. If the connection pool is exhausted, increase `max_connections` in `postgresql.conf`.\n3. Verify the fix by running a test query.",
      prevention:
        "Configure connection pool monitoring alerts. Set up automated health checks that run every 60 seconds. Document the expected connection pool size in the architecture guide.",
      relatedDocs: [
        { title: "Database Feature", path: "../features/database.md" },
        {
          title: "Infrastructure Layer",
          path: "../layers/infrastructure.md",
        },
      ],
      commands: ["systemctl status postgresql", "pg_isready -h dbhost -p 5432"],
    };

    it("should return a non-empty string", () => {
      const result = formatTSGFromTemplate(sampleTSGData);
      expect(result).toBeTruthy();
      expect(typeof result).toBe("string");
    });

    it("should start with the title as an H1 heading with TSG suffix", () => {
      const result = formatTSGFromTemplate(sampleTSGData);
      expect(
        result.startsWith(
          "# Database Connectivity Issues — Troubleshooting Guide",
        ),
      ).toBe(true);
    });

    it("should contain all required TSG section headers", () => {
      const result = formatTSGFromTemplate(sampleTSGData);
      const headers = [
        "## Symptoms",
        "## Diagnosis",
        "## Resolution",
        "## Prevention",
        "## Related Documentation",
      ];
      for (const header of headers) {
        expect(result).toContain(header);
      }
    });

    it("should render symptoms as a bullet list", () => {
      const result = formatTSGFromTemplate(sampleTSGData);
      expect(result).toContain(
        "- Connection timeout errors in application logs",
      );
      expect(result).toContain("- Queries failing with ECONNREFUSED");
      expect(result).toContain(
        "- Increased latency on database operations",
      );
    });

    it("should render diagnosis content", () => {
      const result = formatTSGFromTemplate(sampleTSGData);
      expect(result).toContain(sampleTSGData.diagnosis);
    });

    it("should render resolution content including code blocks", () => {
      const result = formatTSGFromTemplate(sampleTSGData);
      expect(result).toContain(sampleTSGData.resolution);
      expect(result).toContain("```bash");
      expect(result).toContain("sudo systemctl restart postgresql");
    });

    it("should render prevention content", () => {
      const result = formatTSGFromTemplate(sampleTSGData);
      expect(result).toContain(sampleTSGData.prevention);
    });

    it("should render related docs as a bullet list of Markdown links", () => {
      const result = formatTSGFromTemplate(sampleTSGData);
      expect(result).toContain(
        "- [Database Feature](../features/database.md)",
      );
      expect(result).toContain(
        "- [Infrastructure Layer](../layers/infrastructure.md)",
      );
    });

    it("should produce valid Markdown (no template placeholders remain)", () => {
      const result = formatTSGFromTemplate(sampleTSGData);
      expect(result).not.toContain("{title}");
      expect(result).not.toContain("{symptoms}");
      expect(result).not.toContain("{diagnosis}");
      expect(result).not.toContain("{resolution}");
      expect(result).not.toContain("{prevention}");
      expect(result).not.toContain("{relatedDocs}");
    });

    // ── Edge cases ──────────────────────────────────────────────────

    it("should handle empty symptoms array", () => {
      const data: TSGTemplateData = {
        ...sampleTSGData,
        symptoms: [],
      };
      const result = formatTSGFromTemplate(data);
      expect(result).toContain("## Symptoms");
      expect(result).toContain("*No symptoms listed.*");
    });

    it("should handle empty relatedDocs array", () => {
      const data: TSGTemplateData = {
        ...sampleTSGData,
        relatedDocs: [],
      };
      const result = formatTSGFromTemplate(data);
      expect(result).toContain("## Related Documentation");
      expect(result).toContain("*No related documentation.*");
    });

    it("should handle a single symptom", () => {
      const data: TSGTemplateData = {
        ...sampleTSGData,
        symptoms: ["Application crashes on startup"],
      };
      const result = formatTSGFromTemplate(data);
      expect(result).toContain("- Application crashes on startup");
    });

    it("should handle a single related doc link", () => {
      const data: TSGTemplateData = {
        ...sampleTSGData,
        relatedDocs: [{ title: "Auth Feature", path: "../features/auth.md" }],
      };
      const result = formatTSGFromTemplate(data);
      expect(result).toContain(
        "- [Auth Feature](../features/auth.md)",
      );
    });

    it("should handle empty strings in required content fields", () => {
      const data: TSGTemplateData = {
        title: "",
        symptoms: [],
        diagnosis: "",
        resolution: "",
        prevention: "",
        relatedDocs: [],
      };
      const result = formatTSGFromTemplate(data);
      expect(result).toContain("## Symptoms");
      expect(result).toContain("## Diagnosis");
      expect(result).toContain("## Resolution");
      expect(result).toContain("## Prevention");
      expect(result).toContain("## Related Documentation");
    });

    it("should handle resolution with multiple code blocks", () => {
      const data: TSGTemplateData = {
        ...sampleTSGData,
        resolution:
          "Run the diagnostic command:\n\n```bash\nkubectl get pods\n```\n\nThen check the logs:\n\n```bash\nkubectl logs pod-name\n```",
      };
      const result = formatTSGFromTemplate(data);
      expect(result).toContain("```bash\nkubectl get pods\n```");
      expect(result).toContain("```bash\nkubectl logs pod-name\n```");
    });

    it("should handle special characters in symptom text", () => {
      const data: TSGTemplateData = {
        ...sampleTSGData,
        symptoms: [
          "Error: `ECONNREFUSED` on port 5432",
          "Warning: connection pool > 90% utilization",
        ],
      };
      const result = formatTSGFromTemplate(data);
      expect(result).toContain(
        "- Error: `ECONNREFUSED` on port 5432",
      );
      expect(result).toContain(
        "- Warning: connection pool > 90% utilization",
      );
    });

    it("should end with a trailing newline", () => {
      const result = formatTSGFromTemplate(sampleTSGData);
      expect(result.endsWith("\n")).toBe(true);
    });
  });
});
