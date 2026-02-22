/**
 * Changelog generation and git-based diff scoping for Hem.
 *
 * Manages `changelog.md` in the documentation destination directory.
 * Each Hem run appends a single entry recording the commit SHA, timestamp,
 * and which doc files were created or updated.
 *
 * On subsequent runs, the previous SHA is extracted from `changelog.md`
 * to compute which source files changed, enabling incremental generation.
 *
 * Reference: specs/004-changelog-diff-scope.
 */

import { resolve, join, relative } from "node:path";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { execSync } from "node:child_process";

// ── SHA Marker ─────────────────────────────────────────────────────────

/**
 * HTML comment pattern used to embed commit SHAs in changelog entries.
 *
 * Example: `<!-- hem-sha: abc1234def5678 -->`
 */
const SHA_MARKER_RE = /<!-- hem-sha: ([0-9a-f]+) -->/;

// ── Read Previous SHA ─────────────────────────────────────────────────

/**
 * Reads the most recent commit SHA from the changelog file.
 *
 * Parses `{destinationPath}/changelog.md` for the first occurrence of
 * `<!-- hem-sha: <SHA> -->`. Since entries are prepended (newest first),
 * the first match is the most recent.
 *
 * @param destinationPath - Absolute or relative path to the docs directory.
 * @returns The SHA string, or `null` if the file doesn't exist or has no marker.
 */
export async function readLastSHA(
  destinationPath: string,
): Promise<string | null> {
  const changelogPath = join(resolve(destinationPath), "changelog.md");

  let content: string;
  try {
    content = await readFile(changelogPath, "utf-8");
  } catch {
    return null;
  }

  const match = SHA_MARKER_RE.exec(content);
  return match?.[1] ?? null;
}

// ── Compute Changed Files ─────────────────────────────────────────────

/**
 * Computes which source files changed between a previous commit and HEAD.
 *
 * Runs `git diff --name-only <prevSHA>..HEAD` scoped to the source
 * directory. Returns paths relative to `sourceRoot`. Downstream callers
 * (e.g., `scopeToChangedFiles`) apply glob-level filtering, so this
 * function returns all changed paths under `sourceRoot`.
 *
 * @param sourceRoot - Absolute path to the source directory.
 * @param prevSHA   - The commit SHA from the previous Hem run.
 * @returns Array of relative paths of changed source files.
 * @throws If git is not available, the repo is not a git repo, or the SHA is invalid.
 */
export function computeChangedFiles(
  sourceRoot: string,
  prevSHA: string,
): string[] {
  const absoluteSource = resolve(sourceRoot);

  // Scope git diff to the source directory via `-- .`.
  const cmd = `git diff --name-only ${prevSHA}..HEAD -- .`;
  const output = execSync(cmd, {
    cwd: absoluteSource,
    encoding: "utf-8",
    timeout: 15_000,
  });

  // `git diff --name-only` always returns paths relative to the repo root,
  // regardless of cwd. We need to strip the source directory prefix so the
  // returned paths are relative to sourceRoot (matching FileInfo.path).
  const repoRoot = execSync("git rev-parse --show-toplevel", {
    cwd: absoluteSource,
    encoding: "utf-8",
    timeout: 5_000,
  }).trim();
  const sourceRel = relative(repoRoot, absoluteSource).replace(/\\/g, "/");

  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const normalized = line.replace(/\\/g, "/");
      if (sourceRel && normalized.startsWith(sourceRel + "/")) {
        return normalized.slice(sourceRel.length + 1);
      }
      return normalized;
    });
}

// ── Get Current SHA ───────────────────────────────────────────────────

/**
 * Returns the current HEAD commit SHA.
 *
 * @param sourceRoot - Absolute path to a directory within the git repo.
 * @returns The full commit SHA string.
 * @throws If git is not available or the directory is not in a git repo.
 */
export function getCurrentSHA(sourceRoot: string): string {
  return execSync("git rev-parse HEAD", {
    cwd: resolve(sourceRoot),
    encoding: "utf-8",
    timeout: 5_000,
  }).trim();
}

