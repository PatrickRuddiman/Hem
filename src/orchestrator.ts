/**
 * OpenCode server lifecycle management and documentation generation for Hem.
 *
 * Starts the OpenCode server via `createOpencode()` from `@opencode-ai/sdk`,
 * configures model and permission settings, provides a clean shutdown
 * mechanism, and orchestrates parallel documentation generation across all
 * file groups using `p-limit` for concurrency control.
 *
 * Architecture (v2):
 *   - Agents that produce documents write them directly via the edit tool.
 *   - Agents that return structured data return strict JSON only.
 *   - The doc agent has full autonomy over file naming, structure, and
 *     how many files to create per group.
 *   - Permissions are scoped: `edit: "allow"` + `external_directory`
 *     restricted to the destination directory for writing agents.
 *
 * Reference: FR-005, FR-006, FR-007.
 */

import { readFile } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import pLimit from "p-limit";
import fg from "fast-glob";
import type {
  ModelSelection,
  CLIOptions,
  FileGroup,
  GenerationContext,
  GenerationResult,
  GenerationSession,
  ProgressState,
  GroupStatus,
  ExplorationFindings,
  CodeQuestion,
  IntegrationDiscovery,
  ComplexitySignal,
  StyleGuideReference,
} from "./types.js";
import { createOpencode } from "@opencode-ai/sdk";
import { DocumentationAgent } from "./agents/documentation-agent.js";
import { ExplorationAgent } from "./agents/exploration-agent.js";
import { AuthExpiredError } from "./auth.js";
import { findFreePort, trackServer, untrackServer, startWithRetry } from "./server-utils.js";
import { computeMaxConcurrency, describeResourceLimits } from "./resources.js";

// ── Permission Constants ────────────────────────────────────────────────

/**
 * Read-only bash permission set for agents that need filesystem inspection
 * but must never modify files or run arbitrary commands.
 *
 * Reference: T005.
 */
export const READ_ONLY_BASH = {
  "cat *": "allow",
  "head *": "allow",
  "tail *": "allow",
  "grep *": "allow",
  "find *": "allow",
  "ls *": "allow",
  "wc *": "allow",
  "file *": "allow",
  "tree *": "allow",
  "du *": "allow",
  "git status *": "allow",
  "git diff *": "allow",
  "*": "deny",
} as const;

/**
 * Extended bash permission set for organization workers. Inherits all
 * read-only commands from {@link READ_ONLY_BASH} and additionally allows
 * `rm` so workers can delete files when executing arbiter DELETE decisions
 * instead of writing empty content as a deletion proxy.
 */
export const ORG_AGENT_BASH = {
  ...READ_ONLY_BASH,
  "rm *": "allow",
} as const;

// ── Multi-Agent Exploration Constants ────────────────────────────────

/**
 * Total file count threshold above which multi-agent exploration is activated.
 * Below this threshold, the existing 1-agent-per-group behavior is used.
 */
export const LARGE_PROJECT_THRESHOLD = 200;

/**
 * Hard ceiling on exploration sub-agents per group.
 * Actual count is computed by `computeAgentsPerGroup()`.
 */
export const MAX_EXPLORATION_AGENTS_PER_GROUP = 8;

/**
 * Minimum files per sub-agent. Prevents creating sub-agents for trivially
 * small partitions.
 */
const MIN_FILES_PER_AGENT = 3;

/**
 * Compute the number of sub-agents to use per exploration group based on
 * total file count. Returns 1 (no splitting) when below the threshold.
 *
 * Scaling: starts at 4 agents at the threshold, grows to MAX at 2x the threshold.
 */
export function computeAgentsPerGroup(totalFiles: number): number {
  if (totalFiles < LARGE_PROJECT_THRESHOLD) return 1;

  const ratio = totalFiles / LARGE_PROJECT_THRESHOLD;
  // Scale from 4 to MAX_EXPLORATION_AGENTS_PER_GROUP as ratio goes from 1 to 2+
  const agents = Math.min(
    MAX_EXPLORATION_AGENTS_PER_GROUP,
    Math.max(4, Math.round(4 * ratio)),
  );
  return agents;
}

/**
 * Partition a group's files into N sub-groups for parallel exploration.
 * Uses round-robin assignment (files sorted by path for determinism).
 * Each sub-group is a new `FileGroup` with id `{group.id}:sub-{n}`.
 *
 * Returns the original group as a single-element array if agentCount is 1
 * or the group has fewer files than MIN_FILES_PER_AGENT * agentCount.
 */
export function partitionGroupFiles(
  group: FileGroup,
  agentCount: number,
): FileGroup[] {
  if (agentCount <= 1 || group.files.length < MIN_FILES_PER_AGENT * 2) {
    return [group];
  }

  const effectiveAgents = Math.min(
    agentCount,
    Math.floor(group.files.length / MIN_FILES_PER_AGENT),
  );

  if (effectiveAgents <= 1) return [group];

  const sorted = [...group.files].sort((a, b) => a.path.localeCompare(b.path));
  const subGroups: FileGroup[] = [];

  for (let i = 0; i < effectiveAgents; i++) {
    subGroups.push({
      id: `${group.id}:sub-${i + 1}`,
      label: `${group.label} (part ${i + 1}/${effectiveAgents})`,
      type: group.type,
      files: [],
      directory: group.directory,
    });
  }

  for (let i = 0; i < sorted.length; i++) {
    subGroups[i % effectiveAgents]!.files.push(sorted[i]!);
  }

  return subGroups;
}

/**
 * Merge exploration findings from multiple sub-agents that explored
 * different partitions of the same group.
 *
 * Strategy:
 *   - `groupId`: use the original group ID (not the sub-agent IDs)
 *   - `questions`: concatenate, deduplicate by `question` text
 *   - `integrations`: concatenate, deduplicate by `name`; merge `sourceLocations` and `operationalQuestions` for duplicates
 *   - `complexitySignals`: concatenate, deduplicate by `description`
 *   - `crossGroupDependencies`: merge into a Set (unique strings)
 *   - `styleGuides`: concatenate, deduplicate by `filePath`
 *   - `summary`: join all summaries with newline separator
 */
