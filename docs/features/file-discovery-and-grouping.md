# File Discovery & Grouping

## Overview

The File Discovery & Grouping subsystem is responsible for the first two phases of the hemline documentation pipeline: scanning a source directory for files and organizing those files into semantically meaningful groups that each become a documentation page. Discovery (`discovery.ts`) uses `fast-glob` to locate files, classifies them as text or binary, and excludes the destination directory to prevent documenting generated output. Grouping (`grouping.ts`) applies a two-pass heuristic strategy — feature-vertical grouping by directory structure first, then architectural-layer grouping by file name suffix or parent directory — to partition files into `FileGroup` objects. When an LLM is available, the `GroupingAgent` (`agents/grouping-agent.ts`) can replace the heuristic grouper with semantically richer, import-graph-aware grouping via an OpenCode session. The shared data structures that flow between these modules are defined in `types.ts`.

## Related Files

- **`discovery.ts`** — File scanning engine. Uses `fast-glob` to discover files matching a glob pattern under a source root, classifies each file as binary or text (via extension lookup and null-byte heuristic), excludes the destination directory, and returns a sorted `FileInfo[]` array.
- **`grouping.ts`** — Heuristic file grouper. Assigns files to feature-vertical groups (by directory name) or architectural-layer groups (by file name suffix or containing directory), with single-file groups promoted back to ungrouped. Also exports utility functions (`toKebabCase`, `commonDirectory`) used by the grouping agent.
- **`agents/grouping-agent.ts`** — LLM-assisted grouping agent. Reads file contents, extracts import dependencies via regex, builds a structured prompt, sends it to an OpenCode session, parses the JSON response with hallucination guards, and maps the result to `FileGroup[]`. Returns `null` on any failure so the caller can fall back to heuristic grouping.
- **`types.ts`** — Shared type definitions. Defines `FileInfo`, `FileGroup`, and all other interfaces that flow through the pipeline.

## Detailed Explanation

### File Discovery (`discovery.ts`)

Discovery is the pipeline's entry point. The `discoverFiles` function accepts three arguments — a source path, a glob pattern, and a destination path — and returns a `FileInfo[]` array.

**Destination exclusion (FR-015).** When the destination directory overlaps with or is nested inside the source directory, hemline must avoid documenting its own output. This is handled at two levels: first, `fast-glob` receives an `ignore` pattern computed from the relative path of the destination within the source; second, a post-hoc `isPathWithin` check filters out any files that slipped through (e.g., via symlinks or race conditions). The `isPathWithin` helper uses a trailing-separator prefix comparison to avoid false positives like `/foo/bar` matching `/foo/barbaz`.

**Binary detection (FR-014).** Each file is classified as binary or text through a two-tier strategy:

1. **Extension-based** — A `BINARY_EXTENSIONS` set contains ~30 known binary extensions (images, fonts, archives, executables, compiled artifacts). Files matching any of these are immediately classified as binary.
2. **Content-based fallback** — Files with no extension or an unrecognized extension are inspected by `detectBinaryByContent`, which reads the first 512 bytes and scans for null bytes (`0x00`). This heuristic reliably distinguishes binary from text without reading the entire file.

Binary files are included in the returned array (with `isBinary: true`) rather than silently dropped, allowing downstream phases to count and warn about them.

**Deterministic ordering.** Results are sorted by relative path (`localeCompare`) so that grouping and documentation output are stable across runs.

### Heuristic Grouping (`grouping.ts`)

The `groupFiles` function implements a priority-based grouping strategy:

**Pass 1 — Feature verticals.** Each file's directory path is examined by `extractFeatureName`, which walks directory segments from deepest to shallowest and returns the first segment that is not a known layer directory (e.g., `controllers`, `services`). Files sharing the same feature name are bucketed together. Single-file buckets are dissolved — a "feature" with one file is not a meaningful group.

**Pass 2 — Architectural layers.** Files not assigned to a feature group are checked against two layer-detection mechanisms:
- `detectLayer` matches the file's base name (minus extension) against `LAYER_SUFFIXES` — an ordered list of 36 suffix-to-label mappings (e.g., `.controller` → "Controllers", `.dto` → "DTOs").
- `detectLayerByDirectory` checks the file's containing directory names against `LAYER_DIRECTORIES` — a map of 40+ directory names to layer labels.

Again, single-file layer buckets are dissolved back into the ungrouped pool.

**Pass 3 — Catch-all.** Any remaining files land in an "Other" group.

**Sorting.** Groups are sorted with verticals before horizontals, alphabetically within each type, and "Other" always last.

**Utility exports.** The module also exports `toKebabCase` (for generating slug identifiers) and `commonDirectory` (which computes the longest common directory prefix for a set of files). Both are used by the grouping agent.

### LLM-Assisted Grouping (`agents/grouping-agent.ts`)

The `GroupingAgent` class provides a higher-quality alternative to heuristic grouping when an LLM session is available. Its `run` method executes an eight-step pipeline:

