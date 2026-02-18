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
  /** Planned TSG pages for the `tsgs/` folder. */
  tsgTopics: PlannedTopic[];
  /** Whether Phase 5A exploration is needed (always `true` in this feature). */
  explorationRequired: boolean;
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
  level: "overview" | "module" | "component" | "tsg";
  /** IDs of topics that should be generated first (for context). */
  dependsOn: string[];
  /** Symptoms this TSG addresses (only for `level: "tsg"`). */
  tsgSymptoms?: string[];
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
  /** Absolute path to the source root directory. */
  sourceRoot: string;
  /** Summary of all groups (for cross-reference awareness). */
  allGroups: { id: string; label: string; files: string[] }[];
  /** Already-generated pages (grows during parallel generation). */
  completedPages: { id: string; title: string; path: string }[];
  /** Documentation page template to follow. */
  template: string;
  /** All exploration findings from Phase 5A. */
  explorationFindings: ExplorationFindings[];
  /** This specific group's exploration findings. */
  groupFindings?: ExplorationFindings;
  /** Existing documentation files found in destination. */
  existingDocs: Array<{ path: string; content: string }>;
  /** Planned TSG topics for bidirectional linking in prompts. */
  tsgTopics?: PlannedTopic[];
}

// ── Progress / UI ───────────────────────────────────────────────────────

