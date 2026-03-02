import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// ── Agent module mocks (must be at module level) ────────────────────────
const { mockArchRun } = vi.hoisted(() => ({
  mockArchRun: vi.fn().mockResolvedValue({ filesWritten: ["architecture.md"] }),
}));

vi.mock("../../../src/agents/architecture-agent.js", () => ({
  ArchitectureAgent: vi.fn().mockImplementation(function () {
    return { run: mockArchRun };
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

beforeEach(() => {
  mockArchRun.mockReset().mockResolvedValue({ filesWritten: ["architecture.md"] });
});

import { handleGenerate } from "../../../src/index.js";
import type { FileInfo, ProgressState } from "../../../src/types.js";
import {
  createMockDeps,
  createMockDashboard,
  createMockFiles,
} from "./_helpers.js";

/** Create a mock provider whose initialize() rejects with the given error. */
function createFailingProvider(error: Error) {
  return {
    initialize: vi.fn().mockRejectedValue(error),
    getClient: vi.fn(),
    createTracker: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
    config: { model: { providerID: "opencode", modelID: "default" }, destinationPath: "/tmp/docs" },
  };
}

/*
 * Tests for src/index.ts — edge cases (T042, T043, T044)
 *
 * Verifies that:
 *   - T042: No files match — exits with code 2, correct error message
 *   - T043: Source directory doesn't exist — exits with code 2
 *   - T044: OpenCode server startup failure — exits with code 2
 */

// ── No files match edge case tests (T042) ──────────────────────────────

describe("CLI entry point — no files match edge case (T042)", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  it("should set exitCode to 2 when discoverFiles returns zero non-binary files (empty array)", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue([]),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*.xyz", concurrency: 5 },
      deps,
    );

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should set exitCode to 2 when all discovered files are binary", async () => {
    const mockDashboard = createMockDashboard();
    const binaryOnlyFiles: FileInfo[] = [
      {
        path: "logo.png",
        absolutePath: "/project/src/logo.png",
        extension: ".png",
        size: 5000,
        isBinary: true,
      },
      {
        path: "icon.ico",
        absolutePath: "/project/src/icon.ico",
        extension: ".ico",
        size: 1000,
        isBinary: true,
      },
    ];
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue(binaryOnlyFiles),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should write the correct error message to stderr including glob pattern and source path", async () => {
    const { resolve } = await import("node:path");
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue([]),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*.xyz", concurrency: 5 },
      deps,
    );

    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const msg = stderrSpy.mock.calls[0]![0] as string;
    expect(msg).toContain('No files found matching pattern "**/*.xyz"');
    expect(msg).toContain(resolve("./src"));
    expect(msg).toContain("Check your --source and --files options.");
  });

  it("should not proceed to grouping phase when no files match", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue([]),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*.xyz", concurrency: 5 },
      deps,
    );

    expect(deps.groupFiles).not.toHaveBeenCalled();
    expect(deps.createProvider).not.toHaveBeenCalled();
    expect(deps.generateDocumentation).not.toHaveBeenCalled();
  });

  it("should call waitUntilExit before returning when no files match", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue([]),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(mockDashboard.waitUntilExit).toHaveBeenCalledTimes(1);
  });

  it("should still close the server when no files match", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue([]),
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(server.close).toHaveBeenCalledTimes(1);
  });

  it("should proceed normally when text files exist among binary files", async () => {
    const deps = createMockDeps({
      discoverFiles: vi.fn().mockResolvedValue(createMockFiles()), // includes text + binary
    });

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).not.toBeNull();
    expect(deps.groupFiles).toHaveBeenCalledTimes(1);
  });
});

// ── Source directory doesn't exist edge case tests (T043) ──────────────

