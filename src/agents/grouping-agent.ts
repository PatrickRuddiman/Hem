/**
 * LLM-assisted file grouping agent for hemline.
 *
 * Uses an OpenCode session to analyze source files and produce semantically
 * meaningful documentation groups. Falls back gracefully — returns `null`
 * on any failure so the caller can use heuristic grouping instead.
 *
 * The agent:
 *   1. Reads file contents and extracts import dependencies (programmatic).
 *   2. Builds a structured prompt with file summaries + dependency graph.
 *   3. Sends the prompt to an OpenCode session.
 *   4. Parses the strongly-typed JSON response.
 *   5. Maps results to `FileGroup[]` with hallucination guards.
 */

import { readFile } from "node:fs/promises";
import { promptAndWait, type SessionClient } from "../session.js";
import type { FileInfo, FileGroup } from "../types.js";
import { commonDirectory, toKebabCase } from "../grouping.js";
import { isAuthExpired, AuthExpiredError } from "../auth.js";

// ── Types ───────────────────────────────────────────────────────────────

/** Raw LLM output schema — what the JSON response must match. */
export interface GroupingResult {
  id: string;
  label: string;
  type: "vertical" | "horizontal";
  files: string[];
  rationale: string;
}

// ── Agent ───────────────────────────────────────────────────────────────

/**
 * An agent that uses an LLM to group source files into cohesive
 * documentation topics.
 */
export class GroupingAgent {
  constructor(
    private client: SessionClient,
    private projectName: string,
  ) {}

  /**
   * Run the full grouping pipeline: read → analyze → prompt → parse → map.
   *
   * @param files   - Discovered source files to group.
   * @param verbose - Optional logging callback (writes to stderr).
   * @returns `FileGroup[]` on success, `null` on any failure.
   */
  async run(
    files: FileInfo[],
    verbose?: (msg: string) => void,
  ): Promise<FileGroup[] | null> {
    try {
      // 1. Read file contents
      const fileContents = await GroupingAgent.readFiles(files);
      if (verbose) {
        const totalBytes = fileContents.reduce(
          (sum, f) => sum + f.content.length,
          0,
        );
        verbose(
          `[grouping-agent] Read ${fileContents.length} files (${totalBytes.toLocaleString()} bytes)`,
        );
      }

      // 2. Analyze imports
      const imports = GroupingAgent.analyzeImports(fileContents);
      if (verbose) {
        const totalImports = [...imports.values()].reduce(
          (sum, deps) => sum + deps.length,
          0,
        );
        verbose(
          `[grouping-agent] Found ${totalImports} import relationships`,
        );
      }

      // 3. Build prompt
      const prompt = GroupingAgent.buildPrompt(
        this.projectName,
        fileContents,
        imports,
      );
      if (verbose) {
        verbose(
          `[grouping-agent] Prompt: ${prompt.length.toLocaleString()} chars`,
        );
      }

      // 4. Create session
      let createResult: Awaited<
        ReturnType<typeof this.client.session.create>
      >;
      try {
        createResult = await this.client.session.create({
          body: { title: `hemline: grouping — ${this.projectName}` },
        });
      } catch (err: unknown) {
        if (isAuthExpired(err)) {
          throw new AuthExpiredError("the configured provider", err);
        }
        throw err;
      }

      if (createResult.error || !createResult.data) {
        if (isAuthExpired(createResult.error)) {
          throw new AuthExpiredError(
            "the configured provider",
            createResult.error,
          );
        }
        if (verbose) {
          verbose(
            `[grouping-agent] Session creation failed: ${String(createResult.error ?? "unknown")}`,
          );
        }
        return null;
      }

      const sessionId = createResult.data.id;
      if (verbose) {
        verbose(`[grouping-agent] Session created: ${sessionId}`);
      }

      // 5. Send prompt and wait for response
      const responseParts = await promptAndWait(
        this.client,
        sessionId,
        [{ type: "text" as const, text: prompt }],
        { verbose, agent: "hemline-group" },
      );

      // 6. Extract text from response
      const textParts = responseParts.filter(
        (p): p is { type: "text"; text: string } =>
          p.type === "text" && typeof p.text === "string",
      );
      const response = textParts.map((p) => p.text).join("\n");

      if (verbose) {
        verbose(
          `[grouping-agent] Response: ${response.length.toLocaleString()} chars`,
        );
        verbose(`[grouping-agent] --- LLM output ---`);
        verbose(response);
        verbose(`[grouping-agent] --- end ---`);
      }

      // 7. Parse JSON
      const results = GroupingAgent.parseResponse(response);
      if (!results) {
        if (verbose) {
          verbose(
            `[grouping-agent] Failed to parse JSON from response`,
          );
        }
        return null;
      }

      if (verbose) {
        verbose(
          `[grouping-agent] Parsed ${results.length} groups from LLM`,
        );
      }

      // 8. Map to FileGroup[]
      const filesByPath = new Map(files.map((f) => [f.path, f]));
      const groups = GroupingAgent.mapToFileGroups(results, filesByPath);

      if (groups.length === 0) {
        if (verbose) {
          verbose(
            `[grouping-agent] No valid groups after mapping (all file paths unrecognized?)`,
          );
        }
        return null;
      }

      if (verbose) {
        for (const g of groups) {
          verbose(
            `[grouping-agent] Group "${g.label}" (${g.type}): ${g.files.map((f) => f.path).join(", ")}`,
          );
        }
      }

      return groups;
    } catch (err: unknown) {
      // Re-throw auth errors — those should not be swallowed.
      if (err instanceof AuthExpiredError) {
        throw err;
      }
      if (verbose) {
        const msg =
          err instanceof Error ? err.message : String(err);
        verbose(`[grouping-agent] Error: ${msg}`);
      }
      return null;
    }
  }

