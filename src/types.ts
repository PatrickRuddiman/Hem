/**
 * Shared type definitions for Hem.
 * All interfaces mirror the data model in specs/001-hem-cli/data-model.md.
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
  /** Display name (e.g., "Anthropic", "Opencode"). */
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

/** Persisted user preferences stored in `~/.config/hem/preferences.json`. */
export interface UserPreferences {
  /** Preferred model selection. */
  model: ModelSelection | undefined;
  /** Whether user acknowledged data security warnings for free models. */
  agreedToFreeModelTerms: boolean;
  /** ISO 8601 timestamp of last successful run. */
  lastUsedAt: string | undefined;
}

/** Project-local configuration stored in `{cwd}/.hem/config.json`. */
export interface ProjectConfig {
  /** Selected provider and model for this project. */
  model: ModelSelection;
}

/** A free model fetched from the Opencode catalog. */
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
  /** Unique group identifier (e.g., `user`, `auth`, `controllers-layer`). */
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
// (Removed: DocumentationPlan, PlannedTopic, HierarchyNode)
// The pipeline now passes FileGroup[] directly — no plan layer.

// ── Generation ──────────────────────────────────────────────────────────

/**
 * Result of a single doc-agent run for one file group.
 * The agent writes files directly to disk; the pipeline discovers
 * what was produced by scanning the destination directory.
 */
export interface GenerationResult {
  /** The `FileGroup.id` this result corresponds to. */
  groupId: string;
  /** Current status. */
  status: "generated" | "failed";
  /** Error message if generation failed. */
  error: string | undefined;
}

// (Removed: PageSection, CrossReference — dedup and cross-refs handled by
// dedicated post-processing agents that read/write files directly.)