describe("CLI entry point — source directory doesn't exist edge case (T043)", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  it("should set exitCode to 2 when source directory does not exist", async () => {
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
      ),
    });

    const result = await handleGenerate(
      { source: "/nonexistent/path", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should write the correct error message to stderr including resolved source path", async () => {
    const { resolve } = await import("node:path");
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
      ),
    });

    await handleGenerate(
      { source: "/nonexistent/project/src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const msg = stderrSpy.mock.calls[0]![0] as string;
    expect(msg).toContain("Source directory");
    expect(msg).toContain(resolve("/nonexistent/project/src"));
    expect(msg).toContain("does not exist.");
  });

  it("should not call discoverFiles when source directory does not exist", async () => {
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
      ),
    });

    await handleGenerate(
      { source: "/nonexistent/path", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(deps.discoverFiles).not.toHaveBeenCalled();
    expect(deps.groupFiles).not.toHaveBeenCalled();
    expect(deps.createProvider).not.toHaveBeenCalled();
    expect(deps.generateDocumentation).not.toHaveBeenCalled();
  });

  it("should not start the Ink dashboard when source directory does not exist", async () => {
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
      ),
    });

    await handleGenerate(
      { source: "/nonexistent/path", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(deps.renderDashboard).not.toHaveBeenCalled();
  });

  it("should still close the server when source directory does not exist", async () => {
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockRejectedValue(
        Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
      ),
    });

    await handleGenerate(
      { source: "/nonexistent/path", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(server.close).toHaveBeenCalledTimes(1);
  });

  it("should proceed normally when source directory exists", async () => {
    const deps = createMockDeps({
      checkSourceExists: vi.fn().mockResolvedValue(undefined),
    });

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).not.toBeNull();
    expect(deps.discoverFiles).toHaveBeenCalledTimes(1);
  });

  it("should check source directory existence with the resolved absolute path", async () => {
    const { resolve } = await import("node:path");
    const mockCheckSource = vi.fn().mockResolvedValue(undefined);
    const deps = createMockDeps({
      checkSourceExists: mockCheckSource,
    });

    await handleGenerate(
      { source: "./my-source", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(mockCheckSource).toHaveBeenCalledTimes(1);
    expect(mockCheckSource).toHaveBeenCalledWith(resolve("./my-source"));
  });
});

// ── OpenCode server startup failure edge case tests (T044) ──────────────

describe("CLI entry point — OpenCode server startup failure edge case (T044)", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    consoleSpy.mockRestore();
    process.exitCode = originalExitCode;
  });

  it("should set exitCode to 2 when OpenCode server fails to start", async () => {
    const deps = createMockDeps({
      createProvider: vi.fn().mockReturnValue(createFailingProvider(
        new Error(
          "Failed to start OpenCode server: EADDRINUSE\n" +
          "  This may be a Node.js version issue (requires 20+) or a network problem.\n" +
          "  Run with DEBUG=1 for detailed logs.",
        ),
      )),
    });

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).toBeNull();
    expect(process.exitCode).toBe(2);
  });

  it("should write the error message to stderr including 'Failed to start OpenCode server'", async () => {
    const deps = createMockDeps({
      createProvider: vi.fn().mockReturnValue(createFailingProvider(
        new Error(
          "Failed to start OpenCode server: spawn ENOENT\n" +
          "  This may be a Node.js version issue (requires 20+) or a network problem.\n" +
          "  Run with DEBUG=1 for detailed logs.",
        ),
      )),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const msg = stderrSpy.mock.calls[0]![0] as string;
    expect(msg).toContain("Failed to start OpenCode server: spawn ENOENT");
    expect(msg).toContain("This may be a Node.js version issue (requires 20+) or a network problem.");
    expect(msg).toContain("Run with DEBUG=1 for detailed logs.");
  });

  it("should not call generateDocumentation when server fails to start", async () => {
    const deps = createMockDeps({
      createProvider: vi.fn().mockReturnValue(createFailingProvider(
        new Error("Failed to start OpenCode server: timeout"),
      )),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(deps.generateDocumentation).not.toHaveBeenCalled();
  });

  it("should call waitUntilExit to clean up the Ink dashboard", async () => {
    const mockDashboard = createMockDashboard();
    const deps = createMockDeps({
      renderDashboard: vi.fn().mockReturnValue(mockDashboard),
      createProvider: vi.fn().mockReturnValue(createFailingProvider(
        new Error("Failed to start OpenCode server: connection refused"),
      )),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(mockDashboard.waitUntilExit).toHaveBeenCalledTimes(1);
  });

  it("should still close the auth server when orchestrator fails to start", async () => {
    const deps = createMockDeps({
      createProvider: vi.fn().mockReturnValue(createFailingProvider(
        new Error("Failed to start OpenCode server: ECONNREFUSED"),
      )),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    const { server } = await (deps.createOpencode as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(server.close).toHaveBeenCalledTimes(1);
  });

  it("should not call indexing when server fails to start", async () => {
    const deps = createMockDeps({
      createProvider: vi.fn().mockReturnValue(createFailingProvider(
        new Error("Failed to start OpenCode server: error"),
      )),
    });

    await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(deps.generateTableOfContents).not.toHaveBeenCalled();
    expect(mockArchRun).not.toHaveBeenCalled();
  });

  it("should proceed normally when server starts successfully", async () => {
    const deps = createMockDeps();

    const result = await handleGenerate(
      { source: "./src", destination: "./docs", files: "**/*", concurrency: 5 },
      deps,
    );

    expect(result).not.toBeNull();
    expect(deps.createProvider).toHaveBeenCalledTimes(1);
    expect(deps.generateDocumentation).toHaveBeenCalledTimes(1);
  });
});