  // ── Static helpers (pure functions, easy to unit test) ───────────────

  /**
   * Read file contents for all files. Files that fail to read get an
   * error placeholder.
   */
  static async readFiles(
    files: FileInfo[],
  ): Promise<Array<{ path: string; content: string; size: number }>> {
    const results: Array<{
      path: string;
      content: string;
      size: number;
    }> = [];

    for (const file of files) {
      try {
        const content = await readFile(file.absolutePath, "utf-8");
        results.push({ path: file.path, content, size: file.size });
      } catch {
        results.push({
          path: file.path,
          content: "[Error: unable to read file]",
          size: file.size,
        });
      }
    }

    return results;
  }

  /**
   * Extract import dependencies from file contents via regex.
   *
   * Handles:
   *   - `import ... from "./foo.js"`
   *   - `import ... from "../bar/baz.js"`
   *   - `import("./dynamic.js")`
   *   - `require("./cjs.js")`
   *
   * Only tracks local (relative) imports — ignores node_modules.
   *
   * @returns Map from file path → array of imported file paths.
   */
  static analyzeImports(
    fileContents: Array<{ path: string; content: string }>,
  ): Map<string, string[]> {
    const imports = new Map<string, string[]>();

    // Build a set of known file basenames (without extension) for resolution
    const knownFiles = new Set(fileContents.map((f) => f.path));

    for (const file of fileContents) {
      const deps: string[] = [];

      // Match: import ... from "./path" or import ... from "../path"
      const staticImportPattern =
        /(?:import|export)\s+.*?\s+from\s+["'](\.[^"']+)["']/g;
      // Match: import("./path") or require("./path")
      const dynamicImportPattern =
        /(?:import|require)\s*\(\s*["'](\.[^"']+)["']\s*\)/g;

      for (const pattern of [staticImportPattern, dynamicImportPattern]) {
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(file.content)) !== null) {
          const specifier = match[1]!;
          // Resolve relative to the file's directory
          const resolved = resolveImportPath(
            file.path,
            specifier,
            knownFiles,
          );
          if (resolved) {
            deps.push(resolved);
          }
        }
      }

