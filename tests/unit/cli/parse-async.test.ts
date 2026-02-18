import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// ── Agent module mocks (must be at module level) ────────────────────────
vi.mock("../../../src/agents/architecture-agent.js", () => ({
  ArchitectureAgent: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue({ filesWritten: ["architecture.md"] }) };
  }),
}));

vi.mock("../../../src/agents/documentation-agent.js", () => ({
  DocumentationAgent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock("../../../src/agents/organization-agent.js", () => ({
  OrganizationAgent: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue({ filesWritten: [] }) };
  }),
}));

vi.mock("../../../src/agents/crossref-agent.js", () => ({
  CrossRefAgent: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue({ filesWritten: [] }) };
  }),
}));

vi.mock("../../../src/agents/exploration-agent.js", () => ({
  ExplorationAgent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock("../../../src/agents/grouping-agent.js", () => ({
  GroupingAgent: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue(null) };
  }),
}));

import { buildProgram } from "../../../src/index.js";
import { createMockDeps } from "./_helpers.js";

/*
 * Tests for src/index.ts — parseAsync integration (T010, T017)
 *
 * Verifies that:
 *   - Default generate command parses correctly
 *   - Custom options are parsed correctly
 *   - Auth subcommand parses actions and targets
 *   - Invalid auth actions are rejected
 *   - Concurrency must be a positive integer
 */

describe("CLI entry point — parseAsync integration", () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    consoleSpy.mockRestore();
    stderrSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  it("should parse default generate command with no options", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync(["node", "hemline"]);

    // Should run the pipeline
    expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
    expect(deps.renderDashboard).toHaveBeenCalledTimes(1);
  });

  it("should parse generate command with custom options and start server", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync([
      "node",
      "hemline",
      "-s",
      "./lib",
      "-d",
      "./output",
      "-f",
      "**/*.ts",
      "-c",
      "3",
      "-m",
      "opencode/gpt-5-nano",
    ]);

    expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
    expect(deps.createOpencode).toHaveBeenCalledTimes(1);
  });

  it("should parse auth login command and call handleAuthLogin", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync(["node", "hemline", "auth", "login"]);

    expect(deps.handleAuthLogin).toHaveBeenCalledTimes(1);
  });

  it("should parse auth list command and call handleAuthList", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync(["node", "hemline", "auth", "list"]);

    expect(deps.handleAuthList).toHaveBeenCalledTimes(1);
  });

  it("should parse auth logout with target and call handleAuthLogout", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync([
      "node",
      "hemline",
      "auth",
      "logout",
      "anthropic",
    ]);

    expect(deps.handleAuthLogout).toHaveBeenCalledWith(
      expect.anything(),
      "anthropic",
    );
  });

  it("should set exitCode 2 when --api-key without --model via parseAsync", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync(["node", "hemline", "--api-key", "sk-test"]);

    expect(process.exitCode).toBe(2);
    expect(stderrSpy).toHaveBeenCalled();
    const msg = stderrSpy.mock.calls[0]![0] as string;
    expect(msg).toContain("--api-key requires --model");
    // Should NOT start the server
    expect(deps.createOpencode).not.toHaveBeenCalled();
  });

  it("should handle --api-key with --model without error via parseAsync", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();
    await prog.parseAsync([
      "node",
      "hemline",
      "--model",
      "anthropic/claude-sonnet-4",
      "--api-key",
      "sk-ant-xxx",
    ]);

    expect(process.exitCode).toBeUndefined();
    expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
    expect(deps.injectApiKey).toHaveBeenCalledTimes(1);
  });

  it("should reject invalid concurrency value", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();

    await expect(
      prog.parseAsync(["node", "hemline", "-c", "abc"]),
    ).rejects.toThrow();
  });

  it("should reject zero concurrency value", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();

    await expect(
      prog.parseAsync(["node", "hemline", "-c", "0"]),
    ).rejects.toThrow();
  });

  it("should reject negative concurrency value", async () => {
    const deps = createMockDeps();
    const prog = buildProgram(deps);
    prog.exitOverride();

    await expect(
      prog.parseAsync(["node", "hemline", "-c", "-1"]),
    ).rejects.toThrow();
  });
});
