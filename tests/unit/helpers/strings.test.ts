import { describe, it, expect } from "vitest";
import { toKebabCase, toSlug, dirToHeading, fileToTitle } from "../../../src/helpers/strings.js";

describe("helpers/strings", () => {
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

    it("should convert simple names to kebab-case", () => {
      expect(toKebabCase("Database Connectivity")).toBe("database-connectivity");
    });

    it("should handle single words", () => {
      expect(toKebabCase("Authentication")).toBe("authentication");
    });

    it("should convert uppercase names", () => {
      expect(toKebabCase("DEPLOYMENT ISSUES")).toBe("deployment-issues");
    });

    it("should handle names with special characters", () => {
      expect(toKebabCase("Database (Primary)")).toBe("database-primary");
    });

    it("should strip leading and trailing hyphens from padded input", () => {
      expect(toKebabCase("  --hello-world--  ")).toBe("hello-world");
    });

    it("should collapse multiple non-alphanumeric characters to single hyphen", () => {
      expect(toKebabCase("foo   bar___baz")).toBe("foo-bar-baz");
    });

    it("should handle empty string", () => {
      expect(toKebabCase("")).toBe("");
    });

    it("should handle whitespace-only string", () => {
      expect(toKebabCase("   ")).toBe("");
    });

    it("should handle names with numbers", () => {
      expect(toKebabCase("Redis 6 Cluster")).toBe("redis-6-cluster");
    });
  });

  describe("toSlug", () => {
    it("converts 'Related Files' to 'related-files'", () => {
      expect(toSlug("Related Files")).toBe("related-files");
    });

    it("converts 'Hello World' to 'hello-world'", () => {
      expect(toSlug("Hello World")).toBe("hello-world");
    });

    it("handles special characters", () => {
      expect(toSlug("Hello (World)!")).toBe("hello-world");
    });

    it("handles empty string", () => {
      expect(toSlug("")).toBe("");
    });

    it("handles multiple spaces as single hyphens", () => {
      expect(toSlug("hello   world")).toBe("hello-world");
    });

    it("collapses multiple hyphens", () => {
      expect(toSlug("hello---world")).toBe("hello-world");
    });

    it("strips leading and trailing hyphens", () => {
      expect(toSlug("-hello-world-")).toBe("hello-world");
    });
  });

  describe("dirToHeading", () => {
    it("converts 'user-auth' to 'User Auth'", () => {
      expect(dirToHeading("user-auth")).toBe("User Auth");
    });

    it("converts 'api' to 'Api'", () => {
      expect(dirToHeading("api")).toBe("Api");
    });

    it("converts 'user-auth-module' to 'User Auth Module'", () => {
      expect(dirToHeading("user-auth-module")).toBe("User Auth Module");
    });

    it("handles empty string", () => {
      expect(dirToHeading("")).toBe("");
    });

    it("capitalizes single word", () => {
      expect(dirToHeading("controllers")).toBe("Controllers");
    });
  });

  describe("fileToTitle", () => {
    it("should convert kebab-case filename to Title Case", () => {
      expect(fileToTitle("user-authentication.md")).toBe("User Authentication");
    });

    it("should uppercase known acronyms like LLM", () => {
      expect(fileToTitle("llm-grouping-agent.md")).toBe("LLM Grouping Agent");
    });

    it("should uppercase CLI", () => {
      expect(fileToTitle("cli-entry-point.md")).toBe("CLI Entry Point");
    });

    it("should uppercase SDK", () => {
      expect(fileToTitle("sdk-integration.md")).toBe("SDK Integration");
    });

    it("should uppercase SSE", () => {
      expect(fileToTitle("sse-relay-lifecycle.md")).toBe("SSE Relay Lifecycle");
    });

    it("should uppercase MCP", () => {
      expect(fileToTitle("mcp-server.md")).toBe("MCP Server");
    });

    it("should uppercase API", () => {
      expect(fileToTitle("api-endpoints.md")).toBe("API Endpoints");
    });

    it("should handle OpenCode special casing", () => {
      expect(fileToTitle("opencode-server.md")).toBe("OpenCode Server");
    });

    it("should strip directory prefix", () => {
      expect(fileToTitle("features/user-authentication.md")).toBe("User Authentication");
    });

    it("should handle deeply nested paths", () => {
      expect(fileToTitle("a/b/c/my-file.md")).toBe("My File");
    });

    it("should handle single word filenames", () => {
      expect(fileToTitle("overview.md")).toBe("Overview");
    });

    it("should handle multiple acronyms in one filename", () => {
      expect(fileToTitle("llm-api-sdk.md")).toBe("LLM API SDK");
    });
  });
});
