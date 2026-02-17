/**
 * Authentication detection, first-run prompt, free model fetch, and preferences I/O.
 * Implements US3 (Smart Authentication with Zero-Friction Onboarding).
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UserPreferences } from "./types.js";

// ── Constants ──────────────────────────────────────────────────────────

/** Directory where docgen-ai stores user preferences. */
export const CONFIG_DIR = join(homedir(), ".config", "docgen-ai");

/** Full path to the preferences file. */
export const PREFERENCES_PATH = join(CONFIG_DIR, "preferences.json");

// ── Preferences I/O ────────────────────────────────────────────────────

/**
 * Resolve the preferences file path.
 * Uses the provided `configDir` override (for testing) or the default `CONFIG_DIR`.
 */
function resolvePreferencesPath(configDir?: string): {
  dir: string;
  filePath: string;
} {
  const dir = configDir ?? CONFIG_DIR;
  return { dir, filePath: join(dir, "preferences.json") };
}

/**
 * Load user preferences from `~/.config/docgen-ai/preferences.json`.
 *
 * - Returns `null` if the file does not exist.
 * - Auto-creates the `~/.config/docgen-ai/` directory if missing.
 * - Handles JSON parse errors gracefully by returning `null`.
 *
 * @param configDir — Override for the config directory (used in tests).
 *
 * Reference: FR-023, plan.md lines 197-205.
 */
export async function loadPreferences(
  configDir?: string,
): Promise<UserPreferences | null> {
  const { dir, filePath } = resolvePreferencesPath(configDir);

  // Ensure the config directory exists (idempotent).
  await mkdir(dir, { recursive: true });

  try {
    const raw = await readFile(filePath, "utf-8");
    const parsed: UserPreferences = JSON.parse(raw);
    return parsed;
  } catch {
    // File doesn't exist or JSON is malformed — both are non-fatal.
    return null;
  }
}

/**
 * Save user preferences to `~/.config/docgen-ai/preferences.json`.
 *
 * Writes formatted JSON (2-space indent) for human readability.
 * Auto-creates the `~/.config/docgen-ai/` directory if missing.
 *
 * @param prefs — The preferences object to persist.
 * @param configDir — Override for the config directory (used in tests).
 *
 * Reference: FR-023, plan.md lines 197-205.
 */
export async function savePreferences(
  prefs: UserPreferences,
  configDir?: string,
): Promise<void> {
  const { dir, filePath } = resolvePreferencesPath(configDir);

  // Ensure the config directory exists (idempotent).
  await mkdir(dir, { recursive: true });

  await writeFile(filePath, JSON.stringify(prefs, null, 2) + "\n", "utf-8");
}
