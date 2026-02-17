# Documentation Generation

## Overview
The documentation generation subsystem is the core production pipeline of hemline. It transforms grouped source files into structured Markdown documentation pages by orchestrating an LLM-assisted agent, a planning module that maps file groups to output topics, a session layer that manages OpenCode SDK communication, and a template system that enforces a consistent page structure. Together these modules implement the read → plan → prompt → parse → write lifecycle that produces the final documentation site.

## Related Files
- `agents/documentation-agent.ts` — LLM-assisted agent that reads source files, builds a structured prompt, sends it to an OpenCode session, and parses the response into a `DocumentationPage`.
- `planner.ts` — Converts `FileGroup` arrays into a `DocumentationPlan` containing `PlannedTopic` entries, output paths, a hierarchy tree, and file counts.
- `session.ts` — Provides the `SessionClient` interface, the `promptAndWait()` blocking helper, and Markdown extraction/parsing utilities (`extractMarkdown`, `parseSections`, `parseCrossReferences`, `parseRelatedFiles`).
- `templates.ts` — Defines the canonical page template with placeholder tokens and a `formatPageFromTemplate()` function that renders `PageTemplateData` into final Markdown.

## Detailed Explanation

### Planning Phase (`planner.ts`)

Documentation generation begins with `createPlan()`, which accepts an array of `FileGroup` objects and a project name. Each group is mapped to a `PlannedTopic` that carries an `id`, a human-readable `title` (derived directly from the group label), and an `outputPath` determined by group type — vertical (feature) groups land under `features/<id>.md`, horizontal (layer) groups under `layers/<id>.md`. The function also constructs a `HierarchyNode` tree with a root node branching into "Features" and "Layers" subtrees, each containing leaf nodes for individual topics. This hierarchy is consumed downstream by the table-of-contents generator in the output module. A `totalFiles` count aggregates file counts across all groups for progress reporting.

### Template System (`templates.ts`)

The `getPageTemplate()` function returns a Markdown string with placeholder tokens (`{title}`, `{overview}`, `{relatedFiles}`, `{explanation}`, `{examples}`, `{crossReferences}`). This template is injected verbatim into LLM prompts so the model knows the exact structure to produce. For programmatic rendering (e.g. fallback or post-processing), `formatPageFromTemplate()` accepts a `PageTemplateData` object and performs the substitution, formatting related files as backtick-quoted bullet items and cross-references as Markdown links with em-dash descriptions.

### Session Layer (`session.ts`)

The `SessionClient` interface abstracts the OpenCode SDK surface to three operations: `session.create`, `session.prompt`, and `session.messages`. This minimal contract makes the agent trivially testable with mock clients.

`promptAndWait()` is a blocking helper that sends a prompt to an existing session and returns the assistant's response parts. It handles `AuthExpiredError` detection at both the exception and result-error levels, re-throwing a domain-specific error that callers can catch to trigger re-authentication flows.

Several pure parsing utilities operate on the raw Markdown returned by the LLM:

- **`extractMarkdown()`** concatenates all text-type response parts and strips wrapping ` ```markdown ``` ` fences that models sometimes emit.
- **`parseSections()`** splits content on H2 headings, producing `PageSection` objects with an auto-generated slug `id`, heading text, body content, and extracted concepts (backtick-quoted identifiers).
- **`parseRelatedFiles()`** scans the "Related Files" H2 section for backtick-quoted file paths.
- **`parseCrossReferences()`** scans the "Cross-References" H2 section for Markdown links matching the `[Title](path) — description` pattern, extracting anchor fragments and deriving target page IDs from the link path.
- **`toSlug()`** and **`extractConcepts()`** are lower-level helpers used by the section parser. `toSlug` converts heading text to a kebab-case identifier; `extractConcepts` collects unique backtick-quoted tokens as a heuristic concept list for downstream deduplication and vector indexing.

### Documentation Agent (`agents/documentation-agent.ts`)

`DocumentationAgent` is the orchestration class that ties everything together for a single topic. Its `run()` method executes a five-step pipeline:

1. **Read** — `readGroupFiles()` reads every file in the topic's `FileGroup` from disk. Files that fail to read receive an `[Error: unable to read file]` placeholder so the pipeline does not abort on a single missing file.

2. **Build prompt** — `buildPrompt()` assembles a structured prompt containing system-level instructions, the page template (from the `GenerationContext`), the full text of every source file, a list of other documentation groups (for cross-reference awareness), any already-completed pages (for contextual consistency), and explicit instructions on how to fill each template section.

3. **Create session** — A new OpenCode session is created with a descriptive title (`hemline: doc — <topic>`). Auth expiration is caught and wrapped in `AuthExpiredError`.

