import { describe, it, expect } from "vitest";
import { groupFiles } from "../../src/grouping.js";
import { toKebabCase } from "../../src/helpers/strings.js";
import type { FileInfo } from "../../src/types.js";

/*
 * Tests for src/grouping.ts
 *
 * Verifies that:
 *   - Binary files are filtered out
 *   - Feature vertical grouping by directory structure
 *   - Architectural layer grouping by file name suffix
 *   - Architectural layer grouping by directory name
 *   - Each file appears in at most one group
 *   - Feature grouping takes priority over layer grouping
 *   - Catch-all "Other" group for ungrouped files
 *   - FileGroup objects have correct fields (id, label, type, files, directory)
 *   - Groups are sorted: verticals first, then horizontals, "Other" last
 *   - toKebabCase utility
 */

// ── Helpers ──────────────────────────────────────────────────────────────

function makeFile(path: string, isBinary = false): FileInfo {
  return {
    path,
    absolutePath: `/project/src/${path}`,
    extension: path.includes(".") ? "." + path.split(".").pop()! : "",
    size: 100,
    isBinary,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────

describe("grouping", () => {
  describe("toKebabCase", () => {
    it("should convert spaces to hyphens", () => {
      expect(toKebabCase("User Feature")).toBe("user-feature");
    });

    it("should convert camelCase to kebab-case", () => {
      expect(toKebabCase("userAuth")).toBe("user-auth");
    });

    it("should convert underscores to hyphens", () => {
      expect(toKebabCase("user_auth")).toBe("user-auth");
    });

    it("should handle mixed casing and separators", () => {
      expect(toKebabCase("User Auth_Feature")).toBe("user-auth-feature");
    });

    it("should collapse multiple hyphens", () => {
      expect(toKebabCase("a--b")).toBe("a-b");
    });

    it("should remove leading and trailing hyphens", () => {
      expect(toKebabCase("-hello-")).toBe("hello");
    });

    it("should remove non-alphanumeric characters", () => {
      expect(toKebabCase("user@auth!")).toBe("userauth");
    });
  });

  describe("groupFiles", () => {
    it("should return an empty array for empty input", () => {
      expect(groupFiles([])).toEqual([]);
    });

    it("should return an empty array when all files are binary", () => {
      const files = [
        makeFile("assets/logo.png", true),
        makeFile("assets/icon.ico", true),
      ];
      expect(groupFiles(files)).toEqual([]);
    });

    it("should filter out binary files", () => {
      const files = [
        makeFile("user/controller.ts"),
        makeFile("user/service.ts"),
        makeFile("assets/logo.png", true),
      ];
      const groups = groupFiles(files);
      const allGroupedFiles = groups.flatMap((g) => g.files);
      expect(allGroupedFiles.every((f) => !f.isBinary)).toBe(true);
    });

    // ── Feature vertical grouping ───────────────────────────────────

    it("should group files by common directory into feature verticals", () => {
      const files = [
        makeFile("user/controller.ts"),
        makeFile("user/service.ts"),
        makeFile("user/model.ts"),
        makeFile("order/controller.ts"),
        makeFile("order/service.ts"),
      ];
      const groups = groupFiles(files);

      const userGroup = groups.find((g) => g.label === "User");
      expect(userGroup).toBeDefined();
      expect(userGroup!.type).toBe("vertical");
      expect(userGroup!.files).toHaveLength(3);

      const orderGroup = groups.find((g) => g.label === "Order");
      expect(orderGroup).toBeDefined();
      expect(orderGroup!.type).toBe("vertical");
      expect(orderGroup!.files).toHaveLength(2);
    });

    it("should set feature group id with '-feature' suffix", () => {
      const files = [
        makeFile("user/controller.ts"),
        makeFile("user/service.ts"),
      ];
      const groups = groupFiles(files);
      const userGroup = groups.find((g) => g.label === "User");
      expect(userGroup!.id).toBe("user-feature");
    });

    it("should set correct directory for feature groups", () => {
      const files = [
        makeFile("user/controller.ts"),
        makeFile("user/service.ts"),
      ];
      const groups = groupFiles(files);
      const userGroup = groups.find((g) => g.label === "User");
      expect(userGroup!.directory).toBe("user");
    });

    // ── Architectural layer grouping ─────────────────────────────────

    it("should group files by layer suffix when not in a feature directory", () => {
      const files = [
        makeFile("user.controller.ts"),
        makeFile("order.controller.ts"),
        makeFile("product.service.ts"),
        makeFile("auth.service.ts"),
      ];
      const groups = groupFiles(files);

      const controllerGroup = groups.find((g) => g.label === "Controllers");
      expect(controllerGroup).toBeDefined();
      expect(controllerGroup!.type).toBe("horizontal");
      expect(controllerGroup!.files).toHaveLength(2);

      const serviceGroup = groups.find((g) => g.label === "Services");
      expect(serviceGroup).toBeDefined();
      expect(serviceGroup!.type).toBe("horizontal");
      expect(serviceGroup!.files).toHaveLength(2);
    });

    it("should set layer group id with '-layer' suffix", () => {
      const files = [
        makeFile("user.controller.ts"),
        makeFile("order.controller.ts"),
      ];
      const groups = groupFiles(files);
      const controllerGroup = groups.find((g) => g.label === "Controllers");
      expect(controllerGroup!.id).toBe("controllers-layer");
    });

    it("should detect layers by directory name", () => {
      const files = [
        makeFile("controllers/user.ts"),
        makeFile("controllers/order.ts"),
      ];
      const groups = groupFiles(files);

      const controllerGroup = groups.find((g) => g.label === "Controllers");
      expect(controllerGroup).toBeDefined();
      expect(controllerGroup!.type).toBe("horizontal");
      expect(controllerGroup!.files).toHaveLength(2);
    });

    it("should detect .model suffix as Models layer", () => {
      const files = [
        makeFile("user.model.ts"),
        makeFile("order.model.ts"),
      ];
      const groups = groupFiles(files);
      const modelGroup = groups.find((g) => g.label === "Models");
      expect(modelGroup).toBeDefined();
      expect(modelGroup!.type).toBe("horizontal");
    });

    it("should detect .repository suffix as Repositories layer", () => {
      const files = [
        makeFile("user.repository.ts"),
        makeFile("order.repository.ts"),
      ];
      const groups = groupFiles(files);
      const repoGroup = groups.find((g) => g.label === "Repositories");
      expect(repoGroup).toBeDefined();
      expect(repoGroup!.type).toBe("horizontal");
    });

    it("should detect .test suffix as Tests layer", () => {
      const files = [
        makeFile("user.test.ts"),
        makeFile("order.test.ts"),
      ];
      const groups = groupFiles(files);
      const testGroup = groups.find((g) => g.label === "Tests");
      expect(testGroup).toBeDefined();
      expect(testGroup!.type).toBe("horizontal");
    });

    it("should detect .spec suffix as Tests layer", () => {
      const files = [
        makeFile("user.spec.ts"),
        makeFile("order.spec.ts"),
      ];
      const groups = groupFiles(files);
      const testGroup = groups.find((g) => g.label === "Tests");
      expect(testGroup).toBeDefined();
    });

    it("should detect .util suffix as Utilities layer", () => {
      const files = [
        makeFile("string.util.ts"),
        makeFile("date.util.ts"),
      ];
      const groups = groupFiles(files);
      const utilGroup = groups.find((g) => g.label === "Utilities");
      expect(utilGroup).toBeDefined();
    });

    it("should detect .dto suffix as DTOs layer", () => {
      const files = [
        makeFile("user.dto.ts"),
        makeFile("order.dto.ts"),
      ];
      const groups = groupFiles(files);
      const dtoGroup = groups.find((g) => g.label === "DTOs");
      expect(dtoGroup).toBeDefined();
    });

    it("should detect .middleware suffix as Middleware layer", () => {
      const files = [
        makeFile("auth.middleware.ts"),
        makeFile("logging.middleware.ts"),
      ];
      const groups = groupFiles(files);
      const mwGroup = groups.find((g) => g.label === "Middleware");
      expect(mwGroup).toBeDefined();
    });

    it("should detect .route suffix as Routes layer", () => {
      const files = [
        makeFile("user.route.ts"),
        makeFile("order.route.ts"),
      ];
      const groups = groupFiles(files);
      const routeGroup = groups.find((g) => g.label === "Routes");
      expect(routeGroup).toBeDefined();
    });

    it("should detect .component suffix as Components layer", () => {
      const files = [
        makeFile("header.component.ts"),
        makeFile("footer.component.ts"),
      ];
      const groups = groupFiles(files);
      const compGroup = groups.find((g) => g.label === "Components");
      expect(compGroup).toBeDefined();
    });

    it("should detect .hook suffix as Hooks layer", () => {
      const files = [
        makeFile("useAuth.hook.ts"),
        makeFile("useUser.hook.ts"),
      ];
      const groups = groupFiles(files);
      const hookGroup = groups.find((g) => g.label === "Hooks");
      expect(hookGroup).toBeDefined();
    });

    // ── Priority: feature over layer ─────────────────────────────────

    it("should prefer feature grouping over layer grouping", () => {
      const files = [
        makeFile("user/user.controller.ts"),
        makeFile("user/user.service.ts"),
        makeFile("user/user.model.ts"),
      ];
      const groups = groupFiles(files);

      // All three should be in the "User" feature group, not split
      // across Controllers/Services/Models layers
      const userGroup = groups.find((g) => g.label === "User");
      expect(userGroup).toBeDefined();
      expect(userGroup!.type).toBe("vertical");
      expect(userGroup!.files).toHaveLength(3);

      // No layer groups should exist
      expect(groups.find((g) => g.label === "Controllers")).toBeUndefined();
      expect(groups.find((g) => g.label === "Services")).toBeUndefined();
      expect(groups.find((g) => g.label === "Models")).toBeUndefined();
    });

    // ── Each file in at most one group ───────────────────────────────

    it("should ensure each file appears in at most one group", () => {
      const files = [
        makeFile("user/controller.ts"),
        makeFile("user/service.ts"),
        makeFile("order/controller.ts"),
        makeFile("order/service.ts"),
        makeFile("index.ts"),
        makeFile("config.ts"),
      ];
      const groups = groupFiles(files);

      const allPaths = groups.flatMap((g) => g.files.map((f) => f.path));
      const uniquePaths = new Set(allPaths);
      expect(allPaths.length).toBe(uniquePaths.size);
    });

    // ── Catch-all "Other" group ──────────────────────────────────────

    it("should put ungrouped files into an 'Other' group", () => {
      const files = [
        makeFile("index.ts"),
        makeFile("main.ts"),
      ];
      const groups = groupFiles(files);

      const otherGroup = groups.find((g) => g.id === "other");
      expect(otherGroup).toBeDefined();
      expect(otherGroup!.label).toBe("Other");
      expect(otherGroup!.files).toHaveLength(2);
    });

    it("should not create 'Other' group when all files are grouped", () => {
      const files = [
        makeFile("user/controller.ts"),
        makeFile("user/service.ts"),
        makeFile("order/controller.ts"),
        makeFile("order/service.ts"),
      ];
      const groups = groupFiles(files);
      expect(groups.find((g) => g.id === "other")).toBeUndefined();
    });

    // ── Single-file groups ───────────────────────────────────────────

    it("should not create feature groups with only one file", () => {
      const files = [
        makeFile("user/controller.ts"),
        // only one file in "user" directory — not enough for a feature group
        makeFile("index.ts"),
        makeFile("main.ts"),
      ];
      const groups = groupFiles(files);

      // "user" should NOT be a feature group (only 1 file)
      expect(groups.find((g) => g.label === "User")).toBeUndefined();
    });

    it("should not create layer groups with only one file", () => {
      const files = [
        makeFile("user.controller.ts"),
        // only one controller — not enough for a layer group
        makeFile("index.ts"),
        makeFile("main.ts"),
      ];
      const groups = groupFiles(files);

      // Controllers layer should NOT exist (only 1 file)
      expect(groups.find((g) => g.label === "Controllers")).toBeUndefined();
    });

    // ── Sorting ──────────────────────────────────────────────────────

    it("should sort groups: verticals first, then horizontals", () => {
      const files = [
        makeFile("user/a.ts"),
        makeFile("user/b.ts"),
        makeFile("user.controller.ts"),
        makeFile("order.controller.ts"),
      ];
      const groups = groupFiles(files);

      const verticals = groups.filter((g) => g.type === "vertical");
      const horizontals = groups.filter((g) => g.type === "horizontal");

      // All verticals should appear before all horizontals
      if (verticals.length > 0 && horizontals.length > 0) {
        const lastVerticalIndex = groups.findIndex(
          (g) => g === verticals[verticals.length - 1],
        );
        const firstHorizontalIndex = groups.findIndex(
          (g) => g === horizontals[0],
        );
        expect(lastVerticalIndex).toBeLessThan(firstHorizontalIndex);
      }
    });

    it("should place 'Other' group last within verticals", () => {
      const files = [
        makeFile("user/a.ts"),
        makeFile("user/b.ts"),
        makeFile("index.ts"),
        makeFile("main.ts"),
      ];
      const groups = groupFiles(files);

      const otherGroup = groups.find((g) => g.id === "other");
      expect(otherGroup).toBeDefined();
      expect(groups[groups.length - 1].id).toBe("other");
    });

    // ── FileGroup structure validation ───────────────────────────────

    it("should produce FileGroup objects with all required fields", () => {
      const files = [
        makeFile("user/controller.ts"),
        makeFile("user/service.ts"),
      ];
      const groups = groupFiles(files);

      for (const group of groups) {
        expect(group).toHaveProperty("id");
        expect(group).toHaveProperty("label");
        expect(group).toHaveProperty("type");
        expect(group).toHaveProperty("files");
        expect(group).toHaveProperty("directory");
        expect(typeof group.id).toBe("string");
        expect(typeof group.label).toBe("string");
        expect(["vertical", "horizontal"]).toContain(group.type);
        expect(Array.isArray(group.files)).toBe(true);
        expect(group.files.length).toBeGreaterThan(0);
        expect(typeof group.directory).toBe("string");
      }
    });

    it("should sort files within each group by relative path", () => {
      const files = [
        makeFile("user/service.ts"),
        makeFile("user/controller.ts"),
        makeFile("user/model.ts"),
      ];
      const groups = groupFiles(files);
      const userGroup = groups.find((g) => g.label === "User");
      expect(userGroup).toBeDefined();
      const paths = userGroup!.files.map((f) => f.path);
      const sorted = [...paths].sort();
      expect(paths).toEqual(sorted);
    });

    // ── Complex scenario ─────────────────────────────────────────────

    it("should handle a realistic project structure", () => {
      const files = [
        makeFile("user/user.controller.ts"),
        makeFile("user/user.service.ts"),
        makeFile("user/user.model.ts"),
        makeFile("order/order.controller.ts"),
        makeFile("order/order.service.ts"),
        makeFile("product/product.controller.ts"),
        makeFile("product/product.service.ts"),
        makeFile("product/product.model.ts"),
        makeFile("index.ts"),
        makeFile("app.ts"),
        makeFile("assets/logo.png", true),
      ];
      const groups = groupFiles(files);

      // Binary files excluded
      const allGroupedFiles = groups.flatMap((g) => g.files);
      expect(allGroupedFiles.every((f) => !f.isBinary)).toBe(true);

      // Feature groups
      expect(groups.find((g) => g.label === "User")).toBeDefined();
      expect(groups.find((g) => g.label === "Order")).toBeDefined();
      expect(groups.find((g) => g.label === "Product")).toBeDefined();

      // Root files in "Other"
      const otherGroup = groups.find((g) => g.id === "other");
      expect(otherGroup).toBeDefined();
      expect(otherGroup!.files.map((f) => f.path)).toContain("index.ts");
      expect(otherGroup!.files.map((f) => f.path)).toContain("app.ts");

      // Each file in at most one group
      const paths = allGroupedFiles.map((f) => f.path);
      expect(paths.length).toBe(new Set(paths).size);

      // Total text files accounted for
      expect(allGroupedFiles.length).toBe(10);
    });

    // ── Mixed feature and layer ──────────────────────────────────────

    it("should separate files into features and layers correctly in mixed scenarios", () => {
      const files = [
        // Feature files (in directories)
        makeFile("auth/login.ts"),
        makeFile("auth/register.ts"),
        // Layer files (root level with suffixes)
        makeFile("user.controller.ts"),
        makeFile("order.controller.ts"),
        // Root files
        makeFile("index.ts"),
        makeFile("main.ts"),
      ];
      const groups = groupFiles(files);

      const authGroup = groups.find((g) => g.label === "Auth");
      expect(authGroup).toBeDefined();
      expect(authGroup!.type).toBe("vertical");
      expect(authGroup!.files).toHaveLength(2);

      const controllerGroup = groups.find((g) => g.label === "Controllers");
      expect(controllerGroup).toBeDefined();
      expect(controllerGroup!.type).toBe("horizontal");
      expect(controllerGroup!.files).toHaveLength(2);

      const otherGroup = groups.find((g) => g.id === "other");
      expect(otherGroup).toBeDefined();
      expect(otherGroup!.files).toHaveLength(2);
    });

    // ── Label formatting ─────────────────────────────────────────────

    it("should capitalize feature labels properly", () => {
      const files = [
        makeFile("user-auth/login.ts"),
        makeFile("user-auth/register.ts"),
      ];
      const groups = groupFiles(files);
      const group = groups.find((g) => g.type === "vertical");
      expect(group).toBeDefined();
      expect(group!.label).toBe("User Auth");
    });

    // ── Layer detection by directory (files in layer directories) ────

    it("should group files in layer directories as horizontal", () => {
      const files = [
        makeFile("services/user.ts"),
        makeFile("services/order.ts"),
        makeFile("models/user.ts"),
        makeFile("models/order.ts"),
      ];
      const groups = groupFiles(files);

      // These are in layer directories, so they should become
      // horizontal groups since no deeper feature directory exists.
      // However, they are first checked for feature (directory segment),
      // and "services" and "models" are layer directories, so they
      // should end up in layer groups.
      const serviceGroup = groups.find((g) => g.label === "Services");
      const modelGroup = groups.find((g) => g.label === "Models");

      expect(serviceGroup).toBeDefined();
      expect(modelGroup).toBeDefined();
      expect(serviceGroup!.type).toBe("horizontal");
      expect(modelGroup!.type).toBe("horizontal");
    });
  });
});
