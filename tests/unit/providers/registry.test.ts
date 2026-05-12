/**
 * Tests for the provider registry in `src/providers/index.ts`.
 *
 * Verifies:
 *   - Known provider IDs route to the correct factory.
 *   - Aliases resolve to the same factory (`copilot` ↔ `github-copilot`).
 *   - Unknown provider IDs fall back to OpenCode.
 *   - `PROVIDER_REGISTRY` is frozen (compile-time + runtime).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock both provider classes so we observe which `.create()` is called
// without actually spawning servers.
vi.mock("../../../src/providers/opencode.js", () => ({
  OpenCodeProvider: { create: vi.fn().mockResolvedValue({ name: "opencode" }) },
  READ_ONLY_BASH: {},
  ORG_AGENT_BASH: {},
}));

vi.mock("../../../src/providers/copilot.js", () => ({
  CopilotProvider: { create: vi.fn().mockResolvedValue({ name: "copilot" }) },
}));

import { OpenCodeProvider } from "../../../src/providers/opencode.js";
import { CopilotProvider } from "../../../src/providers/copilot.js";
import {
  BACKBONES,
  PROVIDER_REGISTRY,
  backboneForProviderID,
  createProviderFromConfig,
  getBackboneAvailability,
} from "../../../src/providers/index.js";
import type { ProviderConfig } from "../../../src/providers/types.js";

const baseConfig = (providerID: string): ProviderConfig => ({
  model: { providerID, modelID: "default" },
  destinationPath: "/docs",
});

describe("providers/index — provider registry", () => {
  beforeEach(() => {
    vi.mocked(OpenCodeProvider.create).mockClear();
    vi.mocked(CopilotProvider.create).mockClear();
  });

  it("routes 'github-copilot' to CopilotProvider.create", async () => {
    await createProviderFromConfig(baseConfig("github-copilot"));
    expect(CopilotProvider.create).toHaveBeenCalledTimes(1);
    expect(OpenCodeProvider.create).not.toHaveBeenCalled();
  });

  it("routes 'copilot' alias to CopilotProvider.create", async () => {
    await createProviderFromConfig(baseConfig("copilot"));
    expect(CopilotProvider.create).toHaveBeenCalledTimes(1);
    expect(OpenCodeProvider.create).not.toHaveBeenCalled();
  });

  it("falls back to OpenCodeProvider.create for unknown provider IDs", async () => {
    await createProviderFromConfig(baseConfig("anthropic"));
    expect(OpenCodeProvider.create).toHaveBeenCalledTimes(1);
    expect(CopilotProvider.create).not.toHaveBeenCalled();
  });

  it("falls back to OpenCodeProvider.create for the canonical 'opencode' ID", async () => {
    await createProviderFromConfig(baseConfig("opencode"));
    expect(OpenCodeProvider.create).toHaveBeenCalledTimes(1);
    expect(CopilotProvider.create).not.toHaveBeenCalled();
  });

  it("forwards the full ProviderConfig to the factory unchanged", async () => {
    const cfg = baseConfig("github-copilot");
    await createProviderFromConfig(cfg);
    expect(CopilotProvider.create).toHaveBeenCalledWith(cfg);
  });

  it("PROVIDER_REGISTRY is frozen at runtime", () => {
    expect(Object.isFrozen(PROVIDER_REGISTRY)).toBe(true);
  });

  it("PROVIDER_REGISTRY includes both copilot aliases", () => {
    expect(Object.keys(PROVIDER_REGISTRY).sort()).toEqual(["copilot", "github-copilot"]);
  });
});

describe("providers/index — backbone availability", () => {
  it("BACKBONES exposes the opencode and copilot CLI names", () => {
    expect(BACKBONES.opencode.cli).toBe("opencode");
    expect(BACKBONES.copilot.cli).toBe("copilot");
    expect(BACKBONES.opencode.installHint).toMatch(/opencode-ai/);
    expect(BACKBONES.copilot.installHint).toMatch(/@github\/copilot/);
  });

  it("getBackboneAvailability reports both true when both CLIs are present", () => {
    const check = vi.fn().mockReturnValue(true);
    expect(getBackboneAvailability(check)).toEqual({ opencode: true, copilot: true });
    expect(check).toHaveBeenCalledWith("opencode");
    expect(check).toHaveBeenCalledWith("copilot");
  });

  it("getBackboneAvailability reports both false when no CLIs are present", () => {
    const check = vi.fn().mockReturnValue(false);
    expect(getBackboneAvailability(check)).toEqual({ opencode: false, copilot: false });
  });

  it("getBackboneAvailability tracks each backbone independently", () => {
    const check = vi.fn((name: string) => name === "copilot");
    expect(getBackboneAvailability(check)).toEqual({ opencode: false, copilot: true });
  });

  it("backboneForProviderID routes copilot aliases to the copilot backbone", () => {
    expect(backboneForProviderID("github-copilot")).toBe("copilot");
    expect(backboneForProviderID("copilot")).toBe("copilot");
  });

  it("backboneForProviderID routes everything else to the opencode backbone", () => {
    expect(backboneForProviderID("anthropic")).toBe("opencode");
    expect(backboneForProviderID("openai")).toBe("opencode");
    expect(backboneForProviderID("opencode")).toBe("opencode");
  });
});