4. **Send prompt** — The assembled prompt is sent via `promptAndWait()`, which blocks until the LLM finishes.

5. **Parse response** — `extractMarkdown()` strips fences, then `parseRelatedFiles()`, `parseSections()`, and `parseCrossReferences()` decompose the raw Markdown into structured metadata. The result is a `DocumentationPage` with status `"generated"`.

An optional `verbose` callback provides detailed logging at each stage, including byte counts, prompt length, session ID, and the full LLM output — useful for debugging prompt quality.

### Design Patterns

- **Separation of pure and effectful code** — `buildPrompt()` and `readGroupFiles()` are static methods on `DocumentationAgent`, making them independently testable without mocking the OpenCode client.
- **Interface-based dependency injection** — `SessionClient` is a plain TypeScript interface, not a concrete SDK class. This enables lightweight test doubles.
- **Graceful degradation** — File read errors produce placeholders rather than aborting the pipeline. Empty LLM responses throw descriptive errors so the orchestrator can mark the page as failed and continue with remaining topics.
- **Auth boundary** — Every SDK call site checks for expired authentication and normalizes it into a single `AuthExpiredError` type, allowing the outer orchestrator to handle re-auth uniformly.

## Usage Examples
```typescript
import { createPlan } from "./planner.js";
import { DocumentationAgent } from "./agents/documentation-agent.js";
import { getPageTemplate } from "./templates.js";
import type { FileGroup, GenerationContext } from "./types.js";
import type { SessionClient } from "./session.js";

// 1. Plan documentation from file groups
const groups: FileGroup[] = [
  {
    id: "auth",
    label: "Authentication",
    type: "vertical",
    files: [
      { path: "src/auth.ts", absolutePath: "/project/src/auth.ts" },
    ],
  },
  {
    id: "middleware",
    label: "Middleware",
    type: "horizontal",
    files: [
      { path: "src/middleware.ts", absolutePath: "/project/src/middleware.ts" },
    ],
  },
];

const plan = createPlan(groups, "MyApp");
// plan.groups[0].outputPath → "features/auth.md"
// plan.groups[1].outputPath → "layers/middleware.md"
// plan.hierarchy.children → [Features, Layers]

// 2. Generate documentation for a single topic
const client: SessionClient = /* OpenCode SDK client instance */;
const agent = new DocumentationAgent(client);

const context: GenerationContext = {
  projectName: "MyApp",
  template: getPageTemplate(),
  allGroups: plan.groups.map((t) => ({
    id: t.id,
    label: t.title,
    files: t.group.files.map((f) => f.path),
  })),
  completedPages: [],
};

const page = await agent.run(plan.groups[0], context, (msg) =>
  process.stderr.write(msg + "\n"),
);

console.log(page.title);          // "Authentication"
console.log(page.outputPath);     // "features/auth.md"
console.log(page.status);         // "generated"
console.log(page.sections.length); // number of H2 sections parsed
console.log(page.crossReferences); // parsed cross-reference links

// 3. Use the template system directly for programmatic rendering
import { formatPageFromTemplate } from "./templates.js";

const markdown = formatPageFromTemplate({
  title: "Authentication",
  overview: "Handles user login, OAuth, and API key management.",
  relatedFiles: [
    { path: "src/auth.ts", description: "Core authentication logic" },
  ],
  explanation: "The auth module detects provider credentials...",
  examples: 'import { authenticate } from "./auth.js";',
  crossReferences: [
    {
      title: "CLI Entry Point",
      path: "features/cli-entry-point.md",
      description: "How auth integrates with the CLI pipeline",
    },
  ],
});
```

## Cross-References
- [CLI Entry Point & Pipeline Orchestration](features/cli-entry-point-pipeline-orchestration.md) — The orchestrator drives the generation pipeline, launching `DocumentationAgent` instances in parallel and managing the OpenCode server lifecycle.
- [Authentication & User Preferences](features/authentication-user-preferences.md) — `AuthExpiredError` and `isAuthExpired()` from the auth module are used throughout the session and agent layers to handle credential expiration.
- [File Discovery & Grouping](features/file-discovery-grouping.md) — Produces the `FileGroup` arrays that the planner transforms into `PlannedTopic` entries for generation.
- [Deduplication & Cross-Reference Indexing](features/deduplication-cross-reference-indexing.md) — Consumes `DocumentationPage` output (sections, concepts, cross-references) for vector-based dedup and index building.
- [Shared Types & Utilities](layers/shared-types-utilities.md) — Defines `PlannedTopic`, `DocumentationPlan`, `DocumentationPage`, `FileGroup`, `PageSection`, `CrossReference`, and other core type contracts used across all generation modules.