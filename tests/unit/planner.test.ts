import { describe, it, expect } from "vitest";
import {
  createPlan,
  planTSGTopics,
  enrichPlanWithTSGs,
  toKebabCase,
} from "../../src/planner.js";
import type {
  FileInfo,
  FileGroup,
  ExplorationFindings,
  IntegrationDiscovery,
  ComplexitySignal,
  CodeQuestion,
} from "../../src/types.js";

/*
 * Tests for src/planner.ts
 *
 * Verifies that:
 *   - Each FileGroup maps to a PlannedTopic with matching id
 *   - Titles are derived from group labels
 *   - Output paths follow `features/<id>.md` and `layers/<id>.md` convention
 *   - Level is set to "module" for all groups
 *   - dependsOn is an empty array for all topics
 *   - HierarchyNode tree has root → Features/Layers → topic leaves
 *   - DocumentationPlan title is `projectName + " Documentation"`
 *   - totalFiles counts all files across all groups
 *   - Edge cases: empty groups, only verticals, only horizontals, mixed
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeFile(path: string): FileInfo {
  return {
    path,
    absolutePath: `/project/src/${path}`,
    extension: path.includes(".") ? "." + path.split(".").pop()! : "",
    size: 100,
    isBinary: false,
  };
}

function makeGroup(
  id: string,
  label: string,
  type: "vertical" | "horizontal",
  filePaths: string[],
): FileGroup {
  return {
    id,
    label,
    type,
    files: filePaths.map(makeFile),
    directory: filePaths.length > 0 ? filePaths[0].split("/")[0] ?? "." : ".",
  };
}

// ── Tests ────────────────────────────────────────────────────────────────

describe("planner", () => {
  describe("createPlan", () => {
    it("should return a DocumentationPlan with correct title", () => {
      const groups: FileGroup[] = [];
      const plan = createPlan(groups, "MyProject");
      expect(plan.title).toBe("MyProject Documentation");
    });

    it("should handle empty groups array", () => {
      const plan = createPlan([], "Empty");
      expect(plan.groups).toEqual([]);
      expect(plan.totalFiles).toBe(0);
      expect(plan.hierarchy.id).toBe("root");
      expect(plan.hierarchy.children).toHaveLength(0);
    });

    it("should map each FileGroup to a PlannedTopic with matching id", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/controller.ts",
          "user/service.ts",
        ]),
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "user.controller.ts",
          "order.controller.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(plan.groups).toHaveLength(2);
      expect(plan.groups[0].id).toBe("user-feature");
      expect(plan.groups[1].id).toBe("controllers-layer");
    });

    it("should derive topic titles from group labels", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
        makeGroup("services-layer", "Services", "horizontal", [
          "a.service.ts",
          "b.service.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(plan.groups[0].title).toBe("User");
      expect(plan.groups[1].title).toBe("Services");
    });

    it("should set outputPath as features/<id>.md for vertical groups", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
        makeGroup("order-feature", "Order", "vertical", [
          "order/a.ts",
          "order/b.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(plan.groups[0].outputPath).toBe("features/user-feature.md");
      expect(plan.groups[1].outputPath).toBe("features/order-feature.md");
    });

    it("should set outputPath as layers/<id>.md for horizontal groups", () => {
      const groups = [
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "user.controller.ts",
          "order.controller.ts",
        ]),
        makeGroup("services-layer", "Services", "horizontal", [
          "user.service.ts",
          "order.service.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(plan.groups[0].outputPath).toBe("layers/controllers-layer.md");
      expect(plan.groups[1].outputPath).toBe("layers/services-layer.md");
    });

    it("should set level to 'module' for all topics", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "a.controller.ts",
          "b.controller.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      for (const topic of plan.groups) {
        expect(topic.level).toBe("module");
      }
    });

    it("should set dependsOn to empty array for all topics", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "a.controller.ts",
          "b.controller.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      for (const topic of plan.groups) {
        expect(topic.dependsOn).toEqual([]);
      }
    });

    it("should retain the FileGroup reference in each PlannedTopic", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(plan.groups[0].group).toBe(groups[0]);
    });

    // ── Hierarchy tree ──────────────────────────────────────────────

    it("should build a hierarchy tree with root node", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(plan.hierarchy.id).toBe("root");
      expect(plan.hierarchy.label).toBe("TestProject Documentation");
      expect(plan.hierarchy.outputPath).toBeNull();
    });

    it("should create Features branch for vertical groups", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
        makeGroup("order-feature", "Order", "vertical", [
          "order/a.ts",
          "order/b.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      const featuresNode = plan.hierarchy.children.find(
        (c) => c.id === "features",
      );
      expect(featuresNode).toBeDefined();
      expect(featuresNode!.label).toBe("Features");
      expect(featuresNode!.outputPath).toBeNull();
      expect(featuresNode!.children).toHaveLength(2);
    });

    it("should create Layers branch for horizontal groups", () => {
      const groups = [
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "a.controller.ts",
          "b.controller.ts",
        ]),
        makeGroup("services-layer", "Services", "horizontal", [
          "a.service.ts",
          "b.service.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      const layersNode = plan.hierarchy.children.find(
        (c) => c.id === "layers",
      );
      expect(layersNode).toBeDefined();
      expect(layersNode!.label).toBe("Layers");
      expect(layersNode!.outputPath).toBeNull();
      expect(layersNode!.children).toHaveLength(2);
    });

    it("should create leaf nodes with correct outputPath", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "a.controller.ts",
          "b.controller.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      const featuresNode = plan.hierarchy.children.find(
        (c) => c.id === "features",
      );
      const userLeaf = featuresNode!.children.find(
        (c) => c.id === "user-feature",
      );
      expect(userLeaf).toBeDefined();
      expect(userLeaf!.outputPath).toBe("features/user-feature.md");
      expect(userLeaf!.children).toHaveLength(0);

      const layersNode = plan.hierarchy.children.find(
        (c) => c.id === "layers",
      );
      const controllerLeaf = layersNode!.children.find(
        (c) => c.id === "controllers-layer",
      );
      expect(controllerLeaf).toBeDefined();
      expect(controllerLeaf!.outputPath).toBe("layers/controllers-layer.md");
      expect(controllerLeaf!.children).toHaveLength(0);
    });

    it("should omit Features branch when there are no vertical groups", () => {
      const groups = [
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "a.controller.ts",
          "b.controller.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(
        plan.hierarchy.children.find((c) => c.id === "features"),
      ).toBeUndefined();
      expect(plan.hierarchy.children).toHaveLength(1);
      expect(plan.hierarchy.children[0].id).toBe("layers");
    });

    it("should omit Layers branch when there are no horizontal groups", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(
        plan.hierarchy.children.find((c) => c.id === "layers"),
      ).toBeUndefined();
      expect(plan.hierarchy.children).toHaveLength(1);
      expect(plan.hierarchy.children[0].id).toBe("features");
    });

    it("should include both Features and Layers branches when mixed", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "a.controller.ts",
          "b.controller.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(plan.hierarchy.children).toHaveLength(2);
      expect(plan.hierarchy.children[0].id).toBe("features");
      expect(plan.hierarchy.children[1].id).toBe("layers");
    });

    // ── Total files ─────────────────────────────────────────────────

    it("should count totalFiles across all groups", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
          "user/c.ts",
        ]),
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "a.controller.ts",
          "b.controller.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(plan.totalFiles).toBe(5);
    });

    it("should return totalFiles as 0 for empty groups", () => {
      const plan = createPlan([], "EmptyProject");
      expect(plan.totalFiles).toBe(0);
    });

    // ── Complex scenario ────────────────────────────────────────────

    it("should handle a realistic project plan", () => {
      const groups = [
        makeGroup("auth-feature", "Auth", "vertical", [
          "auth/login.ts",
          "auth/register.ts",
          "auth/middleware.ts",
        ]),
        makeGroup("user-feature", "User", "vertical", [
          "user/controller.ts",
          "user/service.ts",
          "user/model.ts",
        ]),
        makeGroup("other", "Other", "vertical", ["index.ts", "app.ts"]),
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "product.controller.ts",
          "order.controller.ts",
        ]),
        makeGroup("services-layer", "Services", "horizontal", [
          "product.service.ts",
          "order.service.ts",
        ]),
      ];
      const plan = createPlan(groups, "SampleApp");

      // Title
      expect(plan.title).toBe("SampleApp Documentation");

      // Topic count
      expect(plan.groups).toHaveLength(5);

      // Total files
      expect(plan.totalFiles).toBe(12);

      // Feature topics have features/ prefix
      const authTopic = plan.groups.find((t) => t.id === "auth-feature");
      expect(authTopic!.outputPath).toBe("features/auth-feature.md");

      // Layer topics have layers/ prefix
      const controllerTopic = plan.groups.find(
        (t) => t.id === "controllers-layer",
      );
      expect(controllerTopic!.outputPath).toBe("layers/controllers-layer.md");

      // Hierarchy
      const featuresNode = plan.hierarchy.children.find(
        (c) => c.id === "features",
      );
      expect(featuresNode!.children).toHaveLength(3); // auth, user, other

      const layersNode = plan.hierarchy.children.find(
        (c) => c.id === "layers",
      );
      expect(layersNode!.children).toHaveLength(2); // controllers, services

      // All levels are "module"
      for (const topic of plan.groups) {
        expect(topic.level).toBe("module");
      }

      // All dependsOn are empty
      for (const topic of plan.groups) {
        expect(topic.dependsOn).toEqual([]);
      }
    });

    // ── PlannedTopic structure validation ────────────────────────────

    it("should produce PlannedTopic objects with all required fields", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      for (const topic of plan.groups) {
        expect(topic).toHaveProperty("id");
        expect(topic).toHaveProperty("title");
        expect(topic).toHaveProperty("group");
        expect(topic).toHaveProperty("outputPath");
        expect(topic).toHaveProperty("level");
        expect(topic).toHaveProperty("dependsOn");
        expect(typeof topic.id).toBe("string");
        expect(typeof topic.title).toBe("string");
        expect(typeof topic.outputPath).toBe("string");
        expect(typeof topic.level).toBe("string");
        expect(Array.isArray(topic.dependsOn)).toBe(true);
      }
    });

    // ── HierarchyNode structure validation ──────────────────────────

    it("should produce HierarchyNode objects with all required fields", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "a.controller.ts",
          "b.controller.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      function checkNode(node: {
        id: string;
        label: string;
        children: unknown[];
        outputPath: string | null;
      }): void {
        expect(node).toHaveProperty("id");
        expect(node).toHaveProperty("label");
        expect(node).toHaveProperty("children");
        expect(node).toHaveProperty("outputPath");
        expect(typeof node.id).toBe("string");
        expect(typeof node.label).toBe("string");
        expect(Array.isArray(node.children)).toBe(true);
      }

      // Check root
      checkNode(plan.hierarchy);

      // Check all children recursively
      for (const child of plan.hierarchy.children) {
        checkNode(child);
        for (const grandchild of child.children) {
          checkNode(grandchild);
        }
      }
    });

    // ── Leaf node labels match topic titles ──────────────────────────

    it("should use topic titles as leaf node labels", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "a.controller.ts",
          "b.controller.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      const featuresNode = plan.hierarchy.children.find(
        (c) => c.id === "features",
      );
      const userLeaf = featuresNode!.children.find(
        (c) => c.id === "user-feature",
      );
      expect(userLeaf!.label).toBe("User");

      const layersNode = plan.hierarchy.children.find(
        (c) => c.id === "layers",
      );
      const controllerLeaf = layersNode!.children.find(
        (c) => c.id === "controllers-layer",
      );
      expect(controllerLeaf!.label).toBe("Controllers");
    });

    // ── Single group edge case ──────────────────────────────────────

    it("should handle a single vertical group", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/a.ts",
          "user/b.ts",
        ]),
      ];
      const plan = createPlan(groups, "Solo");

      expect(plan.groups).toHaveLength(1);
      expect(plan.hierarchy.children).toHaveLength(1);
      expect(plan.hierarchy.children[0].id).toBe("features");
      expect(plan.hierarchy.children[0].children).toHaveLength(1);
    });

    it("should handle a single horizontal group", () => {
      const groups = [
        makeGroup("controllers-layer", "Controllers", "horizontal", [
          "a.controller.ts",
          "b.controller.ts",
        ]),
      ];
      const plan = createPlan(groups, "Solo");

      expect(plan.groups).toHaveLength(1);
      expect(plan.hierarchy.children).toHaveLength(1);
      expect(plan.hierarchy.children[0].id).toBe("layers");
      expect(plan.hierarchy.children[0].children).toHaveLength(1);
    });

    // ── "Other" group handling ──────────────────────────────────────

    it("should treat 'Other' group as vertical in hierarchy", () => {
      const groups = [
        makeGroup("other", "Other", "vertical", ["index.ts", "main.ts"]),
      ];
      const plan = createPlan(groups, "TestProject");

      expect(plan.groups[0].outputPath).toBe("features/other.md");
      const featuresNode = plan.hierarchy.children.find(
        (c) => c.id === "features",
      );
      expect(featuresNode).toBeDefined();
      expect(featuresNode!.children[0].id).toBe("other");
    });
  });

  // ── TSG Planning ────────────────────────────────────────────────────

  describe("toKebabCase", () => {
    it("should convert simple names", () => {
      expect(toKebabCase("PostgreSQL")).toBe("postgresql");
    });

    it("should convert multi-word names", () => {
      expect(toKebabCase("Application Insights")).toBe("application-insights");
    });

    it("should handle special characters", () => {
      expect(toKebabCase("Auth/OAuth 2.0")).toBe("auth-oauth-2-0");
    });

    it("should strip leading/trailing hyphens", () => {
      expect(toKebabCase("  --hello world--  ")).toBe("hello-world");
    });

    it("should collapse multiple separators", () => {
      expect(toKebabCase("Database   Connectivity")).toBe(
        "database-connectivity",
      );
    });
  });

  describe("planTSGTopics", () => {
    it("should return empty array when no findings provided", () => {
      const result = planTSGTopics([], []);
      expect(result).toEqual([]);
    });

    it("should return empty array when findings have no integrations or signals", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("group-a", {
          integrations: [],
          complexitySignals: [],
        }),
      ];
      const result = planTSGTopics(findings, []);
      expect(result).toEqual([]);
    });

    it("should skip integrations with no operational questions", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("group-a", {
          integrations: [
            makeIntegration("Redis", "database", {
              operationalQuestions: [],
            }),
          ],
        }),
      ];
      const groups = [makeGroup("group-a", "Group A", "vertical", ["a.ts"])];
      const result = planTSGTopics(findings, groups);
      expect(result).toEqual([]);
    });

    // ── Integration-based TSGs ──────────────────────────────────────

    it("should create TSG from database integration with operational questions", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: [
                "How to check connection pool status?",
                "What happens during failover?",
              ],
            }),
          ],
        }),
      ];
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("postgresql-connectivity");
      expect(result[0].title).toBe("PostgreSQL Connectivity");
      expect(result[0].level).toBe("tsg");
      expect(result[0].outputPath).toBe("tsgs/postgresql-connectivity.md");
      expect(result[0].tsgSymptoms).toEqual([
        "How to check connection pool status?",
        "What happens during failover?",
      ]);
    });

    it("should create TSG from auth integration", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("auth-feature", {
          integrations: [
            makeIntegration("OAuth", "auth", {
              operationalQuestions: ["How to rotate JWT signing keys?"],
            }),
          ],
        }),
      ];
      const groups = [
        makeGroup("auth-feature", "Auth", "vertical", ["auth/jwt.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("oauth-failures");
      expect(result[0].title).toBe("OAuth Failures");
    });

    it("should create TSG from messaging integration", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("events-feature", {
          integrations: [
            makeIntegration("RabbitMQ", "messaging", {
              operationalQuestions: ["How to check queue depth?"],
            }),
          ],
        }),
      ];
      const groups = [
        makeGroup("events-feature", "Events", "vertical", ["events/mq.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("rabbitmq-delivery");
      expect(result[0].title).toBe("RabbitMQ Delivery");
    });

    it("should create TSG from cloud-service integration", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("infra-feature", {
          integrations: [
            makeIntegration("Application Insights", "cloud-service", {
              operationalQuestions: ["Where to find telemetry dashboards?"],
            }),
          ],
        }),
      ];
      const groups = [
        makeGroup("infra-feature", "Infra", "vertical", ["infra/telemetry.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("application-insights-issues");
      expect(result[0].title).toBe("Application Insights Issues");
    });

    it("should include troubleshooting-category questions mentioning the integration", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["How to check pool status?"],
            }),
          ],
          questions: [
            makeQuestion(
              "What happens when PostgreSQL connection times out?",
              "troubleshooting",
              "db.ts connection logic",
            ),
            makeQuestion(
              "How does the controller validate inputs?",
              "conceptual",
              "controller.ts",
            ),
          ],
        }),
      ];
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toHaveLength(1);
      expect(result[0].tsgSymptoms).toContain("How to check pool status?");
      expect(result[0].tsgSymptoms).toContain(
        "What happens when PostgreSQL connection times out?",
      );
      // Conceptual question should NOT be included
      expect(result[0].tsgSymptoms).not.toContain(
        "How does the controller validate inputs?",
      );
    });

    it("should deduplicate symptoms", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["Connection pool exhaustion"],
            }),
          ],
          questions: [
            makeQuestion(
              "Connection pool exhaustion",
              "troubleshooting",
              "Uses PostgreSQL pool",
            ),
          ],
        }),
      ];
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result[0].tsgSymptoms).toEqual(["Connection pool exhaustion"]);
    });

    // ── Merge across multiple findings ──────────────────────────────

    it("should merge same integration from multiple groups", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["How to check pool status?"],
            }),
          ],
        }),
        makeFindings("order-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["How to run migrations?"],
            }),
          ],
        }),
      ];
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
        makeGroup("order-feature", "Order", "vertical", ["order/db.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      // Should merge into a single TSG
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("postgresql-connectivity");
      expect(result[0].tsgSymptoms).toContain("How to check pool status?");
      expect(result[0].tsgSymptoms).toContain("How to run migrations?");
      expect(result[0].dependsOn).toContain("user-feature");
      expect(result[0].dependsOn).toContain("order-feature");
    });

    it("should create separate TSGs for different integrations", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["Pool exhaustion?"],
            }),
            makeIntegration("OAuth", "auth", {
              operationalQuestions: ["Token expiry?"],
            }),
          ],
        }),
      ];
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/db.ts",
          "user/auth.ts",
        ]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toHaveLength(2);
      const ids = result.map((t) => t.id);
      expect(ids).toContain("postgresql-connectivity");
      expect(ids).toContain("oauth-failures");
    });

    // ── ComplexitySignal-based TSGs ─────────────────────────────────

    it("should create TSG from multi-service complexity signal", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          complexitySignals: [
            makeComplexitySignal(
              "multi-service",
              "Multiple microservices coordinate user creation",
            ),
          ],
        }),
      ];
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/service.ts",
          "user/client.ts",
        ]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("service-integration-issues");
      expect(result[0].title).toBe("Service Integration Issues");
      expect(result[0].level).toBe("tsg");
      expect(result[0].outputPath).toBe("tsgs/service-integration-issues.md");
      expect(result[0].tsgSymptoms).toEqual([
        "Multiple microservices coordinate user creation",
      ]);
    });

    it("should create TSG from infrastructure complexity signal", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("deploy-feature", {
          complexitySignals: [
            makeComplexitySignal(
              "infrastructure",
              "Blue-green deployment with DNS failover",
            ),
          ],
        }),
      ];
      const groups = [
        makeGroup("deploy-feature", "Deploy", "vertical", [
          "deploy/config.ts",
        ]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("infrastructure-issues");
      expect(result[0].title).toBe("Infrastructure Issues");
    });

    it("should create TSG from database-schema complexity signal", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("data-feature", {
          complexitySignals: [
            makeComplexitySignal(
              "database-schema",
              "Multi-tenant schema with row-level security",
            ),
          ],
        }),
      ];
      const groups = [
        makeGroup("data-feature", "Data", "vertical", [
          "data/schema.ts",
        ]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("database-schema-issues");
      expect(result[0].title).toBe("Database Schema Issues");
    });

    it("should NOT create TSG from data-flow complexity signal", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("pipeline-feature", {
          complexitySignals: [
            makeComplexitySignal("data-flow", "ETL pipeline with 5 stages"),
          ],
        }),
      ];
      const groups = [
        makeGroup("pipeline-feature", "Pipeline", "vertical", ["pipeline.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toEqual([]);
    });

    it("should NOT create TSG from state-machine complexity signal", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("order-feature", {
          complexitySignals: [
            makeComplexitySignal(
              "state-machine",
              "Order lifecycle with 7 states",
            ),
          ],
        }),
      ];
      const groups = [
        makeGroup("order-feature", "Order", "vertical", ["order/state.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toEqual([]);
    });

    // ── Mixed integration + complexity ──────────────────────────────

    it("should create TSGs from both integrations and complexity signals", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["Pool exhaustion?"],
            }),
          ],
          complexitySignals: [
            makeComplexitySignal(
              "multi-service",
              "Service mesh with 3 backends",
            ),
          ],
        }),
      ];
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result).toHaveLength(2);
      const ids = result.map((t) => t.id);
      expect(ids).toContain("postgresql-connectivity");
      expect(ids).toContain("service-integration-issues");
    });

    // ── Output path and kebab-case naming ───────────────────────────

    it("should use kebab-case for TSG output paths", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("Application Insights", "cloud-service", {
              operationalQuestions: ["Where is the dashboard?"],
            }),
          ],
        }),
      ];
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/telemetry.ts",
        ]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result[0].outputPath).toBe(
        "tsgs/application-insights-issues.md",
      );
    });

    // ── dependsOn tracking ──────────────────────────────────────────

    it("should track source group IDs in dependsOn", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["Pool?"],
            }),
          ],
        }),
      ];
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result[0].dependsOn).toEqual(["user-feature"]);
    });

    // ── Group reference ─────────────────────────────────────────────

    it("should reference the first matching source group", () => {
      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["Pool?"],
            }),
          ],
        }),
      ];
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
        makeGroup("order-feature", "Order", "vertical", ["order/db.ts"]),
      ];
      const result = planTSGTopics(findings, groups);

      expect(result[0].group.id).toBe("user-feature");
    });
  });

  // ── enrichPlanWithTSGs ────────────────────────────────────────────────

  describe("enrichPlanWithTSGs", () => {
    it("should add tsgTopics to the plan", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
      ];
      const plan = createPlan(groups, "TestProject");

      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["Pool exhaustion?"],
            }),
          ],
        }),
      ];

      enrichPlanWithTSGs(plan, findings);

      expect(plan.tsgTopics).toHaveLength(1);
      expect(plan.tsgTopics[0].id).toBe("postgresql-connectivity");
    });

    it("should add TSG hierarchy branch", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
      ];
      const plan = createPlan(groups, "TestProject");

      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["Pool exhaustion?"],
            }),
          ],
        }),
      ];

      enrichPlanWithTSGs(plan, findings);

      const tsgsNode = plan.hierarchy.children.find((c) => c.id === "tsgs");
      expect(tsgsNode).toBeDefined();
      expect(tsgsNode!.label).toBe("Troubleshooting Guides");
      expect(tsgsNode!.outputPath).toBeNull();
      expect(tsgsNode!.children).toHaveLength(1);
      expect(tsgsNode!.children[0].id).toBe("postgresql-connectivity");
      expect(tsgsNode!.children[0].outputPath).toBe(
        "tsgs/postgresql-connectivity.md",
      );
    });

    it("should not add TSG hierarchy branch when no TSGs are planned", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/a.ts"]),
      ];
      const plan = createPlan(groups, "TestProject");

      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [],
          complexitySignals: [],
        }),
      ];

      enrichPlanWithTSGs(plan, findings);

      expect(plan.tsgTopics).toEqual([]);
      const tsgsNode = plan.hierarchy.children.find((c) => c.id === "tsgs");
      expect(tsgsNode).toBeUndefined();
    });

    it("should preserve existing Features and Layers branches", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
        makeGroup("services-layer", "Services", "horizontal", [
          "a.service.ts",
        ]),
      ];
      const plan = createPlan(groups, "TestProject");

      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["Pool exhaustion?"],
            }),
          ],
        }),
      ];

      enrichPlanWithTSGs(plan, findings);

      expect(plan.hierarchy.children).toHaveLength(3);
      expect(plan.hierarchy.children[0].id).toBe("features");
      expect(plan.hierarchy.children[1].id).toBe("layers");
      expect(plan.hierarchy.children[2].id).toBe("tsgs");
    });

    it("should return the same plan reference", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", ["user/db.ts"]),
      ];
      const plan = createPlan(groups, "TestProject");
      const returned = enrichPlanWithTSGs(plan, []);
      expect(returned).toBe(plan);
    });

    // ── Realistic scenario ──────────────────────────────────────────

    it("should handle a realistic scenario with multiple findings", () => {
      const groups = [
        makeGroup("user-feature", "User", "vertical", [
          "user/controller.ts",
          "user/service.ts",
        ]),
        makeGroup("order-feature", "Order", "vertical", [
          "order/controller.ts",
          "order/service.ts",
        ]),
        makeGroup("services-layer", "Services", "horizontal", [
          "user.service.ts",
          "order.service.ts",
        ]),
      ];
      const plan = createPlan(groups, "ECommerce");

      const findings: ExplorationFindings[] = [
        makeFindings("user-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: [
                "How to check connection pool status?",
                "What happens during failover?",
              ],
            }),
            makeIntegration("Auth0", "auth", {
              operationalQuestions: ["How to rotate signing keys?"],
            }),
          ],
          complexitySignals: [
            makeComplexitySignal(
              "multi-service",
              "Auth service calls user service and notification service",
            ),
          ],
        }),
        makeFindings("order-feature", {
          integrations: [
            makeIntegration("PostgreSQL", "database", {
              operationalQuestions: ["How to run migrations?"],
            }),
            makeIntegration("Stripe", "cloud-service", {
              operationalQuestions: ["How to handle webhook retries?"],
            }),
          ],
          complexitySignals: [
            makeComplexitySignal(
              "state-machine",
              "Order lifecycle with 7 states",
            ),
          ],
        }),
        makeFindings("services-layer", {
          integrations: [],
          complexitySignals: [
            makeComplexitySignal(
              "infrastructure",
              "Kubernetes pod autoscaling based on queue depth",
            ),
          ],
        }),
      ];

      enrichPlanWithTSGs(plan, findings);

      // Should have: postgresql-connectivity, auth0-failures,
      //   service-integration-issues, stripe-issues, infrastructure-issues
      expect(plan.tsgTopics).toHaveLength(5);

      const tsgIds = plan.tsgTopics.map((t) => t.id);
      expect(tsgIds).toContain("postgresql-connectivity");
      expect(tsgIds).toContain("auth0-failures");
      expect(tsgIds).toContain("service-integration-issues");
      expect(tsgIds).toContain("stripe-issues");
      expect(tsgIds).toContain("infrastructure-issues");

      // PostgreSQL should be merged from two groups
      const pgTsg = plan.tsgTopics.find(
        (t) => t.id === "postgresql-connectivity",
      )!;
      expect(pgTsg.dependsOn).toContain("user-feature");
      expect(pgTsg.dependsOn).toContain("order-feature");
      expect(pgTsg.tsgSymptoms).toHaveLength(3);

      // State-machine should NOT generate a TSG
      expect(tsgIds).not.toContain("state-management-issues");

      // Hierarchy should have TSG branch
      const tsgsNode = plan.hierarchy.children.find((c) => c.id === "tsgs");
      expect(tsgsNode).toBeDefined();
      expect(tsgsNode!.children).toHaveLength(5);

      // All TSG topics should have level "tsg"
      for (const topic of plan.tsgTopics) {
        expect(topic.level).toBe("tsg");
        expect(topic.outputPath).toMatch(/^tsgs\//);
        expect(topic.outputPath).toMatch(/\.md$/);
      }
    });
  });
});

// ── TSG Test Helpers ──────────────────────────────────────────────────────

function makeFindings(
  groupId: string,
  overrides: {
    integrations?: IntegrationDiscovery[];
    complexitySignals?: ComplexitySignal[];
    questions?: CodeQuestion[];
  } = {},
): ExplorationFindings {
  return {
    groupId,
    questions: overrides.questions ?? [],
    integrations: overrides.integrations ?? [],
    complexitySignals: overrides.complexitySignals ?? [],
    crossGroupDependencies: [],
    styleGuides: [],
    summary: `Summary for ${groupId}`,
  };
}

function makeIntegration(
  name: string,
  type: IntegrationDiscovery["type"],
  overrides: {
    operationalQuestions?: string[];
    sourceLocations?: string[];
  } = {},
): IntegrationDiscovery {
  return {
    name,
    type,
    sourceLocations: overrides.sourceLocations ?? [`src/${name.toLowerCase()}.ts`],
    operationalQuestions: overrides.operationalQuestions ?? [],
  };
}

function makeComplexitySignal(
  type: ComplexitySignal["type"],
  description: string,
): ComplexitySignal {
  return {
    type,
    description,
    involvedFiles: ["src/complex.ts"],
    diagramType: "flowchart",
  };
}

function makeQuestion(
  question: string,
  category: CodeQuestion["category"],
  context: string,
): CodeQuestion {
  return {
    question,
    context,
    category,
  };
}