/** Terminal progress display state, used as React state in the Ink dashboard component. */
export interface ProgressState {
  /** Current pipeline phase. */
  phase:
    | "discovery"
    | "grouping"
    | "planning"
    | "exploration"
    | "generation"
    | "dedup"
    | "merge"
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
  /** Per-group status for the exploration dashboard. */
  explorationStatuses: GroupStatus[];
  /** Merge phase result. */
  mergeResult?: { preserved: number; updated: number; added: number };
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

// ── Exploration ────────────────────────────────────────────────────────

/**
 * A question that the code raises which documentation should answer.
 */
export interface CodeQuestion {
  /** The question, phrased as a reader would ask it. */
  question: string;
  /** What in the source code raised this question. */
  context: string;
  /** Question classification. */
  category:
    | "operational"
    | "conceptual"
    | "architectural"
    | "troubleshooting";
  /** Where the answer might be found. */
  suggestedSource?: string;
}

/**
 * An external integration or dependency discovered in the source code.
 */
export interface IntegrationDiscovery {
  /** Integration name (e.g., "Application Insights", "PostgreSQL"). */
  name: string;
  /** Integration category. */
  type:
    | "cloud-service"
    | "database"
    | "messaging"
    | "auth"
    | "monitoring"
    | "storage"
    | "other";
  /** File paths where this integration is configured or used. */
  sourceLocations: string[];
  /** URL to the official documentation. */
  officialDocsUrl?: string;
  /** Operational questions this integration raises. */
  operationalQuestions: string[];
}

/**
 * An indicator that a section of the codebase warrants a diagram
 * or deeper architectural explanation.
 */
export interface ComplexitySignal {
  /** Type of complexity. */
  type:
    | "multi-service"
    | "database-schema"
    | "data-flow"
    | "infrastructure"
    | "state-machine";
  /** What makes this complex. */
  description: string;
  /** Files that contribute to this complexity. */
  involvedFiles: string[];
  /** Suggested Mermaid diagram type. */
  diagramType: "flowchart" | "sequence" | "er" | "c4" | "state";
}

/**
 * A style guide, brand guideline, or design system artifact
 * discovered in the codebase.
 */
export interface StyleGuideReference {
  /** Name of the guide (e.g., "ESLint config", "Brand colors"). */
  name: string;
  /** Path to the configuration or guide file. */
  filePath: string;
  /** Guide category. */
  type:
    | "coding-style"
    | "brand"
    | "design-system"
    | "linter"
    | "formatter"
    | "other";
  /** Brief description of what this guide governs. */
  description: string;
}

/**
 * Output of the ExplorationAgent for a single file group.
 * Captures what questions the code asks, integrations discovered,
 * complexity signals, and cross-group dependencies.
 */
export interface ExplorationFindings {
  /** The `FileGroup.id` this exploration covers. */
  groupId: string;
  /** Questions the code asks that documentation should answer. */
  questions: CodeQuestion[];
  /** External services, libraries, and integrations found. */
  integrations: IntegrationDiscovery[];
  /** Indicators that a diagram or deeper explanation is warranted. */
  complexitySignals: ComplexitySignal[];
  /** IDs of other file groups this group depends on or shares entities with. */
  crossGroupDependencies: string[];
  /** Style guides, brand guidelines, or design system artifacts found. */
  styleGuides: StyleGuideReference[];
  /** One-paragraph summary of what the group does and why it exists. */
  summary: string;
}

// ── Merge ──────────────────────────────────────────────────────────────

/**
 * Output of the MergeAgent for a single documentation page,
 * describing how to handle existing content.
 */
export interface MergeDecision {
  /** Relative path of the documentation page. */
  outputPath: string;
  /** Merge action to take. */
  action:
    | "use-generated"
    | "preserve-existing"
    | "merge"
    | "mark-deprecated"
    | "remove";
  /** The existing documentation content (if it exists). */
  existingContent?: string;
  /** The merged result (only when `action` is `"merge"`). */
  mergedContent?: string;
  /** Why this merge decision was made. */
  rationale: string;
  /** Headings of sections preserved from existing docs. */
  preservedSections: string[];
  /** Headings of sections updated from generated docs. */
  updatedSections: string[];
  /** Headings of new sections added. */
  addedSections: string[];
}

// ── Agent Permissions ──────────────────────────────────────────────────

/**
 * Permission configuration for a single agent class.
 */
export interface AgentPermissionConfig {
  /** OpenCode agent name (e.g., `"hemline-explore"`). */
  agentName: string;
  /** Edit permission. */
  edit: "allow" | "deny";
  /** Bash permission — glob-pattern allowlist or simple allow/deny. */
  bash: Record<string, "allow" | "deny"> | "allow" | "deny";
  /** Webfetch permission. */
  webfetch: "allow" | "deny";
}

// ── TSG (Troubleshooting Guide) ────────────────────────────────────────

/**
 * A troubleshooting guide page — specialized documentation page
 * with operational content.
 */
export interface TSGPage {
  /** References a `PlannedTopic.id`. */
  topicId: string;
  /** TSG title (e.g., "Database Connectivity Troubleshooting"). */
  title: string;
  /** Full Markdown content (may include operational code blocks). */
  content: string;
  /** Always under `tsgs/` directory (e.g., `tsgs/database-connectivity.md`). */
  outputPath: string;
  /** IDs of feature pages that link to this TSG. */
  relatedFeatureIds: string[];
  /** Common symptoms this TSG addresses. */
  symptoms: string[];
  /** Operational commands included in this TSG. */
  commands: string[];
}

// ── Page Templates ─────────────────────────────────────────────────────

/**
 * Data required to fill a documentation page template.
 *
 * Revised from the original template structure to match the
 * WHAT/WHY/HOW template defined in 002-doc-quality-standards.
 */
export interface PageTemplateData {
  /** Page title rendered as H1. */
  title: string;
  /** Brief description of WHAT this module/feature/layer does and WHY it exists. */
  overview: string;
  /** Source files documented on this page. */
  relatedFiles: Array<{ path: string; description: string }>;
  /** HOW section — design decisions, patterns, and architecture. */
  architectureDesign: string;
  /** Key concepts, entities, and domain terminology. */
  keyConcepts: string;
  /** Answers to operational questions about integrations (if applicable). */
  integrationDetails?: string;
  /** Mermaid diagram blocks if complexity warrants visual explanation. */
  diagrams?: string;
  /** Links to related TSG pages. */
  tsgLinks: Array<{ title: string; path: string }>;
  /** Links to related documentation pages. */
  crossReferences: Array<{
    title: string;
    path: string;
    description: string;
  }>;
}

/**
 * Data required to fill a TSG (Troubleshooting Guide) page template.
 *
 * TSG pages follow a diagnosis-oriented structure: symptoms → diagnosis →
 * resolution → prevention, with optional related docs and commands.
 */
export interface TSGTemplateData {
  /** TSG page title (e.g., "Database Connectivity Troubleshooting"). */
  title: string;
  /** Observable symptoms that lead a reader to this TSG. */
  symptoms: string[];
  /** How to diagnose the issue (e.g., log entries, metrics, commands). */
  diagnosis: string;
  /** Steps to resolve the issue. */
  resolution: string;
  /** Actions to prevent recurrence. */
  prevention: string;
  /** Links to related feature/module documentation pages. */
  relatedDocs: Array<{ title: string; path: string }>;
  /** Operational commands referenced in this TSG. */
  commands?: string[];
}
