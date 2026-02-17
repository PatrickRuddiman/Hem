# Shared Types & Utilities

## Overview

The shared types and utilities layer forms the foundational contract for the entire hemline pipeline. It consists of three modules: a comprehensive type definition file (`types.ts`) that codifies every data structure flowing through the system, a session utilities module (`session.ts`) that provides prompt execution and Markdown parsing helpers used by all agent classes, and a server lifecycle module (`server-utils.ts`) that handles ephemeral port discovery and automatic cleanup of OpenCode server processes. Together, these modules decouple the rest of the codebase from implementation details — agents, orchestrators, and UI components all program against these shared interfaces rather than concrete implementations.

## Related Files

- **`src/types.ts`** — Central type definitions for every domain in hemline: authentication state, file discovery, grouping, planning, documentation generation, progress/UI state, and CLI options. All interfaces mirror the data model specification.
- **`src/session.ts`** — OpenCode session utilities including the `SessionClient` interface, the `promptAndWait()` helper for sending prompts to sessions, and Markdown extraction/parsing functions (`extractMarkdown`, `parseRelatedFiles`, `parseSections`, `parseCrossReferences`, `toSlug`, `extractConcepts`).
- **`src/server-utils.ts`** — Server lifecycle utilities providing `findFreePort()` for ephemeral TCP port discovery and `trackServer()`/`untrackServer()` for automatic cleanup of OpenCode server processes on exit or signal.

## Detailed Explanation

### Type Definitions (`types.ts`)

The type system is organized into seven domain-specific sections that mirror the pipeline stages:

**Auth domain** — `AuthState` captures the credentials landscape at startup, including connected providers, the resolved model selection, and whether this is a first run. `ConnectedProvider` distinguishes between OAuth, API key, and environment variable authentication methods. `ModelSelection` pairs a provider ID with a model ID (e.g., `anthropic/claude-sonnet-4`). `UserPreferences` is persisted to `~/.config/hemline/preferences.json` and tracks the user's chosen model, free-model consent, and last usage timestamp. `FreeModelInfo` models entries from the OpenCode Zen catalog, including data retention classification.

**Discovery domain** — `FileInfo` represents a single source file with its relative path, absolute path, extension, byte size, and binary detection flag. This is the atomic unit that flows into the grouping stage.

**Grouping domain** — `FileGroup` collects 2–5 related `FileInfo` entries under a unique ID and label. The `type` discriminator (`"vertical"` for feature slices, `"horizontal"` for architectural layers) drives how the planner structures documentation topics.

**Planning domain** — `DocumentationPlan` is the top-level output of the planning stage, containing an ordered list of `PlannedTopic` entries and a `HierarchyNode` tree for table-of-contents generation. `PlannedTopic` includes dependency ordering via `dependsOn`, enabling the orchestrator to respect generation order for context-dependent pages. `HierarchyNode` is a recursive tree structure where leaf nodes correspond to actual documentation pages.

**Generation domain** — `DocumentationPage` is the central output artifact, holding the full Markdown content alongside parsed `PageSection` entries and `CrossReference` links. The `status` field tracks the page through its lifecycle: `"pending"` → `"generated"` → `"deduped"` → or `"failed"`. `GenerationSession` tracks the OpenCode session state for a single topic, including retry count (capped at 1). `GenerationContext` provides the shared context injected into every generation session — project name, all group summaries for cross-reference awareness, already-completed pages, and the documentation template.

**Progress/UI domain** — `ProgressState` drives the Ink-based terminal dashboard, tracking the current pipeline phase, file/group/page counts, per-group statuses, dedup results, timing, and warnings. `GroupStatus` provides the per-row state for the generation dashboard grid.

**CLI domain** — `CLIOptions` is the parsed representation of command-line arguments, with defaults documented inline (e.g., source defaults to `"./src"`, concurrency to `5`).

### Session Utilities (`session.ts`)

