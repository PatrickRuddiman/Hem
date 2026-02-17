import { describe, it, expect, afterEach } from "vitest";
import {
  contentToVector,
  hashContent,
  slugify,
  extractConcepts,
} from "../../../src/dedup.js";
import { cleanupTempDirs } from "./_helpers.js";

afterEach(cleanupTempDirs);

describe("dedup", () => {
  // ── contentToVector ─────────────────────────────────────────────────

  describe("contentToVector", () => {
    it("should produce a vector of 128 dimensions", () => {
      const vector = contentToVector("hello world");

      expect(vector).toHaveLength(128);
    });

    it("should produce values in range [-1, 1]", () => {
      const vector = contentToVector("test content");

      for (const value of vector) {
        expect(value).toBeGreaterThanOrEqual(-1);
        expect(value).toBeLessThanOrEqual(1);
      }
    });

    it("should produce deterministic vectors for identical content", () => {
      const v1 = contentToVector("same content");
      const v2 = contentToVector("same content");

      expect(v1).toEqual(v2);
    });

    it("should produce different vectors for different content", () => {
      const v1 = contentToVector("content A");
      const v2 = contentToVector("content B");

      expect(v1).not.toEqual(v2);
    });
  });

  // ── hashContent ─────────────────────────────────────────────────────

  describe("hashContent", () => {
    it("should return a hex string", () => {
      const hash = hashContent("hello");

      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it("should produce consistent hashes", () => {
      const h1 = hashContent("test");
      const h2 = hashContent("test");

      expect(h1).toBe(h2);
    });

    it("should produce different hashes for different content", () => {
      const h1 = hashContent("content A");
      const h2 = hashContent("content B");

      expect(h1).not.toBe(h2);
    });
  });

  // ── slugify ──────────────────────────────────────────────────────────

  describe("slugify", () => {
    it("should convert heading to lowercase kebab-case", () => {
      expect(slugify("User Model")).toBe("user-model");
    });

    it("should handle single-word headings", () => {
      expect(slugify("Overview")).toBe("overview");
    });

    it("should replace non-alphanumeric characters with dashes", () => {
      expect(slugify("API & Configuration!")).toBe("api-configuration");
    });

    it("should strip leading and trailing dashes", () => {
      expect(slugify("  Overview  ")).toBe("overview");
    });

    it("should collapse multiple non-alphanumeric chars into a single dash", () => {
      expect(slugify("Auth -- Setup")).toBe("auth-setup");
    });

    it("should handle headings with numbers", () => {
      expect(slugify("Step 1 Configuration")).toBe("step-1-configuration");
    });

    it("should return empty string for empty input", () => {
      expect(slugify("")).toBe("");
    });
  });

  // ── extractConcepts ────────────────────────────────────────────────

  describe("extractConcepts", () => {
    it("should extract PascalCase identifiers", () => {
      const concepts = extractConcepts("The UserService handles user creation.");

      expect(concepts).toContain("UserService");
    });

    it("should extract camelCase identifiers", () => {
      const concepts = extractConcepts("Call getUser to retrieve the user.");

      expect(concepts).toContain("getUser");
    });

    it("should extract backtick-wrapped terms", () => {
      const concepts = extractConcepts("Use `AuthState` for auth detection.");

      expect(concepts).toContain("AuthState");
    });

    it("should extract capitalised multi-word terms", () => {
      const concepts = extractConcepts("The Data Model defines all entities.");

      expect(concepts).toContain("Data Model");
    });

    it("should deduplicate concepts", () => {
      const concepts = extractConcepts(
        "The UserService calls UserService again.",
      );

      const userServiceCount = concepts.filter((c) => c === "UserService").length;
      expect(userServiceCount).toBe(1);
    });

    it("should extract multiple concept types from the same content", () => {
      const concepts = extractConcepts(
        "The `AuthState` in UserService handles the handleAuth function for Data Model.",
      );

      expect(concepts).toContain("AuthState");
      expect(concepts).toContain("UserService");
      expect(concepts).toContain("handleAuth");
      expect(concepts).toContain("Data Model");
    });

    it("should return empty array when no concepts found", () => {
      const concepts = extractConcepts("simple text with no identifiers");

      expect(concepts).toEqual([]);
    });

    it("should ignore single-character backtick terms", () => {
      const concepts = extractConcepts("Use `x` for the variable.");

      expect(concepts).not.toContain("x");
    });

    it("should handle backtick terms with dots", () => {
      const concepts = extractConcepts("Call `user.getName()` to get the name.");

      expect(concepts).toContain("user.getName()");
    });
  });
});
