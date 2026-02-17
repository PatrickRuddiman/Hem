/**
 * Shared type definitions for hemline.
 * All interfaces mirror the data model in specs/001-hemline-cli/data-model.md.
 */

// ── Auth ────────────────────────────────────────────────────────────────

/** Represents the current authentication state detected at startup. */
export interface AuthState {
  /** Whether any LLM provider credentials exist. */
  hasCredentials: boolean;
  /** List of providers with active credentials. */
  connectedProviders: ConnectedProvider[];
  /** Currently resolved model (from --model flag, preferences, or default). */
  activeModel: ModelSelection | undefined;
  /** True if no preferences file exists and no credentials detected. */
  isFirstRun: boolean;
}

/** A provider with active credentials. */
export interface ConnectedProvider {
  /** Provider identifier (e.g., `anthropic`, `opencode`, `github-copilot`). */
  id: string;
  /** Display name (e.g., "Anthropic", "OpenCode Zen"). */
  name: string;
  /** How the provider was authenticated. */
  authMethod: "oauth" | "api-key" | "env-var";
}

/** The resolved model to use for documentation generation. */
export interface ModelSelection {
  /** Provider identifier (e.g., `opencode`, `anthropic`). */
  providerID: string;
  /** Model identifier (e.g., `gpt-5-nano`, `claude-sonnet-4`). */
  modelID: string;
}

/** Persisted user preferences stored in `~/.config/hemline/preferences.json`. */
export interface UserPreferences {
  /** Preferred model selection. */
  model: ModelSelection | undefined;
  /** Whether user acknowledged data security warnings for free models. */
  agreedToFreeModelTerms: boolean;
  /** ISO 8601 timestamp of last successful run. */
  lastUsedAt: string | undefined;
}

/** A free model fetched from the OpenCode Zen catalog. */
export interface FreeModelInfo {
  /** Model identifier in Zen (e.g., `gpt-5-nano`). */
  id: string;
  /** Display name (e.g., "GPT-5 Nano"). */
  name: string;
  /** Always `"opencode"` for Zen models. */
  providerID: string;
  /** Data security classification. */
  dataRetention: "zero-retention" | "may-train" | "unknown";
  /** Human-readable data security note. */
  retentionNote: string;
}

// ── Discovery ───────────────────────────────────────────────────────────

/** Represents a single discovered source file. */
export interface FileInfo {
  /** Relative path from source root (e.g., `user/controller.ts`). */
  path: string;
  /** Absolute filesystem path. */
  absolutePath: string;
  /** File extension including dot (e.g., `.ts`). */
  extension: string;
  /** File size in bytes. */
  size: number;
  /** Whether the file was detected as binary. */
  isBinary: boolean;
}

// ── Grouping ────────────────────────────────────────────────────────────

/** A collection of related source files to be documented together. */
export interface FileGroup {
  /** Unique group identifier (e.g., `user-feature`, `controllers-layer`). */
  id: string;
  /** Human-readable group name (e.g., "User Feature", "Controllers"). */
  label: string;
  /** Whether grouped by feature slice or architectural layer. */
  type: "vertical" | "horizontal";
  /** The files in this group (2-5 files typically). */
  files: FileInfo[];
  /** Common parent directory of the grouped files. */
  directory: string;
}

// ── Planning ────────────────────────────────────────────────────────────

/** The hierarchical plan mapping file groups to documentation topics. */
export interface DocumentationPlan {
  /** Project documentation title. */
  title: string;
  /** Ordered list of documentation topics to generate. */
  groups: PlannedTopic[];
  /** Tree structure for TOC generation. */
  hierarchy: HierarchyNode;
  /** Total number of source files covered. */
  totalFiles: number;
}

/** A single topic within the documentation plan. */
export interface PlannedTopic {
  /** Unique topic identifier. */
  id: string;
  /** Documentation page title. */
  title: string;
  /** The file group this topic documents. */
  group: FileGroup;
  /** Relative path for the output file within destination. */
  outputPath: string;
  /** Hierarchy level. */
  level: "overview" | "module" | "component";
  /** IDs of topics that should be generated first (for context). */
  dependsOn: string[];
}

/** Tree node for the documentation hierarchy. */
export interface HierarchyNode {
  /** Node identifier (matches `PlannedTopic.id` for leaf nodes). */
  id: string;
  /** Display label. */
  label: string;
  /** Child nodes. */
  children: HierarchyNode[];
  /** Output path if this node has a corresponding doc page. */
  outputPath: string | null;
}

// ── Generation ──────────────────────────────────────────────────────────

