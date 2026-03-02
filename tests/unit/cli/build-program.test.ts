import { describe, it, expect, beforeEach } from "vitest";
import { buildProgram } from "../../../src/index.js";
import type { Command } from "commander";
import { createMockDeps } from "./_helpers.js";
import { computeMaxConcurrency } from "../../../src/resources.js";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { version } = require("../../../package.json") as { version: string };

/*
 * Tests for src/index.ts — buildProgram (T010)
 *
 * Verifies that:
 *   - buildProgram() returns a configured Commander program
 *   - Program has the correct name, description, and version
 *   - All CLI options are registered with correct defaults
 *   - Auth subcommand is registered
 */

describe("CLI entry point — buildProgram", () => {
  let prog: Command;

  beforeEach(() => {
    const deps = createMockDeps();
    prog = buildProgram(deps);
    // Prevent Commander from calling process.exit on errors
    prog.exitOverride();
  });

  // ── Program metadata ───────────────────────────────────────────────

  describe("program metadata", () => {
    it("should have the name 'Hem'", () => {
      expect(prog.name()).toBe("hem");
    });

    it("should have a description", () => {
      const desc = prog.description();
      expect(desc).toBeTruthy();
      expect(desc).toContain("documentation");
    });

    it("should have a version from package.json", () => {
      expect(prog.version()).toBe(version);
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

    it("should register --concurrency with alias -c and resource-aware default", () => {
      const opt = prog.options.find((o) => o.long === "--concurrency");
      expect(opt).toBeDefined();
      expect(opt!.short).toBe("-c");
      expect(opt!.defaultValue).toBe(computeMaxConcurrency());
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
