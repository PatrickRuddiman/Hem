import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadPreferences,
  savePreferences,
  CONFIG_DIR,
  PREFERENCES_PATH,
  loadProjectConfig,
  saveProjectConfig,
  PROJECT_CONFIG_DIR,
  PROJECT_CONFIG_PATH,
} from "../../../src/auth.js";
import type { UserPreferences, ProjectConfig } from "../../../src/types.js";

/*
 * Tests for src/auth.ts — Preferences I/O (T008)
 *
 * Verifies that:
 *   - loadPreferences() returns null when no file exists
 *   - loadPreferences() returns null on malformed JSON
 *   - loadPreferences() returns valid UserPreferences when file exists
 *   - loadPreferences() auto-creates the config directory
 *   - savePreferences() writes formatted JSON with trailing newline
 *   - savePreferences() auto-creates the config directory
 *   - Round-trip: save then load returns identical data
 *   - CONFIG_DIR and PREFERENCES_PATH point to ~/.config/hem
 */

describe("auth — preferences I/O", () => {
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
    it("should set CONFIG_DIR to ~/.config/hem", () => {
      expect(CONFIG_DIR).toContain(".config");
      expect(CONFIG_DIR).toContain("hem");
    });

    it("should set PREFERENCES_PATH to preferences.json inside CONFIG_DIR", () => {
      expect(PREFERENCES_PATH).toBe(join(CONFIG_DIR, "preferences.json"));
    });
  });

  // ── loadPreferences ─────────────────────────────────────────────────

  describe("loadPreferences", () => {
    it("should return null when no file exists", async () => {
      const result = await loadPreferences(tempDir);
      expect(result).toBeNull();
    });

    it("should auto-create the config directory if missing", async () => {
      const nestedDir = join(tempDir, "nested", "deep");
      await loadPreferences(nestedDir);

      // Verify the directory was created (readFile would fail if not).
      const { stat } = await import("node:fs/promises");
      const stats = await stat(nestedDir);
      expect(stats.isDirectory()).toBe(true);
    });

    it("should return null on malformed JSON", async () => {
      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        join(tempDir, "preferences.json"),
        "this is not valid json {{{",
        "utf-8",
      );

      const result = await loadPreferences(tempDir);
      expect(result).toBeNull();
    });

    it("should return null on empty file", async () => {
      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(join(tempDir, "preferences.json"), "", "utf-8");

      const result = await loadPreferences(tempDir);
      expect(result).toBeNull();
    });

    it("should return valid UserPreferences when file exists", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: "2026-02-16T12:00:00Z",
      };

      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        join(tempDir, "preferences.json"),
        JSON.stringify(prefs),
        "utf-8",
      );

      const result = await loadPreferences(tempDir);
      expect(result).toEqual(prefs);
    });

    it("should return preferences with undefined optional fields", async () => {
      const prefs: UserPreferences = {
        model: undefined,
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await mkdir(tempDir, { recursive: true });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        join(tempDir, "preferences.json"),
        JSON.stringify(prefs),
        "utf-8",
      );

      const result = await loadPreferences(tempDir);
      expect(result).not.toBeNull();
      expect(result!.agreedToFreeModelTerms).toBe(false);
    });
  });

  // ── savePreferences ──────────────────────────────────────────────────

  describe("savePreferences", () => {
    it("should write formatted JSON with 2-space indent", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await savePreferences(prefs, tempDir);

      const raw = await readFile(
        join(tempDir, "preferences.json"),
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
      const prefs: UserPreferences = {
        model: undefined,
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await savePreferences(prefs, nestedDir);

      // File should now exist.
      const raw = await readFile(
        join(nestedDir, "preferences.json"),
        "utf-8",
      );
      expect(raw).toBeTruthy();
    });

    it("should overwrite existing preferences", async () => {
      const prefs1: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: "2026-01-01T00:00:00Z",
      };
      const prefs2: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: "2026-02-16T12:00:00Z",
      };

      await savePreferences(prefs1, tempDir);
      await savePreferences(prefs2, tempDir);

      const raw = await readFile(
        join(tempDir, "preferences.json"),
        "utf-8",
      );
      const loaded = JSON.parse(raw);
      expect(loaded.model.providerID).toBe("anthropic");
      expect(loaded.model.modelID).toBe("claude-sonnet-4");
    });
  });

  // ── Round-trip ───────────────────────────────────────────────────────

  describe("round-trip", () => {
    it("should save and load identical preferences", async () => {
      const prefs: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: "2026-02-16T12:00:00Z",
      };

      await savePreferences(prefs, tempDir);
      const loaded = await loadPreferences(tempDir);

      expect(loaded).toEqual(prefs);
    });

    it("should round-trip preferences with no model", async () => {
      const prefs: UserPreferences = {
        model: undefined,
        agreedToFreeModelTerms: false,
        lastUsedAt: undefined,
      };

      await savePreferences(prefs, tempDir);
      const loaded = await loadPreferences(tempDir);

      // Note: JSON.parse converts undefined values to absent keys,
      // so we check the meaningful fields explicitly.
      expect(loaded).not.toBeNull();
      expect(loaded!.agreedToFreeModelTerms).toBe(false);
    });

    it("should handle multiple save/load cycles", async () => {
      const prefs1: UserPreferences = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
        agreedToFreeModelTerms: true,
        lastUsedAt: "2026-01-01T00:00:00Z",
      };
      const prefs2: UserPreferences = {
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
        agreedToFreeModelTerms: false,
        lastUsedAt: "2026-02-16T12:00:00Z",
      };

      await savePreferences(prefs1, tempDir);
      const loaded1 = await loadPreferences(tempDir);
      expect(loaded1).toEqual(prefs1);

      await savePreferences(prefs2, tempDir);
      const loaded2 = await loadPreferences(tempDir);
      expect(loaded2).toEqual(prefs2);
    });
  });
});

describe("auth — project config I/O", () => {
  /** Unique temp directory for each test to avoid cross-contamination. */
  let tempDir: string;

  beforeEach(async () => {
    tempDir = join(
      tmpdir(),
      `hem-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
  });

  afterEach(async () => {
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

  // ── loadProjectConfig ──────────────────────────────────────────────

  describe("loadProjectConfig", () => {
    it("should return null when no file exists", async () => {
      const result = await loadProjectConfig(tempDir);
      expect(result).toBeNull();
    });

    it("should auto-create the config directory if missing", async () => {
      const nestedDir = join(tempDir, "nested", "deep");
      await loadProjectConfig(nestedDir);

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
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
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

  // ── saveProjectConfig ──────────────────────────────────────────────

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
      expect(raw).toContain("\n");
      expect(raw).toContain("  ");
      expect(raw.endsWith("\n")).toBe(true);
    });

    it("should auto-create the config directory if missing", async () => {
      const nestedDir = join(tempDir, "new", "nested", "dir");
      const config: ProjectConfig = {
        model: { providerID: "opencode", modelID: "gpt-5-nano" },
      };

      await saveProjectConfig(config, nestedDir);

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
