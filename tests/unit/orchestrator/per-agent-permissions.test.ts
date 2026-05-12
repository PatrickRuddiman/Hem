import { describe, it, expect, vi, beforeEach } from "vitest";
import { OpenCodeProvider } from "../../../src/providers/index.js";
import { READ_ONLY_BASH, ORG_AGENT_BASH, WRITING_AGENT_BASH } from "../../../src/providers/opencode.js";
import { makeModel, makeMockFactory, mockFindPort } from "./_helpers.js";

/*
 * Tests for per-agent permission profiles via OpenCodeProvider (T007)
 *
 * Verifies that:
 *   - OpenCodeProvider configures per-agent permission overrides
 *   - The global baseline remains deny-all (edit, bash, webfetch)
 *   - Each agent has the correct permission profile:
 *     hem-explore: edit deny,  bash READ_ONLY_BASH,     webfetch allow
 *     hem-doc:     edit allow, bash WRITING_AGENT_BASH, webfetch allow, external_directory allow
 *     hem-arch:    edit allow, bash WRITING_AGENT_BASH, webfetch allow, external_directory allow
 *     hem-index:   edit allow, bash WRITING_AGENT_BASH, webfetch allow, external_directory allow
 *     hem-org:     edit allow, bash ORG_AGENT_BASH,     webfetch allow, external_directory allow
 *     hem-xref:    edit allow, bash WRITING_AGENT_BASH, webfetch allow, external_directory allow
 *     hem-group:   edit deny,  bash READ_ONLY_BASH,     webfetch deny
 *   - Exactly 6 agent profiles are configured
 *
 * Reference: plan.md lines 172-251.
 */

// Mock fs/promises (needed because generateDocumentation is in same module)
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue("file content"),
}));

/** Helper to extract the config passed to createOpencode from the mock factory. */
function getFactoryConfig(factory: ReturnType<typeof makeMockFactory>) {
  return (factory as ReturnType<typeof vi.fn>).mock.calls[0]![0].config;
}