      if (deps.length > 0) {
        imports.set(file.path, [...new Set(deps)]);
      }
    }

    return imports;
  }

  /**
   * Build the grouping prompt from file summaries and import graph.
   *
   * Includes the first 40 lines of each file plus the dependency graph
   * so the LLM can make informed grouping decisions.
   */
  static buildPrompt(
    projectName: string,
    fileContents: Array<{ path: string; content: string; size: number }>,
    imports: Map<string, string[]>,
  ): string {
    const parts: string[] = [];

    // System instructions
    parts.push(
      `You are analyzing source files for the "${projectName}" project to create documentation groups.`,
      "",
    );

    // File summaries (first 40 lines each)
    parts.push("## File Summaries", "");
    for (const file of fileContents) {
      const lines = file.content.split("\n");
      const summary = lines.slice(0, 40).join("\n");
      const truncated = lines.length > 40 ? ` (showing 40/${lines.length} lines)` : "";
      parts.push(
        `### \`${file.path}\` (${file.size.toLocaleString()} bytes${truncated})`,
        "",
        "```",
        summary,
        "```",
        "",
      );
    }

    // Import dependencies
    if (imports.size > 0) {
      parts.push("## Import Dependencies", "");
      for (const [file, deps] of imports) {
        parts.push(`- ${file} → ${deps.join(", ")}`);
      }
      parts.push("");
    }

    // Task
    parts.push(
      "## Task",
      "",
      "Group these files into cohesive documentation topics. Each group becomes one documentation page.",
      "",
    );

    // Rules
    parts.push(
      "## Rules",
      "",
      "- 2-6 files per group",
      "- Files MAY appear in multiple groups when they are central to multiple features",
      "- Prefer feature-based (\"vertical\") groups that bundle related functionality across layers",
      "- Use \"horizontal\" type only for cross-cutting concerns (e.g., shared utilities, type definitions)",
      "- Every file must appear in at least one group",
      "",
    );

    // Output format
    parts.push(
      "## Output",
      "",
      "Respond with ONLY a JSON array inside a ```json code fence. No other text before or after the fence.",
      "",
      "Each element must match this exact schema:",
      "```json",
      JSON.stringify(
        {
          id: "kebab-case-identifier",
          label: "Human Readable Name",
          type: "vertical | horizontal",
          files: ["relative/path.ts"],
          rationale: "1-sentence explanation",
        },
        null,
        2,
      ),
      "```",
    );

    return parts.join("\n");
  }

  /**
   * Extract and validate JSON from the LLM response.
   *
   * Tries to find a fenced ```json block first, then falls back to
   * parsing the entire response as JSON.
   *
   * @returns Validated array of `GroupingResult`, or `null` if invalid.
   */
  static parseResponse(response: string): GroupingResult[] | null {
    try {
      // Try fenced ```json block
      const fencePattern = /```(?:json)?\s*\n([\s\S]*?)\n```/;
      const match = response.match(fencePattern);
      const raw = match ? match[1]! : response;

      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return null;

      // Validate each element
      for (const item of parsed) {
        if (
          typeof item !== "object" ||
          item === null ||
          typeof item.id !== "string" ||
          typeof item.label !== "string" ||
          typeof item.type !== "string" ||
          !Array.isArray(item.files) ||
          typeof item.rationale !== "string"
        ) {
          return null;
        }
        if (!["vertical", "horizontal"].includes(item.type)) return null;
        if (item.files.length === 0) return null;
        if (!item.files.every((f: unknown) => typeof f === "string")) {
          return null;
        }
      }

      return parsed as GroupingResult[];
    } catch {
      return null;
    }
  }

  /**
   * Map validated LLM results to `FileGroup[]`.
   *
   * Resolves file paths against the known file set, skipping any
   * paths the LLM hallucinated. Computes `directory` via
   * `commonDirectory()` from `grouping.ts`.
   */
  static mapToFileGroups(
    results: GroupingResult[],
    filesByPath: Map<string, FileInfo>,
  ): FileGroup[] {
    const groups: FileGroup[] = [];

    for (const result of results) {
      // Resolve file paths — skip any the LLM hallucinated
      const resolvedFiles: FileInfo[] = [];
      for (const filePath of result.files) {
        const info = filesByPath.get(filePath);
        if (info) {
          resolvedFiles.push(info);
        }
      }

      // Skip groups with fewer than 2 resolved files
      if (resolvedFiles.length < 2) continue;

      groups.push({
        id: toKebabCase(result.id),
        label: result.label,
        type: result.type,
        files: resolvedFiles.sort((a, b) =>
          a.path.localeCompare(b.path),
        ),
        directory: commonDirectory(resolvedFiles),
      });
    }

    return groups;
  }
}

// ── Internal helpers ────────────────────────────────────────────────────

/**
 * Resolve a relative import specifier to a known file path.
 *
 * Handles `.js` extension stripping (TypeScript sources import `.js`
 * but the actual files are `.ts`/`.tsx`).
 */
function resolveImportPath(
  fromFile: string,
  specifier: string,
  knownFiles: Set<string>,
): string | null {
  // Get directory of the importing file
  const parts = fromFile.split("/");
  parts.pop(); // remove filename
  const dir = parts.join("/");

  // Resolve the specifier relative to the importing file
  const segments = (dir ? dir + "/" + specifier : specifier).split("/");
  const resolved: string[] = [];
  for (const seg of segments) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") {
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  const resolvedPath = resolved.join("/");

  // Try direct match
  if (knownFiles.has(resolvedPath)) return resolvedPath;

  // Try stripping .js and adding .ts / .tsx
  const withoutJs = resolvedPath.replace(/\.js$/, "");
  if (knownFiles.has(withoutJs + ".ts")) return withoutJs + ".ts";
  if (knownFiles.has(withoutJs + ".tsx")) return withoutJs + ".tsx";

  // Try the path as-is with .ts / .tsx
  if (knownFiles.has(resolvedPath + ".ts")) return resolvedPath + ".ts";
  if (knownFiles.has(resolvedPath + ".tsx")) return resolvedPath + ".tsx";

  return null;
}