export function mergeExplorationFindings(
  groupId: string,
  findingsArray: ExplorationFindings[],
): ExplorationFindings {
  if (findingsArray.length === 0) {
    return {
      groupId,
      questions: [],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "",
    };
  }

  if (findingsArray.length === 1) {
    return { ...findingsArray[0]!, groupId };
  }

  // Deduplicate questions by question text
  const questionMap = new Map<string, CodeQuestion>();
  for (const f of findingsArray) {
    for (const q of f.questions) {
      if (!questionMap.has(q.question)) {
        questionMap.set(q.question, q);
      }
    }
  }

  // Deduplicate integrations by name, merging sourceLocations + operationalQuestions
  const integrationMap = new Map<string, IntegrationDiscovery>();
  for (const f of findingsArray) {
    for (const integ of f.integrations) {
      const existing = integrationMap.get(integ.name);
      if (existing) {
        const locSet = new Set([...existing.sourceLocations, ...integ.sourceLocations]);
        const qSet = new Set([...existing.operationalQuestions, ...integ.operationalQuestions]);
        integrationMap.set(integ.name, {
          ...existing,
          sourceLocations: [...locSet],
          operationalQuestions: [...qSet],
        });
      } else {
        integrationMap.set(integ.name, { ...integ });
      }
    }
  }

  // Deduplicate complexity signals by description
  const signalMap = new Map<string, ComplexitySignal>();
  for (const f of findingsArray) {
    for (const s of f.complexitySignals) {
      if (!signalMap.has(s.description)) {
        signalMap.set(s.description, s);
      }
    }
  }

  // Merge cross-group dependencies (unique strings)
  const depsSet = new Set<string>();
  for (const f of findingsArray) {
    for (const dep of f.crossGroupDependencies) {
      depsSet.add(dep);
    }
  }

  // Deduplicate style guides by filePath
  const guideMap = new Map<string, StyleGuideReference>();
  for (const f of findingsArray) {
    for (const g of f.styleGuides) {
      if (!guideMap.has(g.filePath)) {
        guideMap.set(g.filePath, g);
      }
    }
  }

  // Combine summaries
  const summaries = findingsArray
    .map((f) => f.summary)
    .filter((s) => s.length > 0);
  const summary = summaries.join("\n\n");

  return {
    groupId,
    questions: [...questionMap.values()],
    integrations: [...integrationMap.values()],
    complexitySignals: [...signalMap.values()],
    crossGroupDependencies: [...depsSet],
    styleGuides: [...guideMap.values()],
    summary,
  };
}

// ── Types ───────────────────────────────────────────────────────────────

/** Options for creating the orchestrator. */
export interface OrchestratorOptions {
  /** Absolute path to the destination directory for generated docs. */
  destinationPath: string;
}

/** The result of `createOrchestrator()`. */
export interface OrchestratorResult {
  /** The OpenCode SDK client for creating sessions and sending prompts. */
  client: Awaited<ReturnType<typeof createOpencode>>["client"];
  /** Cleanly stops the OpenCode server. */
  shutdown: () => Promise<void>;
}

/** Overridable factory for `createOpencode`, used for testing. */
export type CreateOpencodeFn = typeof createOpencode;

// ── Main ────────────────────────────────────────────────────────────────

/**
 * Starts the OpenCode server and returns a client with a shutdown function.
 *
 * Configures the server with:
 *   - `config.model` set to `"providerID/modelID"` from the resolved model.
 *   - `config.permission` — restrictive global baseline.
 *   - `config.agent` — per-agent permission overrides. Writing agents
 *     (doc, arch, org, xref) get `edit: "allow"` with `external_directory`
 *     scoped to the destination directory. Read-only agents (explore, group)
 *     get `edit: "deny"`.
 *
 * @param model   - The resolved model selection (provider + model ID).
 * @param options - Orchestrator options including the destination path.
 * @param factory - Optional `createOpencode` override for testing.
 * @returns An object with `client` and `shutdown`.
 * @throws If the OpenCode server fails to start.
 * @throws If `destinationPath` is empty or blank.
 */
export async function createOrchestrator(
  model: ModelSelection,
  options: OrchestratorOptions,
  factory: CreateOpencodeFn = createOpencode,
  findPort: () => Promise<number> = findFreePort,
): Promise<OrchestratorResult> {
  // Resolve destination to an absolute path to prevent path traversal issues.
  const absoluteDestination = resolve(options.destinationPath);

  if (absoluteDestination.trim() === "") {
    throw new Error(
      "destinationPath must be a non-empty string. " +
        "Provide a valid directory path for generated documentation.",
    );
  }

  // When modelID is "default", omit config.model entirely so the opencode
  // server uses its own default model.
  const modelString =
    model.modelID === "default"
      ? undefined
      : `${model.providerID}/${model.modelID}`;

  // Writing agents get scoped access to the destination directory.
  // NOTE: The SDK's `external_directory` permission only accepts a flat
  // "allow" | "deny" | "ask" value — NOT path-based patterns. Agents are
  // instructed via prompt to only write within the destination directory.
  const writingAgentPermission = {
    edit: "allow" as const,
    bash: READ_ONLY_BASH,
    webfetch: "allow" as const,
    external_directory: "allow" as const,
  };

  // Organization workers additionally need `rm` to execute arbiter DELETE
  // decisions (instead of writing empty content as a deletion proxy).
  const orgAgentPermission = {
    edit: "allow" as const,
    bash: ORG_AGENT_BASH,
    webfetch: "allow" as const,
    external_directory: "allow" as const,
  };

  // Resolve the path to the compiled broadcast MCP server script.
  // At runtime, this file lives at dist/orchestrator.js, so the broadcast
  // script is at dist/broadcast-mcp.js in the same directory.
  const thisDir = dirname(fileURLToPath(import.meta.url));
  const broadcastMcpPath = join(thisDir, "broadcast-mcp.js");

  try {
    const { client, server } = await startWithRetry(async () => {
      const port = await findPort();
      return factory({
        port,
        config: {
          ...(modelString != null && { model: modelString }),
          /*
           * Register the broadcast MCP server for inter-agent communication.
           * Org workers call the `broadcast` tool to relay messages to peers.
           * The orchestrator intercepts these calls via SSE and routes them.
           */
          mcp: {
            "hem-broadcast": {
              type: "local" as const,
              command: ["node", broadcastMcpPath],
              enabled: true,
            },
          },
          /*
           * Safety: Global baseline denies all permissions. Per-agent overrides
           * (below) grant narrowly-scoped access. Any agent name not listed
           * here inherits the deny-all baseline.
           */
          permission: {
            edit: "deny",
            bash: "deny",
            webfetch: "deny",
          },
          /*
           * Per-agent permission overrides.
           *
           * Writing agents (doc, arch, xref):
           *   - edit: "allow" — agents write documentation files directly
           *   - external_directory: scoped to destination directory only
           *   - bash: READ_ONLY_BASH — can inspect source files
           *   - webfetch: "allow" — can fetch external documentation
           *
           * Organization agent (org):
           *   - Same as writing agents, but bash uses ORG_AGENT_BASH which
           *     extends READ_ONLY_BASH with `rm` for executing DELETE decisions
           *
           * Read-only agents (explore, group):
           *   - edit: "deny" — cannot write files
           *   - bash: READ_ONLY_BASH or "deny"
           */
          agent: {
            "hem-explore": {
              permission: {
                edit: "deny",
                bash: READ_ONLY_BASH,
                webfetch: "allow",
              },
            },
            "hem-doc": {
              permission: writingAgentPermission,
            },
            "hem-arch": {
              permission: writingAgentPermission,
            },
            "hem-org": {
              permission: orgAgentPermission,
            },
            "hem-xref": {
              permission: writingAgentPermission,
            },
            "hem-group": {
              permission: {
                edit: "deny",
                bash: READ_ONLY_BASH,
                webfetch: "deny",
              },
            },
          },
        },
      });
    });

    trackServer(() => server.close());

    const shutdown = async (): Promise<void> => {
      server.close();
      untrackServer();
    };

    return { client, shutdown };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : String(error);
    const isPortConflict = /EADDRINUSE|port.*in use|already.*listening/i.test(message);
    const hint = isPortConflict
      ? `  A process is already using this port. Kill stale OpenCode processes or restart your terminal.\n`
      : `  This may be a Node.js version issue (requires 20+) or a network problem.\n`;
    throw new Error(
      `Failed to start OpenCode server: ${message}\n` +
        hint +
        `  Run with --verbose for detailed logs.`,
    );
  }
}