describe("orchestrator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("per-agent permission profiles (T007)", () => {
    it("passes an agent config object to createOpencode", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent).toBeDefined();
      expect(typeof config.agent).toBe("object");
    });

    it("configures exactly 7 agent profiles", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const agentNames = Object.keys(config.agent);
      expect(agentNames).toHaveLength(7);
    });

    it("configures the correct 7 agent names", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const agentNames = Object.keys(config.agent).sort();
      expect(agentNames).toEqual([
        "hem-arch",
        "hem-doc",
        "hem-explore",
        "hem-group",
        "hem-index",
        "hem-org",
        "hem-xref",
      ]);
    });

    // ── Global baseline ──────────────────────────────────────────────

    it("keeps global permission.edit as 'deny'", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.permission.edit).toBe("deny");
    });

    it("keeps global permission.bash as 'deny'", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.permission.bash).toBe("deny");
    });

    it("keeps global permission.webfetch as 'deny'", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.permission.webfetch).toBe("deny");
    });

    // ── hem-explore ──────────────────────────────────────────────

    it("hem-explore: edit is deny", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-explore"].permission.edit).toBe("deny");
    });

    it("hem-explore: bash is READ_ONLY_BASH", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-explore"].permission.bash).toEqual(READ_ONLY_BASH);
    });

    it("hem-explore: webfetch is allow", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-explore"].permission.webfetch).toBe("allow");
    });

    // ── hem-doc ──────────────────────────────────────────────────

    it("hem-doc: edit is allow (writing agent)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-doc"].permission.edit).toBe("allow");
    });

    it("hem-doc: bash is WRITING_AGENT_BASH", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-doc"].permission.bash).toEqual(WRITING_AGENT_BASH);
    });

    it("hem-doc: webfetch is allow", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-doc"].permission.webfetch).toBe("allow");
    });

    it("hem-doc: external_directory is allow (flat string)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-doc"].permission.external_directory).toBe("allow");
    });

    // ── hem-arch ─────────────────────────────────────────────────

    it("hem-arch: edit is allow (writing agent)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-arch"].permission.edit).toBe("allow");
    });

    it("hem-arch: bash is WRITING_AGENT_BASH", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-arch"].permission.bash).toEqual(WRITING_AGENT_BASH);
    });

    it("hem-arch: webfetch is allow", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-arch"].permission.webfetch).toBe("allow");
    });

    it("hem-arch: external_directory is allow (flat string)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-arch"].permission.external_directory).toBe("allow");
    });

    // ── hem-org ──────────────────────────────────────────────────

    it("hem-org: edit is allow (writing agent)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-org"].permission.edit).toBe("allow");
    });

    it("hem-org: bash is ORG_AGENT_BASH (READ_ONLY_BASH + rm)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-org"].permission.bash).toEqual(ORG_AGENT_BASH);
    });

    it("hem-org: webfetch is allow", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-org"].permission.webfetch).toBe("allow");
    });

    it("hem-org: external_directory is allow (flat string)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-org"].permission.external_directory).toBe("allow");
    });

    // ── hem-xref ─────────────────────────────────────────────────

    it("hem-xref: edit is allow (writing agent)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-xref"].permission.edit).toBe("allow");
    });

    it("hem-xref: external_directory is allow (flat string)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-xref"].permission.external_directory).toBe("allow");
    });

    // ── hem-group ────────────────────────────────────────────────

    it("hem-group: edit is deny", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-group"].permission.edit).toBe("deny");
    });

    it("hem-group: bash is READ_ONLY_BASH", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-group"].permission.bash).toEqual(READ_ONLY_BASH);
    });

    it("hem-group: webfetch is deny", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hem-group"].permission.webfetch).toBe("deny");
    });

    // ── Cross-cutting checks ─────────────────────────────────────────

    it("writing agents (doc, arch, org, xref) have edit: allow", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const writingAgents = ["hem-doc", "hem-arch", "hem-org", "hem-xref"];
      for (const name of writingAgents) {
        expect(
          config.agent[name].permission.edit,
          `${name} should have edit: allow`,
        ).toBe("allow");
      }
    });

    it("read-only agents (explore, group) have edit: deny", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const readOnlyAgents = ["hem-explore", "hem-group"];
      for (const name of readOnlyAgents) {
        expect(
          config.agent[name].permission.edit,
          `${name} should have edit: deny`,
        ).toBe("deny");
      }
    });

    it("agents with webfetch: allow are exactly explore, doc, arch, org, xref", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const webfetchAllowed = Object.entries(config.agent)
        .filter(
          ([, agentConfig]) =>
            (agentConfig as { permission: { webfetch: string } }).permission.webfetch === "allow",
        )
        .map(([name]) => name)
        .sort();

      expect(webfetchAllowed).toEqual([
        "hem-arch",
        "hem-doc",
        "hem-explore",
        "hem-index",
        "hem-org",
        "hem-xref",
      ]);
    });

    it("each agent class has the right bash profile", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      // Read-only agents: hem-explore (read-only analysis) + hem-group (grouping).
      for (const name of ["hem-explore", "hem-group"]) {
        const bash = (config.agent[name] as { permission: { bash: unknown } }).permission.bash;
        expect(bash, `${name} should have READ_ONLY_BASH`).toEqual(READ_ONLY_BASH);
      }
      // Writing agents: hem-doc / hem-arch / hem-index / hem-xref get
      // WRITING_AGENT_BASH so they can mkdir their per-group subfolder.
      for (const name of ["hem-doc", "hem-arch", "hem-index", "hem-xref"]) {
        const bash = (config.agent[name] as { permission: { bash: unknown } }).permission.bash;
        expect(bash, `${name} should have WRITING_AGENT_BASH`).toEqual(WRITING_AGENT_BASH);
      }
      // hem-org gets its own superset.
      expect(config.agent["hem-org"].permission.bash).toEqual(ORG_AGENT_BASH);
    });

    it("hem-org has ORG_AGENT_BASH for bash (READ_ONLY_BASH + rm)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const orgBash = config.agent["hem-org"].permission.bash;
      expect(orgBash).toEqual(ORG_AGENT_BASH);
      // ORG_AGENT_BASH extends READ_ONLY_BASH with rm
      expect(orgBash["rm *"]).toBe("allow");
      // Verify it still has the read-only commands
      expect(orgBash["cat *"]).toBe("allow");
      expect(orgBash["*"]).toBe("deny");
    });

    it("writing agents have external_directory: allow (flat string)", async () => {
      const factory = makeMockFactory();
      await OpenCodeProvider.create({ model: makeModel(), destinationPath: "/project/docs" }, factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const writingAgents = ["hem-doc", "hem-arch", "hem-org", "hem-xref"];
      for (const name of writingAgents) {
        expect(
          config.agent[name].permission.external_directory,
          `${name} should have external_directory: allow`,
        ).toBe("allow");
      }
    });
  });
});
