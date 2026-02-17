import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildProgram, handleGenerate, handleAuth } from "../../src/index.js";
import type { Command } from "commander";

/*
 * Tests for src/index.ts — CLI entry point (T010)
 *
 * Verifies that:
 *   - buildProgram() returns a configured Commander program
 *   - Program has the correct name, description, and version
 *   - All CLI options are registered with correct defaults
 *   - Auth subcommand is registered
 *   - --api-key without --model exits with error code 2 and correct message
 *   - --api-key with --model does not error
 *   - Default options are correctly parsed
 *   - Custom options are correctly parsed
 *   - Auth subcommand parses actions and targets
 *   - Invalid auth actions are rejected
 *   - Concurrency must be a positive integer
 */

describe("CLI entry point — buildProgram", () => {
  let prog: Command;

  beforeEach(() => {
    prog = buildProgram();
    // Prevent Commander from calling process.exit on errors
    prog.exitOverride();
  });

  // ── Program metadata ───────────────────────────────────────────────

  describe("program metadata", () => {
    it("should have the name 'docgen-ai'", () => {
      expect(prog.name()).toBe("docgen-ai");
    });

    it("should have a description", () => {
      const desc = prog.description();
      expect(desc).toBeTruthy();
      expect(desc).toContain("documentation");
    });

    it("should have a version from package.json", () => {
      expect(prog.version()).toBe("1.0.0");
    });
  });

  // ── Option registration ────────────────────────────────────────────

  describe("option registration", () => {
    it("should register --source with alias -s and default ./src", () => {
      const opt = prog.options.find((o) => o.long === "--source");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-s");
      expect(opt!.defaultValue).toBe("./src");
    });

    it("should register --destination with alias -d and default ./docs", () => {
      const opt = prog.options.find((o) => o.long === "--destination");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-d");
      expect(opt!.defaultValue).toBe("./docs");
    });

    it("should register --files with alias -f and default **/*", () => {
      const opt = prog.options.find((o) => o.long === "--files");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-f");
      expect(opt!.defaultValue).toBe("**/*");
    });

    it("should register --concurrency with alias -c and default 5", () => {
      const opt = prog.options.find((o) => o.long === "--concurrency");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-c");
      expect(opt!.defaultValue).toBe(5);
    });

    it("should register --model with alias -m and no default", () => {
      const opt = prog.options.find((o) => o.long === "--model");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-m");
      expect(opt!.defaultValue).toBeUndefined();
    });

    it("should register --api-key with alias -k and no default", () => {
      const opt = prog.options.find((o) => o.long === "--api-key");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-k");
      expect(opt!.defaultValue).toBeUndefined();
    });

    it("should register --version with alias -V", () => {
      const opt = prog.options.find((o) => o.long === "--version");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-V");
    });
  });

  // ── Auth subcommand registration ───────────────────────────────────

  describe("auth subcommand", () => {
    it("should register the auth subcommand", () => {
      const authCmd = prog.commands.find((c) => c.name() === "auth");
      expect(authCmd).toBeDefined();
    });

    it("should have a description for the auth subcommand", () => {
      const authCmd = prog.commands.find((c) => c.name() === "auth");
      expect(authCmd!.description()).toContain("authentication");
    });
  });
});