1. **Read files** — `readFiles` loads the content of every discovered file. Files that fail to read receive an error placeholder rather than halting the pipeline.
2. **Analyze imports** — `analyzeImports` extracts local (relative) import dependencies via regex, handling ES module `import/export ... from` statements, dynamic `import()` calls, and CommonJS `require()` calls. The `resolveImportPath` helper resolves specifiers relative to the importing file's directory and handles TypeScript's `.js`→`.ts`/`.tsx` extension mapping.
3. **Build prompt** — `buildPrompt` constructs a structured prompt containing the first 40 lines of each file, the full import dependency graph, grouping rules (2–6 files per group, prefer verticals, allow files in multiple groups), and a strict JSON output schema.
4. **Create session** — A new OpenCode session is created with auth-expiry detection. `AuthExpiredError` is re-thrown rather than swallowed so the caller can surface it to the user.
5. **Send prompt** — The prompt is sent via `promptAndWait` from the session module.
6. **Extract text** — Response parts are filtered to text-type entries and concatenated.
7. **Parse JSON** — `parseResponse` attempts to extract a fenced ` ```json ` block first, then falls back to parsing the entire response as JSON. Every element is validated against the `GroupingResult` schema: required string fields, valid `type` enum, non-empty `files` array.
8. **Map to `FileGroup[]`** — `mapToFileGroups` resolves each file path in the LLM output against the known file set, silently dropping hallucinated paths. Groups with fewer than 2 resolved files are discarded. IDs are normalized via `toKebabCase` and directories computed via `commonDirectory`.

The entire pipeline is wrapped in a try-catch that returns `null` on any non-auth failure, enabling graceful fallback to heuristic grouping.

### Shared Types (`types.ts`)

The `FileInfo` interface carries the per-file metadata produced by discovery: relative path, absolute path, extension, size, and binary flag. The `FileGroup` interface represents a grouping result: an ID, a human-readable label, a type discriminator (`"vertical"` or `"horizontal"`), the member files, and their common parent directory. These types are consumed by every downstream phase — planning, generation, deduplication, and output.

## Usage Examples

```typescript
import { discoverFiles } from "./discovery.js";
import { groupFiles } from "./grouping.js";
import { GroupingAgent } from "./agents/grouping-agent.js";
import type { FileInfo, FileGroup } from "./types.js";

// ── Basic discovery + heuristic grouping ────────────────────────────

const files: FileInfo[] = await discoverFiles(
  "./src",        // source directory
  "**/*",         // glob pattern
  "./docs",       // destination (excluded from results)
);

console.log(`Discovered ${files.length} files`);
console.log(`Binary: ${files.filter((f) => f.isBinary).length}`);

const groups: FileGroup[] = groupFiles(files);

for (const group of groups) {
  console.log(
    `[${group.type}] ${group.label} (${group.files.length} files) — ${group.directory}`,
  );
}

// ── LLM-assisted grouping with fallback ─────────────────────────────

async function groupWithFallback(
  client: SessionClient,
  projectName: string,
  files: FileInfo[],
): Promise<FileGroup[]> {
  const agent = new GroupingAgent(client, projectName);

  const llmGroups = await agent.run(files, (msg) =>
    process.stderr.write(msg + "\n"),
  );

  if (llmGroups) {
    console.log(`LLM produced ${llmGroups.length} groups`);
    return llmGroups;
  }

  // Fall back to heuristic grouping
  console.log("LLM grouping failed, using heuristic fallback");
  return groupFiles(files);
}

// ── Using utility functions directly ────────────────────────────────

import { toKebabCase, commonDirectory } from "./grouping.js";

toKebabCase("User Authentication");  // → "user-authentication"
toKebabCase("DTOs & Schemas");       // → "dtos-schemas"

commonDirectory([
  { path: "src/user/controller.ts" },
  { path: "src/user/service.ts" },
] as FileInfo[]);                    // → "src/user"

// ── Import analysis (static method) ────────────────────────────────

const fileContents = await GroupingAgent.readFiles(files);
const importMap = GroupingAgent.analyzeImports(fileContents);

for (const [file, deps] of importMap) {
  console.log(`${file} imports: ${deps.join(", ")}`);
}
```

## Cross-References

- **CLI Entry Point & Pipeline Orchestration** — `index.ts` and `orchestrator.ts` invoke `discoverFiles` and `groupFiles`/`GroupingAgent.run` as the first two phases of the documentation pipeline. The orchestrator manages the OpenCode server lifecycle that the grouping agent depends on.
- **Authentication & User Preferences** — `auth.ts` provides `isAuthExpired` and `AuthExpiredError`, which the grouping agent uses to detect and propagate expired credentials rather than silently failing.
- **Documentation Generation** — `planner.ts` consumes the `FileGroup[]` output to build a `DocumentationPlan`, and `session.ts` provides the `promptAndWait` function that the grouping agent uses to communicate with OpenCode sessions.
- **Deduplication & Cross-Reference Indexing** — `dedup.ts` and `output.ts` operate on the generated documentation pages downstream, but their cross-reference logic relies on the group boundaries established here.
- **Terminal UI & Progress Display** — `progress.tsx` renders the discovery and grouping phase status (file counts, group counts, feature vs. layer breakdown) using the `ProgressState` type from `types.ts`.
- **Shared Types & Utilities** — `types.ts` defines `FileInfo` and `FileGroup`, the core data structures that flow out of this subsystem into every downstream phase.