// ── Existing Docs Detection ────────────────────────────────────────────

/**
 * Scans the destination directory for existing `.md` files and reads
 * their content. Used to provide merge context to the doc agent.
 *
 * @param destinationPath - Absolute path to the documentation destination.
 * @param verbose         - Optional verbose logger.
 * @returns An array of `{ path, content }` for each existing `.md` file.
 */
export async function scanExistingDocs(
  destinationPath: string,
  verbose?: (msg: string) => void,
): Promise<Array<{ path: string; content: string }>> {
  const absoluteDestination = resolve(destinationPath);

  if (verbose) {
    verbose(`[orchestrator] Scanning for existing docs in: ${absoluteDestination}`);
  }

  let mdFiles: string[];
  try {
    mdFiles = await fg("**/*.md", {
      cwd: absoluteDestination,
      absolute: false,
      onlyFiles: true,
      dot: false,
    });
  } catch {
    // Destination directory doesn't exist yet — no existing docs.
    if (verbose) {
      verbose("[orchestrator] Destination directory does not exist; skipping existing docs scan");
    }
    return [];
  }

  if (mdFiles.length === 0) {
    if (verbose) {
      verbose("[orchestrator] No existing .md files found in destination");
    }
    return [];
  }

  if (verbose) {
    verbose(`[orchestrator] Found ${mdFiles.length} existing .md file(s)`);
  }

  const existingDocs: Array<{ path: string; content: string }> = [];

  for (const relPath of mdFiles) {
    const absPath = join(absoluteDestination, relPath);
    try {
      const content = await readFile(absPath, "utf-8");
      existingDocs.push({ path: relPath, content });
    } catch (err: unknown) {
      if (verbose) {
        const msg = err instanceof Error ? err.message : String(err);
        verbose(`[orchestrator] Could not read existing doc "${relPath}": ${msg}`);
      }
    }
  }

  if (verbose) {
    verbose(
      `[orchestrator] Successfully read ${existingDocs.length}/${mdFiles.length} existing doc(s)`,
    );
  }

  return existingDocs;
}

// ── Per-group doc relevance filtering ─────────────────────────────────

/** Maximum number of existing docs to include with full content per group. */
const MAX_RELEVANT_DOCS = 10;

/**
 * Extracts keywords from a string by splitting on non-alphanumeric characters,
 * lowercasing, and filtering out short/common words.
 */
function extractKeywords(text: string): Set<string> {
  const STOP_WORDS = new Set([
    "the", "a", "an", "and", "or", "but", "in", "on", "at", "to", "for",
    "of", "with", "by", "from", "is", "are", "was", "were", "be", "been",
    "has", "have", "had", "do", "does", "did", "this", "that", "it", "its",
    "not", "no", "so", "if", "as", "we", "our", "can", "will", "may",
    "should", "would", "could", "each", "all", "any", "both",
  ]);
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));
  return new Set(words);
}

/**
 * Scores a single existing doc's relevance to a file group.
 *
 * Signals (additive):
 *  1. **Path overlap**: shared directory segments between the doc path and
 *     the group's file paths / common directory.
 *  2. **Label match**: words from the group label appearing in the doc's
 *     first 300 characters (headings/title area).
 *  3. **Topic match**: keywords from the group's exploration findings
 *     (summary, question texts, integration names) appearing in doc content.
 */
function scoreDoc(
  doc: { path: string; content: string },
  group: FileGroup,
  topicKeywords: Set<string>,
): number {
  let score = 0;

  // 1. Path overlap — shared directory segments
  const docSegments = doc.path.toLowerCase().replace(/\.md$/, "").split(/[/\\]+/);
  const groupDir = group.directory.toLowerCase();
  const groupDirSegments = groupDir.split(/[/\\]+/).filter(Boolean);
  const groupFileSegments = group.files
    .flatMap((f) => f.path.toLowerCase().split(/[/\\]+/))
    .filter(Boolean);

  const pathPool = new Set([...groupDirSegments, ...groupFileSegments]);
  for (const seg of docSegments) {
    if (seg.length > 1 && pathPool.has(seg)) {
      score += 3;
    }
  }

  // 2. Label match — group label words in doc heading area
  const headingArea = doc.content.slice(0, 300).toLowerCase();
  const labelWords = group.label
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);
  for (const word of labelWords) {
    if (headingArea.includes(word)) {
      score += 2;
    }
  }

  // Group ID segments (e.g., "user-auth" → ["user", "auth"])
  const idSegments = group.id
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);
  for (const seg of idSegments) {
    if (headingArea.includes(seg)) {
      score += 2;
    }
  }

  // 3. Topic match — exploration keywords in doc content
  if (topicKeywords.size > 0) {
    const docKeywords = extractKeywords(doc.content);
    let topicHits = 0;
    for (const kw of topicKeywords) {
      if (docKeywords.has(kw)) {
        topicHits++;
      }
    }
    // Diminishing returns: first 5 hits are worth more
    score += Math.min(topicHits, 5) * 1 + Math.max(0, topicHits - 5) * 0.3;
  }

  return score;
}