// ── Detect Changed Doc Files ──────────────────────────────────────────

/**
 * Determines which doc files were created or modified during this Hem run.
 *
 * Uses `git status --porcelain` on the destination directory to find
 * untracked (new) and modified files. This captures changes made by
 * doc agents, post-processing agents, and structural file writes.
 *
 * @param destinationPath - Absolute path to the docs directory.
 * @returns Array of relative paths of new/modified `.md` files.
 */
export function detectChangedDocs(destinationPath: string): string[] {
  const absoluteDest = resolve(destinationPath);

  let output: string;
  try {
    output = execSync("git status --porcelain .", {
      cwd: absoluteDest,
      encoding: "utf-8",
      timeout: 10_000,
    });
  } catch {
    // Not a git repo or git not available — return empty
    return [];
  }

  const structural = new Set(["index.md", "architecture.md", "changelog.md"]);

  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      // git status --porcelain format: "XY <path>" or "XY <path> -> <path>"
      // We want the path portion, which starts at index 3.
      const pathPart = line.slice(3).trim();
      // Handle renames: "old -> new"
      const arrowIdx = pathPart.indexOf(" -> ");
      return arrowIdx >= 0 ? pathPart.slice(arrowIdx + 4) : pathPart;
    })
    .filter((p) => p.endsWith(".md") && !structural.has(p));
}

// ── Write Changelog Entry ─────────────────────────────────────────────

/**
 * Writes (or appends to) the changelog file with a new entry.
 *
 * Entries are prepended after the `# Changelog` heading so the most
 * recent entry is always first. If the file doesn't exist, it is created
 * with the heading.
 *
 * ### Entry format
 *
 * ```markdown
 * ## 2026-02-21T15:30:00.000Z
 * <!-- hem-sha: abc1234 -->
 * - Updated: features/auth.md
 * - Created: layers/database.md
 * ```
 *
 * For initial runs:
 * ```markdown
 * ## 2026-02-21T15:30:00.000Z
 * <!-- hem-sha: abc1234 -->
 * - Initial documentation generation
 * ```
 *
 * @param destinationPath - Absolute path to the docs directory.
 * @param commitSHA       - The HEAD commit SHA at the time of this run.
 * @param docPaths        - Relative paths of docs that were created/updated.
 * @param isInitial       - Whether this is the first Hem run (no prior changelog).
 */
export async function writeChangelogEntry(
  destinationPath: string,
  commitSHA: string,
  docPaths: string[],
  isInitial: boolean,
): Promise<void> {
  const absoluteDest = resolve(destinationPath);
  const changelogPath = join(absoluteDest, "changelog.md");
  const timestamp = new Date().toISOString();

  // Build the new entry
  const entryLines: string[] = [
    `## ${timestamp}`,
    `<!-- hem-sha: ${commitSHA} -->`,
  ];

  if (isInitial) {
    entryLines.push("- Initial documentation generation");
  } else {
    for (const docPath of docPaths.sort()) {
      entryLines.push(`- ${docPath}`);
    }
    if (docPaths.length === 0) {
      entryLines.push("- No documentation changes");
    }
  }

  const entry = entryLines.join("\n");

  // Read existing content (or start fresh)
  let existing = "";
  try {
    existing = await readFile(changelogPath, "utf-8");
  } catch {
    // File doesn't exist — will be created
  }

  let newContent: string;
  if (existing.length === 0) {
    // Brand new file
    newContent = `# Changelog\n\n${entry}\n`;
  } else {
    // Prepend after the "# Changelog" heading line
    const headingEnd = existing.indexOf("\n");
    if (headingEnd >= 0) {
      const heading = existing.slice(0, headingEnd);
      const rest = existing.slice(headingEnd + 1);
      newContent = `${heading}\n\n${entry}\n${rest}`;
    } else {
      // File has content but no newline (unusual) — just prepend
      newContent = `# Changelog\n\n${entry}\n`;
    }
  }

  await mkdir(absoluteDest, { recursive: true });
  await writeFile(changelogPath, newContent, "utf-8");
}
