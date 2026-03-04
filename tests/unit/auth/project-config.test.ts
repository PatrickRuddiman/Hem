import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadProjectConfig,
  saveProjectConfig,
  PROJECT_CONFIG_DIR,
  PROJECT_CONFIG_PATH,
} from "../../../src/auth.js";
import type { ProjectConfig } from "../../../src/types.js";

/*
 * Tests for src/auth.ts — Project Config I/O
 *
 * Verifies that:
 *   - loadProjectConfig() returns null when no file exists
 *   - loadProjectConfig() returns null on malformed JSON
 *   - loadProjectConfig() returns valid ProjectConfig when file exists
 *   - loadProjectConfig() auto-creates the config directory
 *   - saveProjectConfig() writes formatted JSON with trailing newline
 *   - saveProjectConfig() auto-creates the config directory
 *   - Round-trip: save then load returns identical data
 *   - PROJECT_CONFIG_DIR and PROJECT_CONFIG_PATH have correct values
 */

describe("auth — project config I/O", () => {
  /** Unique temp directory for each test to avoid cross-contamination. */
  let tempDir: string;

  beforeEach(async () => {
    // Create a unique temp directory per test.
    tempDir = join(
      tmpdir(),
      `hem-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
  });

  afterEach(async () => {
    // Clean up the temp directory.
    await rm(tempDir, { recursive: true, force: true });
  });

  // ── Constants ────────────────────────────────────────────────────────

  describe("constants", () => {
    it("should set PROJECT_CONFIG_DIR to {cwd}/.hem", () => {
      expect(PROJECT_CONFIG_DIR).toContain(".hem");
    });

    it("should set PROJECT_CONFIG_PATH to config.json inside PROJECT_CONFIG_DIR", () => {
      expect(PROJECT_CONFIG_PATH).toBe(join(PROJECT_CONFIG_DIR, "config.json"));
    });
  });

  // ── loadProjectConfig ───────────────────────────────────────────────

  describe("loadProjectConfig", () => {
    it("should return null when no file exists", async () => {
      const result = await loadProjectConfig(tempDir);
      expect(result).toBeNull();
    });

    it("should auto-create the config directory if missing", async () => {
      const nestedDir = join(tempDir, "nested", "deep");
      await loadProjectConfig(nestedDir);

      // Verify the directory was created.
      const { stat } = await import("node:fs/promises");
      const stats = await stat(nestedDir);
      expect(stats.isDirectory()).toBe(true);
    });

    it("should return null on malformed JSON", async () => {
      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        join(tempDir, "config.json"),
        "this is not valid json {{{",
        "utf-8",
      );

      const result = await loadProjectConfig(tempDir);
      expect(result).toBeNull();
    });

    it("should return null on empty file", async () => {
      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(join(tempDir, "config.json"), "", "utf-8");

      const result = await loadProjectConfig(tempDir);
      expect(result).toBeNull();
    });

    it("should return valid ProjectConfig when file exists", async () => {
      const config: ProjectConfig = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
      };

      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        join(tempDir, "config.json"),
        JSON.stringify(config),
        "utf-8",
      );

      const result = await loadProjectConfig(tempDir);
      expect(result).toEqual(config);
    });
  });

  // ── saveProjectConfig ────────────────────────────────────────────────

  describe("saveProjectConfig", () => {
    it("should write formatted JSON with 2-space indent", async () => {
      const config: ProjectConfig = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
      };

      await saveProjectConfig(config, tempDir);

      const raw = await readFile(
        join(tempDir, "config.json"),
        "utf-8",
      );
      // Verify it's formatted (contains newlines and indentation).
      expect(raw).toContain("\n");
      expect(raw).toContain("  ");
      // Verify it ends with a trailing newline.
      expect(raw.endsWith("\n")).toBe(true);
    });

    it("should auto-create the config directory if missing", async () => {
      const nestedDir = join(tempDir, "new", "nested", "dir");
      const config: ProjectConfig = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
      };

      await saveProjectConfig(config, nestedDir);

      // File should now exist.
      const raw = await readFile(
        join(nestedDir, "config.json"),
        "utf-8",
      );
      expect(raw).toBeTruthy();
    });

    it("should overwrite existing config", async () => {
      const config1: ProjectConfig = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
      };
      const config2: ProjectConfig = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
      };

      await saveProjectConfig(config1, tempDir);
      await saveProjectConfig(config2, tempDir);

      const raw = await readFile(
        join(tempDir, "config.json"),
        "utf-8",
      );
      const loaded = JSON.parse(raw);
      expect(loaded.model.providerID).toBe("anthropic");
      expect(loaded.model.modelID).toBe("claude-sonnet-4");
    });
  });

  // ── Round-trip ───────────────────────────────────────────────────────

  describe("round-trip", () => {
    it("should save and load identical config", async () => {
      const config: ProjectConfig = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
      };

      await saveProjectConfig(config, tempDir);
      const loaded = await loadProjectConfig(tempDir);

      expect(loaded).toEqual(config);
    });

    it("should handle multiple save/load cycles", async () => {
      const config1: ProjectConfig = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
      };
      const config2: ProjectConfig = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
      };

      await saveProjectConfig(config1, tempDir);
      const loaded1 = await loadProjectConfig(tempDir);
      expect(loaded1).toEqual(config1);

      await saveProjectConfig(config2, tempDir);
      const loaded2 = await loadProjectConfig(tempDir);
      expect(loaded2).toEqual(config2);
    });
  });
});