/**
 * Builds topic keywords from a group's exploration findings for relevance scoring.
 */
function buildTopicKeywords(findings: ExplorationFindings | undefined): Set<string> {
  if (!findings) return new Set();

  const parts: string[] = [];

  if (findings.summary) {
    parts.push(findings.summary);
  }
  for (const q of findings.questions) {
    parts.push(q.question);
    if (q.context) parts.push(q.context);
  }
  for (const i of findings.integrations) {
    parts.push(i.name);
    for (const oq of i.operationalQuestions) {
      parts.push(oq);
    }
  }
  for (const cs of findings.complexitySignals) {
    parts.push(cs.description);
  }

  return extractKeywords(parts.join(" "));
}

/**
 * Filters the full set of existing docs down to the most relevant subset
 * for a specific file group.
 *
 * Returns:
 *  - `relevantDocs`: up to `MAX_RELEVANT_DOCS` docs with full content,
 *     sorted by relevance score (highest first).
 *  - `mentionedPaths`: paths of remaining docs (no content) so the agent
 *     knows they exist.
 *
 * Relevance is scored by path overlap with the group's files/directory,
 * label/ID keyword matches in the doc heading, and topic keyword overlap
 * from the group's exploration findings.
 */
export function filterRelevantDocs(
  allDocs: Array<{ path: string; content: string }>,
  group: FileGroup,
  groupFindings: ExplorationFindings | undefined,
): {
  relevantDocs: Array<{ path: string; content: string }>;
  mentionedPaths: string[];
} {
  if (allDocs.length <= MAX_RELEVANT_DOCS) {
    return { relevantDocs: allDocs, mentionedPaths: [] };
  }

  const topicKeywords = buildTopicKeywords(groupFindings);

  // Score each doc
  const scored = allDocs.map((doc) => ({
    doc,
    score: scoreDoc(doc, group, topicKeywords),
  }));

  // Sort by score descending, stable on original order for ties
  scored.sort((a, b) => b.score - a.score);

  const relevantDocs = scored.slice(0, MAX_RELEVANT_DOCS).map((s) => s.doc);
  const mentionedPaths = scored.slice(MAX_RELEVANT_DOCS).map((s) => s.doc.path);

  return { relevantDocs, mentionedPaths };
}

// ── Exploration Phase ─────────────────────────────────────────────────

/**
 * Runs the exploration phase for all groups in parallel.
 *
 * Each group gets its own ExplorationAgent session. Results are collected
 * via `Promise.allSettled` — failed explorations are logged as warnings
 * but do not abort the pipeline.
 *
 * @param explorationAgent - The exploration agent instance.
 * @param groups           - The file groups to explore.
 * @param options          - CLI options including source path and concurrency.
 * @param onProgress       - Callback to update progress state.
 * @param onGroupComplete  - Optional callback invoked each time a group's
 *                           exploration finishes successfully. Used by the
 *                           streaming pipeline to launch doc agents eagerly.
 * @returns All successful `ExplorationFindings[]`.
 */