/** Tracks the state of a single OpenCode documentation session. */
export interface GenerationSession {
  /** OpenCode session ID. */
  sessionId: string;
  /** The `FileGroup.id` being documented. */
  groupId: string;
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

/** Shared context passed to each doc-agent session. */
export interface GenerationContext {
  /** Name of the project being documented. */
  projectName: string;
  /** Absolute path to the source root directory. */
  sourceRoot: string;
  /** Absolute path to the documentation destination directory. */
  destinationPath: string;
  /** Summary of all groups (for cross-reference awareness). */
  allGroups: { id: string; label: string; files: string[] }[];
  /** All exploration findings from the exploration phase. */
  explorationFindings: ExplorationFindings[];
  /** This specific group's exploration findings. */
  groupFindings?: ExplorationFindings;
  /** Existing documentation files found in destination (for merge-in-place). */
  existingDocs: Array<{ path: string; content: string }>;
  /**
   * Paths of existing docs that were not selected as highly relevant but
   * still exist in the destination directory. Provided for awareness only
   * (agents know these paths exist but do NOT receive their content).
   */
  mentionedDocPaths?: string[];
}

// ── Progress / UI ───────────────────────────────────────────────────────

/** Terminal progress display state, used as React state in the Ink dashboard component. */
export interface ProgressState {
  /** Current pipeline phase. */
  phase:
    | "discovery"
    | "grouping"
    | "exploration"
    | "generation"
    | "organization"
    | "crossref"
    | "architecture"
    | "indexing"
    | "complete"
    | "error";
  /** Display label for the active model (e.g., `anthropic/claude-sonnet-4`). */
  modelLabel: string;
  /** Human-readable provider display name (e.g., "Anthropic", "Opencode"). */
  providerLabel: string;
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
  /** Total file groups to generate docs for. */
  totalPages: number;
  /** Per-group status for the generation dashboard. */
  groupStatuses: GroupStatus[];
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
  /** Whether all exploration work has finished (all groups settled). */
  explorationComplete: boolean;
}

/** Per-group status for the Ink generation dashboard. */
export interface GroupStatus {
  /** References `FileGroup.id`. */
  groupId: string;
  /** Human-readable group label (e.g., "User Feature"). */
  label: string;
  /** Current status. */
  status: "queued" | "generating" | "completed" | "failed";
  /** Failure reason (populated when `status` is `"failed"`). */
  error?: string;
  /**
   * Sub-agent progress for multi-agent exploration/generation.
   * Present when the project exceeds the large-project threshold and
   * multiple agents are used per group. `total` is the number of
   * sub-agents assigned to this group; `completed` tracks how many
   * have finished successfully.
   */
  subAgentProgress?: { completed: number; total: number };
}

// ── CLI ─────────────────────────────────────────────────────────────────

/**
 * Fields shared by every parsed CLI invocation regardless of subcommand.
 */
export interface BaseCLIOptions {
  /** Which subcommand was invoked. */
  command: "generate" | "auth" | "config";
  /** Enable verbose logging to stderr. */
  verbose: boolean;
}

/**
 * Parsed `hem generate` (default subcommand) options.
 *
 * Carries everything the documentation pipeline needs: source/destination
 * paths, file glob, model overrides, project metadata, and feature flags.
 */
export interface GenerateCLIOptions extends BaseCLIOptions {
  command: "generate";
  /** Source directory path. Default: `"./src"`. */
  source: string;
  /** Destination directory path. Default: `"./docs"`. */
  destination: string;
  /** Glob pattern for file matching. Default: `"**\/*"`. */
  files: string;
  /** Max parallel sessions. Default: auto-detected from system resources via `computeMaxConcurrency()`. */
  concurrency: number;
  /** Model override (e.g., `"opencode/gpt-5-nano"`). */
  model: string | undefined;
  /** API key for the provider in `model`. Requires `model` to be set. */
  apiKey: string | undefined;
  /**
   * Explicit project name override (`--name` flag).
   * When set, skips auto-detection from manifest files.
   */
  name: string | undefined;
  /**
   * Force full re-generation even when a changelog exists.
   * Bypasses diff-scoping and re-documents all source files.
   * Behavior may be unpredictable when docs already exist.
   */
  full: boolean;
  /**
   * Run the pipeline in an isolated git worktree on a new branch, then commit
   * and push the branch for review. The worktree is created at `.hem/worktree/`
   * and removed after the run.
   */
  worktree: boolean;
}

/** Parsed `hem auth [action] [target]` options. */
export interface AuthCLIOptions extends BaseCLIOptions {
  command: "auth";
  /** Auth subcommand action.  When omitted, defaults to `"login"`. */
  authAction: "login" | "list" | "logout" | undefined;
  /** Provider ID for `auth logout <id>`. */
  authTarget: string | undefined;
}

/** Parsed `hem config` options. */
export interface ConfigCLIOptions extends BaseCLIOptions {
  command: "config";
}

/**
 * Discriminated union over the three subcommands.  Use the `command` field
 * to narrow before accessing subcommand-specific fields.
 */
export type CLIOptions = GenerateCLIOptions | AuthCLIOptions | ConfigCLIOptions;

// ── Exploration ────────────────────────────────────────────────────────

/**
 * Output of the ExplorationAgent for a single file group.
 *
 * The exploration agent writes a natural-language report covering:
 * summary, questions to answer, integrations discovered, complexity
 * signals, style guides found, and cross-group dependencies.
 * Downstream agents (doc, arch) consume `text` directly in their prompts.
 */
export interface ExplorationFindings {
  /** The `FileGroup.id` this exploration covers. */
  groupId: string;
  /** Natural-language exploration report produced by the explore agent. */
  text: string;
}

// (Removed: MergeDecision — merge is now handled inline by the doc agent.)

// ── Agent Permissions ──────────────────────────────────────────────────

/**
 * Permission configuration for a single agent class.
 */
export interface AgentPermissionConfig {
  /** OpenCode agent name (e.g., `"hem-explore"`). */
  agentName: string;
  /** Edit permission. */
  edit: "allow" | "deny";
  /** Bash permission — glob-pattern allowlist or simple allow/deny. */
  bash: Record<string, "allow" | "deny"> | "allow" | "deny";
  /** Webfetch permission. */
  webfetch: "allow" | "deny";
}

