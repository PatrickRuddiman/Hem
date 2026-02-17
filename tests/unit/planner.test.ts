import { describe, it, expect } from "vitest";
import { createPlan } from "../../src/planner.js";
import type { FileInfo, FileGroup } from "../../src/types.js";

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
});