export async function runExploration(
  explorationAgent: ExplorationAgent,
  groups: FileGroup[],
  options: CLIOptions,
  onProgress: (state: Partial<ProgressState>) => void,
  onGroupComplete?: (groupId: string, findings: ExplorationFindings) => void,
): Promise<ExplorationFindings[]> {
  const sourceRoot = resolve(options.source);

  const verbose = options.verbose
    ? (msg: string) => {
        const ts = new Date().toISOString().slice(11, 23);
        process.stderr.write(`[${ts}] ${msg}\n`);
      }
    : undefined;

  const effectiveConcurrency = computeMaxConcurrency(options.concurrency);

  if (verbose) {
    verbose(`[orchestrator] Resource limits: ${describeResourceLimits(options.concurrency)}`);
    verbose(`[orchestrator] Starting exploration: ${groups.length} groups, concurrency=${effectiveConcurrency}`);
  }

  // Build allGroups summary for cross-group awareness
  const allGroups = groups.map((group) => ({
    id: group.id,
    label: group.label,
    files: group.files.map((f) => f.path),
  }));

  // Compute total file count to determine if multi-agent exploration is needed
  const totalFiles = groups.reduce((sum, g) => sum + g.files.length, 0);
  const agentsPerGroup = computeAgentsPerGroup(totalFiles);
  const isMultiAgent = agentsPerGroup > 1;

  if (verbose && isMultiAgent) {
    verbose(`[orchestrator] Large project detected: ${totalFiles} files → ${agentsPerGroup} agents per group`);
  }

  // Initialize per-group exploration status for the dashboard
  const explorationStatuses: GroupStatus[] = groups.map((group) => ({
    groupId: group.id,
    label: group.label,
    status: "queued" as const,
    ...(isMultiAgent ? { subAgentProgress: { completed: 0, total: 0 } } : {}),
  }));

  onProgress({
    phase: "exploration",
    explorationStatuses: [...explorationStatuses],
  });

  const limit = pLimit(effectiveConcurrency);

  // ── Single-agent path (existing behavior, totalFiles < threshold) ──
  if (!isMultiAgent) {
    const results = await Promise.allSettled(
      groups.map((group, i) =>
        limit(async (): Promise<ExplorationFindings> => {
          explorationStatuses[i] = { ...explorationStatuses[i]!, status: "generating" };
          onProgress({
            explorationStatuses: [...explorationStatuses],
          });

          try {
            const findings = await explorationAgent.run(
              group,
              sourceRoot,
              allGroups,
              verbose,
            );

            explorationStatuses[i] = { ...explorationStatuses[i]!, status: "completed" };
            onProgress({
              explorationStatuses: [...explorationStatuses],
            });

            onGroupComplete?.(group.id, findings);

            return findings;
          } catch (firstError: unknown) {
            if (firstError instanceof AuthExpiredError) {
              throw firstError;
            }

            const firstMessage =
              firstError instanceof Error ? firstError.message : String(firstError);

            if (verbose) {
              verbose(`[orchestrator] Exploration failed for "${group.id}": ${firstMessage}`);
              verbose(`[orchestrator] Retrying exploration for "${group.id}" (attempt 2)...`);
            }

            // First attempt failed — retry once
            explorationStatuses[i] = { ...explorationStatuses[i]!, status: "generating" };
            onProgress({
              explorationStatuses: [...explorationStatuses],
            });

            try {
              const findings = await explorationAgent.run(
                group,
                sourceRoot,
                allGroups,
                verbose,
              );

              explorationStatuses[i] = { ...explorationStatuses[i]!, status: "completed" };
              onProgress({
                explorationStatuses: [...explorationStatuses],
              });

              onGroupComplete?.(group.id, findings);

              return findings;
            } catch (retryError: unknown) {
              if (retryError instanceof AuthExpiredError) {
                throw retryError;
              }

              const retryMessage =
                retryError instanceof Error ? retryError.message : String(retryError);

              if (verbose) {
                verbose(`[orchestrator] Exploration retry failed for "${group.id}": ${retryMessage}`);
              }

              explorationStatuses[i] = {
                ...explorationStatuses[i]!,
                status: "failed",
                error: retryMessage,
              };
              onProgress({
                explorationStatuses: [...explorationStatuses],
              });

              throw retryError;
            }
          }
        }),
      ),
    );

    // Check for AuthExpiredError in settled results
    for (const result of results) {
      if (
        result.status === "rejected" &&
        result.reason instanceof AuthExpiredError
      ) {
        throw result.reason;
      }
    }

    // Collect successful findings, log warnings for failures
    const allFindings: ExplorationFindings[] = [];
    const warnings: string[] = [];

    for (let i = 0; i < results.length; i++) {
      const result = results[i]!;
      if (result.status === "fulfilled") {
        allFindings.push(result.value);
      } else {
        const groupId = groups[i]!.id;
        const errorMsg =
          result.reason instanceof Error
            ? result.reason.message
            : String(result.reason);
        warnings.push(
          `Exploration failed for "${groupId}": ${errorMsg}`,
        );
      }
    }

    if (warnings.length > 0) {
      onProgress({ warnings });
      if (verbose) {
        for (const warning of warnings) {
          verbose(`[orchestrator] WARNING: ${warning}`);
        }
      }
    }

    if (verbose) {
      verbose(
        `[orchestrator] Exploration complete: ${allFindings.length}/${groups.length} groups explored successfully`,
      );
    }

    onProgress({ explorationComplete: true });

    return allFindings;
  }

  // ── Multi-agent path (totalFiles >= threshold) ─────────────────────

  if (verbose) {
    verbose(`[orchestrator] Multi-agent exploration: ${groups.length} groups × up to ${agentsPerGroup} agents`);
  }

  // For each group, partition files into sub-groups and run sub-agents.
  // All sub-agents across all groups share the same p-limit instance.
  const results = await Promise.allSettled(
    groups.map((group, i) => {
      const subGroups = partitionGroupFiles(group, agentsPerGroup);
      const subAgentCount = subGroups.length;

      // Update status with sub-agent count
      explorationStatuses[i] = {
        ...explorationStatuses[i]!,
        status: "generating",
        subAgentProgress: { completed: 0, total: subAgentCount },
      };
      onProgress({
        explorationStatuses: [...explorationStatuses],
      });

      if (verbose) {
        verbose(
          `[orchestrator] Group "${group.id}": ${group.files.length} files → ${subAgentCount} sub-agent(s)`,
        );
      }

      // Run all sub-agents for this group, each through p-limit
      return (async (): Promise<ExplorationFindings> => {
        let subAgentsCompleted = 0;

        /**
         * Run a single sub-agent with retry logic.
         * Returns the findings on success, or throws on double failure.
         */
        const runSubAgent = async (subGroup: FileGroup): Promise<ExplorationFindings> => {
          try {
            return await explorationAgent.run(subGroup, sourceRoot, allGroups, verbose);
          } catch (firstError: unknown) {
            if (firstError instanceof AuthExpiredError) throw firstError;

            const firstMessage =
              firstError instanceof Error ? firstError.message : String(firstError);
            if (verbose) {
              verbose(`[orchestrator] Sub-agent failed for "${subGroup.id}": ${firstMessage}`);
              verbose(`[orchestrator] Retrying sub-agent "${subGroup.id}" (attempt 2)...`);
            }

            try {
              return await explorationAgent.run(subGroup, sourceRoot, allGroups, verbose);
            } catch (retryError: unknown) {
              if (retryError instanceof AuthExpiredError) throw retryError;

              const retryMessage =
                retryError instanceof Error ? retryError.message : String(retryError);
              if (verbose) {
                verbose(`[orchestrator] Sub-agent retry failed for "${subGroup.id}": ${retryMessage}`);
              }
              throw retryError;
            }
          }
        };

        const subResults = await Promise.allSettled(
          subGroups.map((subGroup) =>
            limit(async () => {
              const findings = await runSubAgent(subGroup);
              subAgentsCompleted++;
              explorationStatuses[i] = {
                ...explorationStatuses[i]!,
                subAgentProgress: { completed: subAgentsCompleted, total: subAgentCount },
              };
              onProgress({
                explorationStatuses: [...explorationStatuses],
              });
              return findings;
            }),
          ),
        );

        // Check for AuthExpiredError in sub-results
        for (const sub of subResults) {
          if (sub.status === "rejected" && sub.reason instanceof AuthExpiredError) {
            throw sub.reason;
          }
        }

        // Collect successful sub-findings
        const successfulFindings: ExplorationFindings[] = [];
        const subWarnings: string[] = [];

        for (let j = 0; j < subResults.length; j++) {
          const sub = subResults[j]!;
          if (sub.status === "fulfilled") {
            successfulFindings.push(sub.value);
          } else {
            const subGroupId = subGroups[j]!.id;
            const errorMsg =
              sub.reason instanceof Error ? sub.reason.message : String(sub.reason);
            subWarnings.push(`Sub-agent failed for "${subGroupId}": ${errorMsg}`);
          }
        }

        if (subWarnings.length > 0 && verbose) {
          for (const w of subWarnings) {
            verbose(`[orchestrator] WARNING: ${w}`);
          }
        }

        // If ALL sub-agents failed, mark the group as failed and throw
        if (successfulFindings.length === 0) {
          explorationStatuses[i] = {
            ...explorationStatuses[i]!,
            status: "failed",
            error: `All ${subAgentCount} sub-agents failed`,
          };
          onProgress({ explorationStatuses: [...explorationStatuses] });
          throw new Error(`All ${subAgentCount} sub-agents failed for group "${group.id}"`);
        }

        // Merge sub-findings into one ExplorationFindings for this group
        const merged = mergeExplorationFindings(group.id, successfulFindings);

        // Mark group as completed
        explorationStatuses[i] = {
          ...explorationStatuses[i]!,
          status: "completed",
          subAgentProgress: { completed: subAgentsCompleted, total: subAgentCount },
        };
        onProgress({ explorationStatuses: [...explorationStatuses] });

        // Notify streaming pipeline gate
        onGroupComplete?.(group.id, merged);

        if (verbose) {
          verbose(
            `[orchestrator] Group "${group.id}": merged ${successfulFindings.length}/${subAgentCount} sub-findings → ` +
              `${merged.questions.length} questions, ${merged.integrations.length} integrations`,
          );
        }

        return merged;
      })();
    }),
  );

  // Check for AuthExpiredError in group-level results
  for (const result of results) {
    if (
      result.status === "rejected" &&
      result.reason instanceof AuthExpiredError
    ) {
      throw result.reason;
    }
  }

  // Collect successful findings, log warnings for failures
  const allFindings: ExplorationFindings[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < results.length; i++) {
    const result = results[i]!;
    if (result.status === "fulfilled") {
      allFindings.push(result.value);
    } else {
      const groupId = groups[i]!.id;
      const errorMsg =
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason);
      warnings.push(
        `Exploration failed for "${groupId}": ${errorMsg}`,
      );
    }
  }

  if (warnings.length > 0) {
    onProgress({ warnings });
    if (verbose) {
      for (const warning of warnings) {
        verbose(`[orchestrator] WARNING: ${warning}`);
      }
    }
  }

  if (verbose) {
    verbose(
      `[orchestrator] Exploration complete: ${allFindings.length}/${groups.length} groups explored successfully`,
    );
  }

  onProgress({ explorationComplete: true });

  return allFindings;
}