/** A generated documentation page. */
export interface DocumentationPage {
  /** References `PlannedTopic.id`. */
  topicId: string;
  /** Page title. */
  title: string;
  /** Full Markdown content. */
  content: string;
  /** Relative output path within destination. */
  outputPath: string;
  /** Parsed sections for dedup analysis. */
  sections: PageSection[];
  /** Source file paths this page documents. */
  relatedFiles: string[];
  /** Links to other doc pages. */
  crossReferences: CrossReference[];
  /** Current status. */
  status: "pending" | "generated" | "deduped" | "failed";
  /** Error message if generation failed. */
  error: string | undefined;
}

/** A section within a documentation page, used for dedup analysis. */
export interface PageSection {
  /** Section identifier (heading slug). */
  id: string;
  /** Section heading text. */
  heading: string;
  /** Section body content. */
  content: string;
  /** Key concepts/entities mentioned in this section. */
  concepts: string[];
  /** ID in the Vectra index (set after embedding). */
  vectorId: string | undefined;
}

/** A link between documentation pages. */
export interface CrossReference {
  /** Source page topic ID. */
  fromPageId: string;
  /** Target page topic ID. */
  toPageId: string;
  /** The shared concept being cross-referenced. */
  concept: string;
  /** Target section anchor (e.g., `#user-model`). */
  anchor: string;
}

/** Tracks the state of a single OpenCode documentation session. */
export interface GenerationSession {
  /** OpenCode session ID. */
  sessionId: string;
  /** The `PlannedTopic.id` being documented. */
  topicId: string;
  /** Session status. */
  status: "pending" | "active" | "completed" | "failed" | "retrying";
  /** Unix timestamp when session started. */
  startedAt: number | undefined;
  /** Unix timestamp when session completed. */
  completedAt: number | undefined;
  /** Number of retry attempts (max 1). */
  retryCount: number;
  /** Error message if failed. */
  error: string | undefined;
}

/** Shared context passed to each generation session. */
export interface GenerationContext {
  /** Name of the project being documented. */
  projectName: string;
  /** Summary of all groups (for cross-reference awareness). */
  allGroups: { id: string; label: string; files: string[] }[];
  /** Already-generated pages (grows during parallel generation). */
  completedPages: { id: string; title: string; path: string }[];
  /** Documentation page template to follow. */
  template: string;
}

// ── Progress / UI ───────────────────────────────────────────────────────

/** Terminal progress display state, used as React state in the Ink dashboard component. */
export interface ProgressState {
  /** Current pipeline phase. */
  phase:
    | "discovery"
    | "grouping"
    | "planning"
    | "generation"
    | "dedup"
    | "indexing"
    | "complete"
    | "error";
  /** Display label for the active model (e.g., `anthropic/claude-sonnet-4`). */
  modelLabel: string;
  /** Total files discovered. */
  totalFiles: number;
  /** Number of binary files skipped. */
  binaryFilesSkipped: number;
  /** Total file groups. */
  totalGroups: number;
  /** Number of feature (vertical) groups. */
  featureGroups: number;
  /** Number of layer (horizontal) groups. */
  layerGroups: number;
  /** Total planned documentation pages. */
  totalPages: number;
  /** Per-group status for the generation dashboard. */
  groupStatuses: GroupStatus[];
  /** Dedup phase result. */
  dedupResult: { duplicatesFound: number } | undefined;
  /** Files generated in the indexing phase. */
  indexFiles: string[];
  /** Finished sessions. */
  completedSessions: number;
  /** Failed sessions. */
  failedSessions: number;
  /** Pipeline start timestamp. */
  startedAt: number;
  /** Pipeline completion timestamp. */
  completedAt: number | undefined;
  /** Warnings to display in the summary. */
  warnings: string[];
}

/** Per-group status for the Ink generation dashboard. */
export interface GroupStatus {
  /** References `PlannedTopic.id`. */
  topicId: string;
  /** Relative output file path (e.g., `features/user.md`). */
  outputPath: string;
  /** Human-readable description of files in this group. */
  label: string;
  /** Current status. */
  status: "queued" | "generating" | "completed" | "failed";
}

// ── CLI ─────────────────────────────────────────────────────────────────

/** Parsed command-line arguments. */
export interface CLIOptions {
  /** Source directory path. Default: `"./src"`. */
  source: string;
  /** Destination directory path. Default: `"./docs"`. */
  destination: string;
  /** Glob pattern for file matching. Default: `"**\/*"`. */
  files: string;
  /** Max parallel sessions. Default: `5`. */
  concurrency: number;
  /** Model override (e.g., `"opencode/gpt-5-nano"`). */
  model: string | undefined;
  /** API key for the provider in `model`. Requires `model` to be set. */
  apiKey: string | undefined;
  /** Which subcommand was invoked. Default: `"generate"`. */
  command: "generate" | "auth";
  /** Auth subcommand action. */
  authAction: "login" | "list" | "logout" | undefined;
  /** Provider ID for `auth logout <id>`. */
  authTarget: string | undefined;
  /** Enable verbose logging to stderr. */
  verbose: boolean;
}