describe("CLI entry point — handleGenerate", () => {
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

  // ── --api-key validation ──────────────────────────────────────────

  describe("--api-key without --model validation", () => {
    it("should set exitCode to 2 when --api-key is provided without --model", async () => {
      const result = await handleGenerate({
        source: "./src",
        destination: "./docs",
        files: "**/*",
        concurrency: 5,
        apiKey: "sk-test",
      });

      expect(result).toBeNull();
      expect(process.exitCode).toBe(2);
    });

    it("should write the correct error message to stderr", async () => {
      await handleGenerate({
        source: "./src",
        destination: "./docs",
        files: "**/*",
        concurrency: 5,
        apiKey: "sk-test",
      });

      expect(stderrSpy).toHaveBeenCalledTimes(1);
      const msg = stderrSpy.mock.calls[0]![0] as string;
      expect(msg).toContain(
        "--api-key requires --model to specify which provider to use.",
      );
      expect(msg).toContain(
        "Example: npx docgen-ai --model anthropic/claude-sonnet-4 --api-key sk-ant-xxx",
      );
    });

    it("should not error when --api-key is provided with --model", async () => {
      const result = await handleGenerate({
        source: "./src",
        destination: "./docs",
        files: "**/*",
        concurrency: 5,
        model: "anthropic/claude-sonnet-4",
        apiKey: "sk-ant-xxx",
      });

      expect(result).not.toBeNull();
      expect(process.exitCode).toBeUndefined();
    });
  });

  // ── CLIOptions construction ────────────────────────────────────────

  describe("CLIOptions construction", () => {
    it("should return CLIOptions with correct defaults", async () => {
      const result = await handleGenerate({
        source: "./src",
        destination: "./docs",
        files: "**/*",
        concurrency: 5,
      });

      expect(result).toEqual({
        source: "./src",
        destination: "./docs",
        files: "**/*",
        concurrency: 5,
        model: undefined,
        apiKey: undefined,
        command: "generate",
        authAction: undefined,
        authTarget: undefined,
      });
    });

    it("should pass through custom options", async () => {
      const result = await handleGenerate({
        source: "./lib",
        destination: "./output",
        files: "**/*.ts",
        concurrency: 10,
        model: "opencode/gpt-5-nano",
      });

      expect(result).not.toBeNull();
      expect(result!.source).toBe("./lib");
      expect(result!.destination).toBe("./output");
      expect(result!.files).toBe("**/*.ts");
      expect(result!.concurrency).toBe(10);
      expect(result!.model).toBe("opencode/gpt-5-nano");
    });

    it("should set command to 'generate'", async () => {
      const result = await handleGenerate({
        source: "./src",
        destination: "./docs",
        files: "**/*",
        concurrency: 5,
      });

      expect(result!.command).toBe("generate");
    });
  });
});