// ── Documentation Generation Phase ────────────────────────────────────

/**
 * Runs the doc agent for a single file group.
 *
 * The agent writes documentation files directly via the edit tool.
 * The pipeline discovers what was produced by scanning the destination
 * directory afterward.
 *
 * @param agent           - The documentation agent instance.
 * @param group           - The file group to document.
 * @param context         - Shared generation context.
 * @param verbose         - Optional verbose logger.
 * @returns A `GenerationResult` indicating success or failure.
 */
export async function runDocAgent(
  agent: DocumentationAgent,
  group: FileGroup,
  context: GenerationContext,
  verbose?: (msg: string) => void,
): Promise<GenerationResult> {
  await agent.run(group, context, verbose);

  if (verbose) {
    verbose(
      `[orchestrator] Doc agent completed for "${group.id}"`,
    );
  }

  return {
    groupId: group.id,
    status: "generated",
    error: undefined,
  };
}

/**
 * Generates documentation for all file groups in parallel.
 *
 * Implements a streaming pipeline that overlaps exploration and documentation:
 *   - **Exploration + existing docs scan** run in parallel.
 *   - **Documentation** for each group starts as soon as its exploration
 *     finishes, rather than waiting for all explorations to complete.
 *   - Each doc agent receives accumulated exploration findings at launch time.
 *
 * When no `explorationAgent` is provided, all doc agents launch immediately.
 *
 * @param agent              - The documentation agent instance.
 * @param groups             - The file groups to document.
 * @param options            - CLI options including source/destination paths.
 * @param onProgress         - Callback to update progress state.
 * @param explorationAgent   - Optional exploration agent.
 * @returns Results, exploration findings, and existing docs.
 */
