import { describe, it, expect, vi, beforeEach } from "vitest";
import { createOrchestrator, READ_ONLY_BASH, ORG_AGENT_BASH } from "../../../src/orchestrator.js";
import { makeModel, makeOptions, makeMockFactory, mockFindPort } from "./_helpers.js";

/*
 * Tests for src/orchestrator.ts — per-agent permission profiles (T007)
 *
 * Verifies that:
 *   - createOrchestrator configures per-agent permission overrides
 *   - The global baseline remains deny-all (edit, bash, webfetch)
 *   - Each of the 6 agents has the correct permission profile:
 *     hemline-explore: edit deny,  bash READ_ONLY_BASH,  webfetch allow
 *     hemline-doc:     edit allow, bash READ_ONLY_BASH,  webfetch allow,  external_directory allow
 *     hemline-arch:    edit allow, bash READ_ONLY_BASH,  webfetch allow,  external_directory allow
 *     hemline-org:     edit allow, bash ORG_AGENT_BASH,  webfetch allow,  external_directory allow
 *     hemline-xref:    edit allow, bash READ_ONLY_BASH,  webfetch allow,  external_directory allow
 *     hemline-group:   edit deny,  bash READ_ONLY_BASH,  webfetch deny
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
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent).toBeDefined();
      expect(typeof config.agent).toBe("object");
    });

    it("configures exactly 6 agent profiles", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const agentNames = Object.keys(config.agent);
      expect(agentNames).toHaveLength(6);
    });

    it("configures the correct 6 agent names", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const agentNames = Object.keys(config.agent).sort();
      expect(agentNames).toEqual([
        "hemline-arch",
        "hemline-doc",
        "hemline-explore",
        "hemline-group",
        "hemline-org",
        "hemline-xref",
      ]);
    });

    // ── Global baseline ──────────────────────────────────────────────

    it("keeps global permission.edit as 'deny'", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.permission.edit).toBe("deny");
    });

    it("keeps global permission.bash as 'deny'", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.permission.bash).toBe("deny");
    });

    it("keeps global permission.webfetch as 'deny'", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.permission.webfetch).toBe("deny");
    });

    // ── hemline-explore ──────────────────────────────────────────────

    it("hemline-explore: edit is deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-explore"].permission.edit).toBe("deny");
    });

    it("hemline-explore: bash is READ_ONLY_BASH", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-explore"].permission.bash).toEqual(READ_ONLY_BASH);
    });

    it("hemline-explore: webfetch is allow", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-explore"].permission.webfetch).toBe("allow");
    });

    // ── hemline-doc ──────────────────────────────────────────────────

    it("hemline-doc: edit is allow (writing agent)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-doc"].permission.edit).toBe("allow");
    });

    it("hemline-doc: bash is READ_ONLY_BASH", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-doc"].permission.bash).toEqual(READ_ONLY_BASH);
    });

    it("hemline-doc: webfetch is allow", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-doc"].permission.webfetch).toBe("allow");
    });

    it("hemline-doc: external_directory is allow (flat string)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-doc"].permission.external_directory).toBe("allow");
    });

    // ── hemline-arch ─────────────────────────────────────────────────

    it("hemline-arch: edit is allow (writing agent)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-arch"].permission.edit).toBe("allow");
    });

    it("hemline-arch: bash is READ_ONLY_BASH", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-arch"].permission.bash).toEqual(READ_ONLY_BASH);
    });

    it("hemline-arch: webfetch is allow", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-arch"].permission.webfetch).toBe("allow");
    });

    it("hemline-arch: external_directory is allow (flat string)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-arch"].permission.external_directory).toBe("allow");
    });

    // ── hemline-org ──────────────────────────────────────────────────

    it("hemline-org: edit is allow (writing agent)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-org"].permission.edit).toBe("allow");
    });

    it("hemline-org: bash is ORG_AGENT_BASH (READ_ONLY_BASH + rm)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-org"].permission.bash).toEqual(ORG_AGENT_BASH);
    });

    it("hemline-org: webfetch is allow", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-org"].permission.webfetch).toBe("allow");
    });

    it("hemline-org: external_directory is allow (flat string)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-org"].permission.external_directory).toBe("allow");
    });

    // ── hemline-xref ─────────────────────────────────────────────────

    it("hemline-xref: edit is allow (writing agent)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-xref"].permission.edit).toBe("allow");
    });

    it("hemline-xref: external_directory is allow (flat string)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-xref"].permission.external_directory).toBe("allow");
    });

    // ── hemline-group ────────────────────────────────────────────────

    it("hemline-group: edit is deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-group"].permission.edit).toBe("deny");
    });

    it("hemline-group: bash is READ_ONLY_BASH", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-group"].permission.bash).toEqual(READ_ONLY_BASH);
    });

    it("hemline-group: webfetch is deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-group"].permission.webfetch).toBe("deny");
    });

    // ── Cross-cutting checks ─────────────────────────────────────────

    it("writing agents (doc, arch, org, xref) have edit: allow", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const writingAgents = ["hemline-doc", "hemline-arch", "hemline-org", "hemline-xref"];
      for (const name of writingAgents) {
        expect(
          config.agent[name].permission.edit,
          `${name} should have edit: allow`,
        ).toBe("allow");
      }
    });

    it("read-only agents (explore, group) have edit: deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const readOnlyAgents = ["hemline-explore", "hemline-group"];
      for (const name of readOnlyAgents) {
        expect(
          config.agent[name].permission.edit,
          `${name} should have edit: deny`,
        ).toBe("deny");
      }
    });

    it("agents with webfetch: allow are exactly explore, doc, arch, org, xref", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const webfetchAllowed = Object.entries(config.agent)
        .filter(
          ([, agentConfig]) =>
            (agentConfig as { permission: { webfetch: string } }).permission.webfetch === "allow",
        )
        .map(([name]) => name)
        .sort();

      expect(webfetchAllowed).toEqual([
        "hemline-arch",
        "hemline-doc",
        "hemline-explore",
        "hemline-org",
        "hemline-xref",
      ]);
    });

    it("all agents except hemline-org have READ_ONLY_BASH for bash", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      for (const [name, agentConfig] of Object.entries(config.agent)) {
        if (name === "hemline-org") continue;
        const bash = (agentConfig as { permission: { bash: unknown } }).permission.bash;
        expect(bash, `${name} should have READ_ONLY_BASH`).toEqual(READ_ONLY_BASH);
      }
    });

    it("hemline-org has ORG_AGENT_BASH for bash (READ_ONLY_BASH + rm)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const orgBash = config.agent["hemline-org"].permission.bash;
      expect(orgBash).toEqual(ORG_AGENT_BASH);
      // ORG_AGENT_BASH extends READ_ONLY_BASH with rm
      expect(orgBash["rm *"]).toBe("allow");
      // Verify it still has the read-only commands
      expect(orgBash["cat *"]).toBe("allow");
      expect(orgBash["*"]).toBe("deny");
    });

    it("writing agents have external_directory: allow (flat string)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const writingAgents = ["hemline-doc", "hemline-arch", "hemline-org", "hemline-xref"];
      for (const name of writingAgents) {
        expect(
          config.agent[name].permission.external_directory,
          `${name} should have external_directory: allow`,
        ).toBe("allow");
      }
    });
  });
});