describe("CLI entry point — handleAuth", () => {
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

  // ── Valid auth actions ─────────────────────────────────────────────

  describe("valid auth actions", () => {
    it("should accept 'login' as an action", async () => {
      const result = await handleAuth("login", undefined);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBe("login");
      expect(result!.command).toBe("auth");
    });

    it("should accept 'list' as an action", async () => {
      const result = await handleAuth("list", undefined);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBe("list");
    });

    it("should accept 'logout' as an action", async () => {
      const result = await handleAuth("logout", undefined);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBe("logout");
    });

    it("should accept 'logout' with a target provider", async () => {
      const result = await handleAuth("logout", "anthropic");
      expect(result).not.toBeNull();
      expect(result!.authAction).toBe("logout");
      expect(result!.authTarget).toBe("anthropic");
    });

    it("should accept no action (undefined)", async () => {
      const result = await handleAuth(undefined, undefined);
      expect(result).not.toBeNull();
      expect(result!.authAction).toBeUndefined();
    });
  });

  // ── Invalid auth actions ───────────────────────────────────────────

  describe("invalid auth actions", () => {
    it("should reject unknown auth action with exitCode 2", async () => {
      const result = await handleAuth("foobar", undefined);
      expect(result).toBeNull();
      expect(process.exitCode).toBe(2);
    });

    it("should write an error message for unknown auth action", async () => {
      await handleAuth("invalid", undefined);
      expect(stderrSpy).toHaveBeenCalledTimes(1);
      const msg = stderrSpy.mock.calls[0]![0] as string;
      expect(msg).toContain('Unknown auth action: "invalid"');
      expect(msg).toContain("login, list, logout");
    });
  });

  // ── CLIOptions construction ────────────────────────────────────────

  describe("CLIOptions construction", () => {
    it("should set command to 'auth'", async () => {
      const result = await handleAuth("login", undefined);
      expect(result!.command).toBe("auth");
    });

    it("should use default values for non-auth options", async () => {
      const result = await handleAuth("list", undefined);
      expect(result!.source).toBe("./src");
      expect(result!.destination).toBe("./docs");
      expect(result!.files).toBe("**/*");
      expect(result!.concurrency).toBe(5);
      expect(result!.model).toBeUndefined();
      expect(result!.apiKey).toBeUndefined();
    });
  });
});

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
    const prog = buildProgram();
    prog.exitOverride();
    await prog.parseAsync(["node", "docgen-ai"]);

    // Should log placeholder message
    expect(consoleSpy).toHaveBeenCalledWith("Pipeline would start here");
  });

  it("should parse generate command with custom options", async () => {
    const prog = buildProgram();
    prog.exitOverride();
    await prog.parseAsync([
      "node",
      "docgen-ai",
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

    expect(consoleSpy).toHaveBeenCalledWith("Pipeline would start here");
    // Find the Options log call
    const optionsCall = consoleSpy.mock.calls.find(
      (c) => c[0] === "Options:",
    );
    expect(optionsCall).toBeDefined();
    const opts = JSON.parse(optionsCall![1] as string);
    expect(opts.source).toBe("./lib");
    expect(opts.destination).toBe("./output");
    expect(opts.files).toBe("**/*.ts");
    expect(opts.concurrency).toBe(3);
    expect(opts.model).toBe("opencode/gpt-5-nano");
  });

  it("should parse auth login command", async () => {
    const prog = buildProgram();
    prog.exitOverride();
    await prog.parseAsync(["node", "docgen-ai", "auth", "login"]);

    expect(consoleSpy).toHaveBeenCalledWith("Auth command:", "login");
  });

  it("should parse auth list command", async () => {
    const prog = buildProgram();
    prog.exitOverride();
    await prog.parseAsync(["node", "docgen-ai", "auth", "list"]);

    expect(consoleSpy).toHaveBeenCalledWith("Auth command:", "list");
  });

  it("should parse auth logout with target", async () => {
    const prog = buildProgram();
    prog.exitOverride();
    await prog.parseAsync([
      "node",
      "docgen-ai",
      "auth",
      "logout",
      "anthropic",
    ]);

    expect(consoleSpy).toHaveBeenCalledWith("Auth command:", "logout");
    expect(consoleSpy).toHaveBeenCalledWith("Target:", "anthropic");
  });

  it("should set exitCode 2 when --api-key without --model via parseAsync", async () => {
    const prog = buildProgram();
    prog.exitOverride();
    await prog.parseAsync(["node", "docgen-ai", "--api-key", "sk-test"]);

    expect(process.exitCode).toBe(2);
    expect(stderrSpy).toHaveBeenCalled();
    const msg = stderrSpy.mock.calls[0]![0] as string;
    expect(msg).toContain("--api-key requires --model");
  });

  it("should handle --api-key with --model without error via parseAsync", async () => {
    const prog = buildProgram();
    prog.exitOverride();
    await prog.parseAsync([
      "node",
      "docgen-ai",
      "--model",
      "anthropic/claude-sonnet-4",
      "--api-key",
      "sk-ant-xxx",
    ]);

    expect(process.exitCode).toBeUndefined();
    expect(consoleSpy).toHaveBeenCalledWith("Pipeline would start here");
  });

  it("should reject invalid concurrency value", async () => {
    const prog = buildProgram();
    prog.exitOverride();

    await expect(
      prog.parseAsync(["node", "docgen-ai", "-c", "abc"]),
    ).rejects.toThrow();
  });

  it("should reject zero concurrency value", async () => {
    const prog = buildProgram();
    prog.exitOverride();

    await expect(
      prog.parseAsync(["node", "docgen-ai", "-c", "0"]),
    ).rejects.toThrow();
  });

  it("should reject negative concurrency value", async () => {
    const prog = buildProgram();
    prog.exitOverride();

    await expect(
      prog.parseAsync(["node", "docgen-ai", "-c", "-1"]),
    ).rejects.toThrow();
  });
});