export async function generateDocumentation(
  agent: DocumentationAgent,
  groups: FileGroup[],
  options: CLIOptions,
  onProgress: (state: Partial<ProgressState>) => void,
  explorationAgent?: ExplorationAgent,
): Promise<{
  results: GenerationResult[];
  explorationFindings: ExplorationFindings[];
  existingDocs: Array<{ path: string; content: string }>;
}> {
  const destinationPath = resolve(options.destination);
  const projectName = options.name ?? resolve(options.source).split("/").pop() ?? "project";

  const verbose = options.verbose
    ? (msg: string) => {
        const ts = new Date().toISOString().slice(11, 23);
        process.stderr.write(`[${ts}] ${msg}\n`);
      }
    : undefined;

  // ── Per-group exploration gates ─────────────────────────────────
  // Each group gets a promise that resolves when its exploration finishes
  // (or immediately if no exploration agent is provided).
  const groupGates = new Map<string, { resolve: (findings: ExplorationFindings | undefined) => void; reject: (err: unknown) => void }>();
  const groupGatePromises = new Map<string, Promise<ExplorationFindings | undefined>>();

  for (const group of groups) {
    const gate = {} as { resolve: (findings: ExplorationFindings | undefined) => void; reject: (err: unknown) => void };
    const promise = new Promise<ExplorationFindings | undefined>((res, rej) => {
      gate.resolve = res;
      gate.reject = rej;
    });
    // Suppress unhandled-rejection warnings: gate promises may be rejected
    // before the doc agent starts awaiting (due to concurrency limits).
    // The await at the doc agent still re-throws the rejection.
    promise.catch(() => {});
    groupGates.set(group.id, gate);
    groupGatePromises.set(group.id, promise);
  }

  // Accumulated findings — grows as explorations complete.
  const allFindings: ExplorationFindings[] = [];

  // ── Launch exploration + existingDocs scan in parallel ───────────
  let explorationPromise: Promise<ExplorationFindings[]> | undefined;
  let existingDocsPromise: Promise<Array<{ path: string; content: string }>>;

  if (explorationAgent) {
    if (verbose) {
      verbose(`[orchestrator] Exploration phase: ${groups.length} groups`);
    }

    explorationPromise = runExploration(
      explorationAgent,
      groups,
      options,
      onProgress,
      // Streaming callback: resolve the gate for each completed group
      (groupId, findings) => {
        allFindings.push(findings);
        groupGates.get(groupId)?.resolve(findings);
      },
    );

    // When exploration fully settles, resolve any remaining gates for groups
    // whose exploration failed so their doc agents can proceed without findings.
    // On AuthExpiredError, reject all remaining gates to abort doc agents.
    explorationPromise.then(
      () => {
        for (const gate of groupGates.values()) {
          gate.resolve(undefined);
        }
      },
      (err: unknown) => {
        if (err instanceof AuthExpiredError) {
          // Reject remaining gates — doc agents will propagate the error
          for (const gate of groupGates.values()) {
            gate.reject(err);
          }
        } else {
          // Non-auth errors: still let doc agents proceed
          for (const gate of groupGates.values()) {
            gate.resolve(undefined);
          }
        }
      },
    );
  } else {
    // No exploration — resolve all gates immediately
    for (const gate of groupGates.values()) {
      gate.resolve(undefined);
    }
  }

  // Scan existing docs in parallel with exploration
  existingDocsPromise = scanExistingDocs(destinationPath, verbose);

  // ── Wait for existing docs (needed before launching any doc agent) ──
  const existingDocs = await existingDocsPromise;

  if (verbose) {
    verbose(
      `[orchestrator] Existing docs: ${existingDocs.length} file(s) found` +
        (existingDocs.length > 0 ? " — will provide to doc agents for merge" : ""),
    );
  }

  // ── Documentation phase ─────────────────────────────────────────

  if (verbose) {
    verbose(`[orchestrator] Documentation phase: ${groups.length} groups, concurrency=${options.concurrency}`);
  }

  // Initialize per-group session tracking
  const sessions: GenerationSession[] = groups.map((group) => ({
    sessionId: "",
    groupId: group.id,
    status: "pending" as const,
    startedAt: undefined,
    completedAt: undefined,
    retryCount: 0,
    error: undefined,
  }));

  // Initialize per-group status for the dashboard
  const groupStatuses: GroupStatus[] = groups.map((group) => ({
    groupId: group.id,
    label: group.label,
    status: "queued" as const,
  }));

  let completedSessions = 0;
  let failedSessions = 0;

  onProgress({
    phase: "generation",
    groupStatuses: [...groupStatuses],
    completedSessions: 0,
    failedSessions: 0,
  });

  const docConcurrency = computeMaxConcurrency(options.concurrency);

  // ── Multi-agent documentation detection ──────────────────────────
  const totalFiles = groups.reduce((sum, g) => sum + g.files.length, 0);
  const docAgentsPerGroup = computeAgentsPerGroup(totalFiles);
  const isMultiAgentDoc = docAgentsPerGroup > 1;

  if (verbose) {
    verbose(
      `[orchestrator] Starting documentation: ${groups.length} groups, concurrency=${docConcurrency}` +
        (isMultiAgentDoc ? `, multi-agent=${docAgentsPerGroup} agents/group` : ""),
    );
  }

  const limit = pLimit(docConcurrency);

  const results = await Promise.allSettled(
    groups.map((group, i) => {
      if (!isMultiAgentDoc) {
        // ── Single-agent path (existing behavior) ──────────────────
        return limit(async (): Promise<GenerationResult> => {
          // Wait for this group's exploration to finish (or resolve immediately)
          const groupFindings = await groupGatePromises.get(group.id);

          const session = sessions[i]!;

          session.status = "active";
          session.startedAt = Date.now();
          groupStatuses[i] = { ...groupStatuses[i]!, status: "generating" };

          onProgress({
            groupStatuses: [...groupStatuses],
          });

          // Build per-group context with accumulated findings at this point
          // Filter existing docs to the most relevant subset for this group
          const { relevantDocs, mentionedPaths } = filterRelevantDocs(
            existingDocs,
            group,
            groupFindings,
          );

          const groupContext: GenerationContext = {
            projectName,
            sourceRoot: resolve(options.source),
            destinationPath,
            allGroups: groups.map((g) => ({
              id: g.id,
              label: g.label,
              files: g.files.map((f) => f.path),
            })),
            explorationFindings: [...allFindings],
            existingDocs: relevantDocs,
            mentionedDocPaths: mentionedPaths,
            groupFindings,
          };

          try {
            const result = await runDocAgent(
              agent,
              group,
              groupContext,
              verbose,
            );

            session.status = "completed";
            session.completedAt = Date.now();
            completedSessions++;

            groupStatuses[i] = { ...groupStatuses[i]!, status: "completed" };

            onProgress({
              groupStatuses: [...groupStatuses],
              completedSessions,
              failedSessions,
            });

            return result;
          } catch (firstError: unknown) {
            if (firstError instanceof AuthExpiredError) {
              throw firstError;
            }

            // First attempt failed — retry once
            session.status = "retrying";
            session.retryCount = 1;
            if (verbose) {
              verbose(`[orchestrator] Retrying "${group.id}" (attempt 2)...`);
            }

            groupStatuses[i] = { ...groupStatuses[i]!, status: "generating" };
            onProgress({
              groupStatuses: [...groupStatuses],
            });

            try {
              const result = await runDocAgent(
                agent,
                group,
                groupContext,
                verbose,
              );

              session.status = "completed";
              session.completedAt = Date.now();
              completedSessions++;

              groupStatuses[i] = { ...groupStatuses[i]!, status: "completed" };

              onProgress({
                groupStatuses: [...groupStatuses],
                completedSessions,
                failedSessions,
              });

              return result;
            } catch (retryError: unknown) {
              const retryMessage =
                retryError instanceof Error
                  ? retryError.message
                  : String(retryError);

              session.status = "failed";
              session.completedAt = Date.now();
              session.error = retryMessage;
              failedSessions++;

              groupStatuses[i] = { ...groupStatuses[i]!, status: "failed" };

              onProgress({
                groupStatuses: [...groupStatuses],
                completedSessions,
                failedSessions,
              });

              return {
                groupId: group.id,
                status: "failed",
                error: retryMessage,
              };
            }
          }
        });
      }

      // ── Multi-agent path (totalFiles >= LARGE_PROJECT_THRESHOLD) ──
      const subGroups = partitionGroupFiles(group, docAgentsPerGroup);
      const subAgentCount = subGroups.length;

      // Update status with sub-agent count
      groupStatuses[i] = {
        ...groupStatuses[i]!,
        status: "generating",
        subAgentProgress: { completed: 0, total: subAgentCount },
      };

      if (verbose) {
        verbose(
          `[orchestrator] Doc group "${group.id}": ${group.files.length} files → ${subAgentCount} sub-agent(s)`,
        );
      }

      return (async (): Promise<GenerationResult> => {
        // Wait for this group's exploration to finish (or resolve immediately)
        const groupFindings = await groupGatePromises.get(group.id);

        const session = sessions[i]!;
        session.status = "active";
        session.startedAt = Date.now();

        onProgress({
          groupStatuses: [...groupStatuses],
        });

        // Build per-group context (shared across all sub-agents for this group)
        const { relevantDocs, mentionedPaths } = filterRelevantDocs(
          existingDocs,
          group,
          groupFindings,
        );

        const groupContext: GenerationContext = {
          projectName,
          sourceRoot: resolve(options.source),
          destinationPath,
          allGroups: groups.map((g) => ({
            id: g.id,
            label: g.label,
            files: g.files.map((f) => f.path),
          })),
          explorationFindings: [...allFindings],
          existingDocs: relevantDocs,
          mentionedDocPaths: mentionedPaths,
          groupFindings,
        };

        let subAgentsCompleted = 0;

        /**
         * Run a single doc sub-agent with retry logic.
         * Returns the result on success, or throws on double failure.
         */
        const runSubDocAgent = async (subGroup: FileGroup): Promise<GenerationResult> => {
          try {
            return await runDocAgent(agent, subGroup, groupContext, verbose);
          } catch (firstError: unknown) {
            if (firstError instanceof AuthExpiredError) throw firstError;

            if (verbose) {
              const msg = firstError instanceof Error ? firstError.message : String(firstError);
              verbose(`[orchestrator] Doc sub-agent failed for "${subGroup.id}": ${msg}`);
              verbose(`[orchestrator] Retrying doc sub-agent "${subGroup.id}" (attempt 2)...`);
            }

            try {
              return await runDocAgent(agent, subGroup, groupContext, verbose);
            } catch (retryError: unknown) {
              if (retryError instanceof AuthExpiredError) throw retryError;

              if (verbose) {
                const msg = retryError instanceof Error ? retryError.message : String(retryError);
                verbose(`[orchestrator] Doc sub-agent retry failed for "${subGroup.id}": ${msg}`);
              }
              throw retryError;
            }
          }
        };

        const subResults = await Promise.allSettled(
          subGroups.map((subGroup) =>
            limit(async () => {
              const result = await runSubDocAgent(subGroup);
              subAgentsCompleted++;
              groupStatuses[i] = {
                ...groupStatuses[i]!,
                subAgentProgress: { completed: subAgentsCompleted, total: subAgentCount },
              };
              onProgress({
                groupStatuses: [...groupStatuses],
              });
              return result;
            }),
          ),
        );

        // Check for AuthExpiredError in sub-results
        for (const sub of subResults) {
          if (sub.status === "rejected" && sub.reason instanceof AuthExpiredError) {
            throw sub.reason;
          }
        }

        // Collect successful sub-results
        const successfulResults: GenerationResult[] = [];
        const subWarnings: string[] = [];

        for (let j = 0; j < subResults.length; j++) {
          const sub = subResults[j]!;
          if (sub.status === "fulfilled") {
            successfulResults.push(sub.value);
          } else {
            const subGroupId = subGroups[j]!.id;
            const errorMsg =
              sub.reason instanceof Error ? sub.reason.message : String(sub.reason);
            subWarnings.push(`Doc sub-agent failed for "${subGroupId}": ${errorMsg}`);
          }
        }

        if (subWarnings.length > 0 && verbose) {
          for (const w of subWarnings) {
            verbose(`[orchestrator] WARNING: ${w}`);
          }
        }

        // If ALL sub-agents failed, mark the group as failed
        if (successfulResults.length === 0) {
          session.status = "failed";
          session.completedAt = Date.now();
          session.error = `All ${subAgentCount} doc sub-agents failed`;
          failedSessions++;

          groupStatuses[i] = {
            ...groupStatuses[i]!,
            status: "failed",
            error: `All ${subAgentCount} doc sub-agents failed`,
          };
          onProgress({
            groupStatuses: [...groupStatuses],
            completedSessions,
            failedSessions,
          });

          return {
            groupId: group.id,
            status: "failed",
            error: `All ${subAgentCount} doc sub-agents failed`,
          };
        }

        // At least one sub-agent succeeded — mark the group as completed
        session.status = "completed";
        session.completedAt = Date.now();
        completedSessions++;

        groupStatuses[i] = {
          ...groupStatuses[i]!,
          status: "completed",
          subAgentProgress: { completed: subAgentsCompleted, total: subAgentCount },
        };
        onProgress({
          groupStatuses: [...groupStatuses],
          completedSessions,
          failedSessions,
        });

        if (verbose) {
          verbose(
            `[orchestrator] Doc group "${group.id}": ${successfulResults.length}/${subAgentCount} sub-agents completed`,
          );
        }

        return {
          groupId: group.id,
          status: "generated",
          error: undefined,
        };
      })();
    }),
  );

  // ── Wait for exploration to fully settle ────────────────────────
  // (it may still be running for groups that didn't gate a doc agent,
  //  e.g. groups whose exploration failed)
  if (explorationPromise) {
    try {
      await explorationPromise;
    } catch (err: unknown) {
      if (err instanceof AuthExpiredError) {
        throw err;
      }
      // Non-auth exploration errors were already handled inside runExploration
    }

    if (verbose) {
      verbose(
        `[orchestrator] Exploration complete: ${allFindings.length}/${groups.length} groups explored`,
      );
    }
  }

  // Resolve any remaining gates for groups whose exploration failed
  // (they never got an onGroupComplete callback)
  for (const gate of groupGates.values()) {
    gate.resolve(undefined);
  }

  // Check for AuthExpiredError in settled results
  for (const result of results) {
    if (
      result.status === "rejected" &&
      result.reason instanceof AuthExpiredError
    ) {
      throw result.reason;
    }
  }

  // Collect results from settled promises
  const generationResults: GenerationResult[] = results.map((result) => {
    if (result.status === "fulfilled") {
      return result.value;
    }
    const error =
      result.reason instanceof Error
        ? result.reason.message
        : String(result.reason);
    return {
      groupId: "unknown",
      status: "failed" as const,
      error,
    };
  });

  // Emit warnings for failed groups
  const failedWarnings = generationResults
    .filter((r) => r.status === "failed")
    .map(
      (r) =>
        `Failed to generate: ${r.groupId}${r.error ? ` (${r.error})` : ""}`,
    );

  if (failedWarnings.length > 0) {
    onProgress({
      warnings: failedWarnings,
    });
  }

  return { results: generationResults, explorationFindings: allFindings, existingDocs };
}

// ── Exit Code ──────────────────────────────────────────────────────────

/**
 * Determine the exit code from documentation generation results.
 *
 * @param results - Generation results for all groups.
 * @returns 0 if all succeeded, 1 if some failed, 2 if all failed or empty.
 */
export function getExitCode(results: GenerationResult[]): number {
  if (results.length === 0) return 2;
  const failed = results.filter((r) => r.status === "failed").length;
  if (failed === 0) return 0;
  if (failed === results.length) return 2;
  return 1;
}
