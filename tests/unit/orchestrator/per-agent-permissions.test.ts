import { describe, it, expect, vi, beforeEach } from "vitest";
import { createOrchestrator, READ_ONLY_BASH } from "../../../src/orchestrator.js";
import { makeModel, makeOptions, makeMockFactory, mockFindPort } from "./_helpers.js";

/*
 * Tests for src/orchestrator.ts — per-agent permission profiles (T007)
 *
 * Verifies that:
 *   - createOrchestrator configures per-agent permission overrides
 *   - The global baseline remains deny-all (edit, bash, webfetch)
 *   - Each of the 6 agents has the correct permission profile:
 *     hemline-explore: edit deny, bash READ_ONLY_BASH, webfetch allow
 *     hemline-doc:     edit deny, bash READ_ONLY_BASH, webfetch allow
 *     hemline-arch:    edit deny, bash READ_ONLY_BASH, webfetch allow
 *     hemline-group:   edit deny, bash READ_ONLY_BASH, webfetch deny
 *     hemline-dedup:   edit deny, bash deny,           webfetch deny
 *     hemline-merge:   edit deny, bash READ_ONLY_BASH, webfetch deny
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
        "hemline-dedup",
        "hemline-doc",
        "hemline-explore",
        "hemline-group",
        "hemline-merge",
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

    it("hemline-doc: edit is deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-doc"].permission.edit).toBe("deny");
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

    // ── hemline-arch ─────────────────────────────────────────────────

    it("hemline-arch: edit is deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-arch"].permission.edit).toBe("deny");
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

    // ── hemline-dedup ────────────────────────────────────────────────

    it("hemline-dedup: edit is deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-dedup"].permission.edit).toBe("deny");
    });

    it("hemline-dedup: bash is deny (no filesystem access)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-dedup"].permission.bash).toBe("deny");
    });

    it("hemline-dedup: webfetch is deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-dedup"].permission.webfetch).toBe("deny");
    });

    // ── hemline-merge ────────────────────────────────────────────────

    it("hemline-merge: edit is deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-merge"].permission.edit).toBe("deny");
    });

    it("hemline-merge: bash is READ_ONLY_BASH", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-merge"].permission.bash).toEqual(READ_ONLY_BASH);
    });

    it("hemline-merge: webfetch is deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      expect(config.agent["hemline-merge"].permission.webfetch).toBe("deny");
    });

    // ── Cross-cutting checks ─────────────────────────────────────────

    it("all agents have edit set to deny", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      for (const [name, agentConfig] of Object.entries(config.agent)) {
        expect(
          (agentConfig as { permission: { edit: string } }).permission.edit,
          `${name} should have edit: deny`,
        ).toBe("deny");
      }
    });

    it("agents with webfetch: allow are exactly explore, doc, arch", async () => {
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
      ]);
    });

    it("agents with READ_ONLY_BASH are exactly explore, doc, arch, group, merge", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const bashReadOnly = Object.entries(config.agent)
        .filter(([, agentConfig]) => {
          const bash = (agentConfig as { permission: { bash: unknown } }).permission.bash;
          return typeof bash === "object" && bash !== null;
        })
        .map(([name]) => name)
        .sort();

      expect(bashReadOnly).toEqual([
        "hemline-arch",
        "hemline-doc",
        "hemline-explore",
        "hemline-group",
        "hemline-merge",
      ]);
    });

    it("only hemline-dedup has bash set to deny (no filesystem access)", async () => {
      const factory = makeMockFactory();
      await createOrchestrator(makeModel(), makeOptions(), factory, mockFindPort);

      const config = getFactoryConfig(factory);
      const bashDenied = Object.entries(config.agent)
        .filter(
          ([, agentConfig]) =>
            (agentConfig as { permission: { bash: unknown } }).permission.bash === "deny",
        )
        .map(([name]) => name);

      expect(bashDenied).toEqual(["hemline-dedup"]);
    });
  });
});