**`SessionClient` interface** — This is a structural type (duck-typed interface) that mirrors only the subset of the OpenCode SDK client needed for session operations: `create`, `prompt`, and `messages`. By depending on this narrow interface rather than the full SDK type, all agents and the orchestrator can be unit-tested with simple mock objects.

**`promptAndWait()`** — The core prompt execution helper. It wraps `client.session.prompt()` with auth-expiration detection (delegating to `isAuthExpired()` from the auth module) and verbose logging. The function is designed around the SDK's blocking prompt model — the HTTP call waits for the LLM to finish and returns the complete assistant response. Auth expiration is checked both on thrown errors and on the `result.error` field, throwing `AuthExpiredError` in either case.

**Markdown extraction and parsing** — Five parsing functions process the raw LLM output:

- `extractMarkdown()` concatenates text parts and strips wrapping ` ```markdown ` fences that LLMs sometimes add unprompted.
- `parseRelatedFiles()` scans the "Related Files" H2 section for backtick-quoted file paths.
- `parseSections()` splits content at H2 boundaries into `PageSection` objects, each with a slug ID, heading, body content, and extracted concepts.
- `parseCrossReferences()` parses the "Cross-References" H2 section for Markdown links in the format `[Title](path) — description`, deriving target page IDs from the link path.
- `toSlug()` and `extractConcepts()` are lower-level helpers: `toSlug` converts headings to kebab-case anchors, and `extractConcepts` harvests backtick-quoted identifiers as a heuristic for key concepts.

### Server Lifecycle Utilities (`server-utils.ts`)

**`findFreePort()`** — Avoids port conflicts with stale OpenCode processes by binding a temporary `net.Server` to port 0 on `127.0.0.1`, reading the OS-assigned ephemeral port, and immediately closing the server. This is called before every `createOpencode()` invocation.

**`trackServer()` / `untrackServer()`** — Implements a single-slot cleanup pattern. Only one OpenCode server runs at a time (the auth server is torn down before the generation server starts), so a single `activeCleanup` function reference suffices. `ensureHandlers()` lazily registers `process.on("exit")`, `SIGINT`, and `SIGTERM` handlers exactly once. The signal handler calls the cleanup function, removes itself to prevent recursion, and re-raises the signal so the process exits with the correct code. `untrackServer()` clears the slot in `finally` blocks to prevent double-close on normal shutdown.

### Design Patterns

- **Structural typing for testability** — `SessionClient` is a structural interface, not a class or SDK re-export, enabling lightweight mocks.
- **Single-slot resource tracking** — The server cleanup mechanism avoids the complexity of a cleanup registry by leveraging the invariant that only one server is active at a time.
- **Defensive Markdown parsing** — All parsers are lenient, using regex-based extraction that degrades gracefully when LLM output deviates from the expected format.
- **Domain-driven type organization** — Types are grouped by pipeline stage, making it straightforward to understand data flow from discovery through to output.

## Usage Examples

```typescript
import type {
  FileInfo,
  FileGroup,
  DocumentationPlan,
  DocumentationPage,
  PageSection,
  CLIOptions,
  ModelSelection,
  GenerationContext,
} from "./types.js";

import {
  promptAndWait,
  extractMarkdown,
  parseRelatedFiles,
  parseSections,
  parseCrossReferences,
  toSlug,
} from "./session.js";
import type { SessionClient } from "./session.js";

import { findFreePort, trackServer, untrackServer } from "./server-utils.js";

// ── Server lifecycle: discover a port and track the server ──────────

async function startServer() {
  const port = await findFreePort();
  console.log(`Starting OpenCode server on port ${port}`);

  // After createOpencode() resolves:
  const server = { close: () => console.log("Server closed") };
  trackServer(() => server.close());

  try {
    // ... run pipeline ...
  } finally {
    server.close();
    untrackServer(); // prevent double-close on exit
  }
}

// ── Using promptAndWait with a mock SessionClient in tests ──────────

const mockClient: SessionClient = {
  session: {
    async create() {
      return { data: { id: "sess-001" } };
    },
    async prompt({ body }) {
      return {
        data: {
          info: { role: "assistant" },
          parts: [
            {
              type: "text",
              text: `# Auth Module\n\n## Overview\nHandles login.\n\n## Related Files\n- \`src/auth.ts\`\n\n## Cross-References\n[CLI Entry Point](features/cli-entry.md) — pipeline startup`,
            },
          ],
        },
      };
    },
    async messages() {
      return { data: [] };
    },
  },
};

async function generatePage() {
  const { data } = await mockClient.session.create();
  const sessionId = data!.id;

  const parts = await promptAndWait(
    mockClient,
    sessionId,
    [{ type: "text", text: "Document the auth module." }],
    { verbose: (msg) => console.error(msg) },
  );

  // Extract and parse the response
  const markdown = extractMarkdown(parts);
  const relatedFiles = parseRelatedFiles(markdown);
  const sections: PageSection[] = parseSections(markdown);
  const crossRefs = parseCrossReferences(markdown, "auth-module");

  console.log("Related files:", relatedFiles);
  // → ["src/auth.ts"]

  console.log("Sections:", sections.map((s) => s.heading));
  // → ["Overview", "Related Files", "Cross-References"]

  console.log("Cross-refs:", crossRefs);
  // → [{ fromPageId: "auth-module", toPageId: "cli-entry", concept: "pipeline startup", anchor: "" }]
}

// ── Building typed data structures through the pipeline ─────────────

const discoveredFile: FileInfo = {
  path: "user/controller.ts",
  absolutePath: "/project/src/user/controller.ts",
  extension: ".ts",
  size: 2048,
  isBinary: false,
};

const group: FileGroup = {
  id: "user-feature",
  label: "User Feature",
  type: "vertical",
  files: [discoveredFile],
  directory: "user",
};

const context: GenerationContext = {
  projectName: "my-app",
  allGroups: [{ id: group.id, label: group.label, files: ["user/controller.ts"] }],
  completedPages: [],
  template: "# {title}\n\n## Overview\n{overview}",
};

// ── Slug generation for section anchors ─────────────────────────────

console.log(toSlug("Related Files"));     // → "related-files"
console.log(toSlug("Usage Examples"));     // → "usage-examples"
console.log(toSlug("Cross-References"));   // → "cross-references"
```

## Cross-References

- [CLI Entry Point & Pipeline Orchestration](../features/cli-entry-point-and-pipeline-orchestration.md) — `server-utils.ts` is consumed by the orchestrator to manage OpenCode server lifecycle; `CLIOptions` from `types.ts` drives the CLI entry point.
- [Authentication & User Preferences](../features/authentication-and-preferences.md) — `AuthState`, `ConnectedProvider`, `ModelSelection`, `UserPreferences`, and `FreeModelInfo` types define the auth domain contract; `session.ts` imports `isAuthExpired` and `AuthExpiredError` from the auth module.
- [File Discovery & Grouping](../features/file-discovery-and-grouping.md) — `FileInfo` and `FileGroup` types flow from the discovery and grouping stages into the planner.
- [Documentation Generation](../features/documentation-generation.md) — `SessionClient`, `promptAndWait()`, `extractMarkdown()`, `parseRelatedFiles()`, `parseSections()`, and `parseCrossReferences()` are the primary utilities consumed by agent classes; `DocumentationPage`, `GenerationSession`, `GenerationContext`, and `PlannedTopic` types define the generation contract.
- [Deduplication & Cross-Reference Indexing](../features/deduplication-and-cross-reference-indexing.md) — `PageSection` and `CrossReference` types drive the dedup and indexing pipeline; `parseSections()` and `parseCrossReferences()` produce the data structures consumed by dedup agents.
- [Terminal UI & Progress Display](../features/terminal-ui-and-progress-display.md) — `ProgressState` and `GroupStatus` types define the state model for the Ink-based terminal dashboard.