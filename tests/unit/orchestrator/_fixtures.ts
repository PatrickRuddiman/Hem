import { vi } from "vitest";
import type {
  FileGroup,
  FileInfo,
  CLIOptions,
  ProgressState,
  ExplorationFindings,
  GenerationContext,
} from "../../../src/types.js";
import type { DocumentationAgent } from "../../../src/agents/documentation-agent.js";
import type { ExplorationAgent } from "../../../src/agents/exploration-agent.js";

// ── Helpers for generateDocumentation tests ──────────────────────────────

export function makeFile(path: string): FileInfo {
  return {
    path,
    absolutePath: `/project/src/${path}`,
    extension: path.includes(".") ? "." + path.split(".").pop()! : "",
    size: 100,
    isBinary: false,
  };
}

export function makeGroup(
  id: string,
  label: string,
  type: "vertical" | "horizontal",
  filePaths: string[],
): FileGroup {
  return {
    id,
    label,
    type,
    files: filePaths.map(makeFile),
    directory: filePaths.length > 0 ? filePaths[0]!.split("/")[0] ?? "." : ".",
  };
}

export function makeCLIOptions(overrides?: Partial<CLIOptions>): CLIOptions {
  return {
    source: "/project/src",
    destination: "/project/docs",
    files: "**/*",
    concurrency: 4,
    model: undefined,
    apiKey: undefined,
    name: undefined,
    verbose: false,
    full: false,
    command: "generate",
    authAction: undefined,
    authTarget: undefined,
    ...overrides,
  };
}

/**
 * Create a mock DocumentationAgent whose `run` method returns void.
 * Optionally makes specific group IDs fail.
 */
export function makeMockAgent(options?: {
  failGroupIds?: string[];
}) {
  const runFn = vi.fn(
    async (
      group: FileGroup,
      _context: GenerationContext,
    ): Promise<void> => {
      if (options?.failGroupIds?.includes(group.id)) {
        throw new Error(`Session failed for "${group.id}"`);
      }
    },
  );
  return { run: runFn } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };
}

export type { ProgressState };

// ── Exploration agent fixtures ───────────────────────────────────────────

/**
 * Create mock `ExplorationFindings` for a given group ID.
 */
export function makeExplorationFindings(
  groupId: string,
  overrides?: Partial<ExplorationFindings>,
): ExplorationFindings {
  return {
    groupId,
    questions: [
      {
        question: `How does ${groupId} handle errors?`,
        context: `Error handling pattern in ${groupId}`,
        category: "operational",
        suggestedSource: `${groupId}/error-handler.ts`,
      },
      {
        question: `What is the data flow in ${groupId}?`,
        context: `Data flow patterns in ${groupId}`,
        category: "architectural",
      },
    ],
    integrations: [
      {
        name: "Test Database",
        type: "database",
        sourceLocations: [`${groupId}/db.ts`],
        operationalQuestions: [
          "How do I connect?",
          "How do I troubleshoot connection issues?",
        ],
      },
    ],
    complexitySignals: [],
    crossGroupDependencies: [],
    styleGuides: [],
    summary: `The ${groupId} group handles core business logic.`,
    ...overrides,
  };
}

/**
 * Create a mock ExplorationAgent whose `run` method returns predefined
 * findings for each group. Optionally makes specific group IDs fail.
 */
export function makeMockExplorationAgent(options?: {
  failGroupIds?: string[];
  findings?: ExplorationFindings[];
}) {
  const runFn = vi.fn(
    async (
      group: FileGroup,
      _sourceRoot: string,
      _allGroups: Array<{ id: string; label: string; files: string[] }>,
    ): Promise<ExplorationFindings> => {
      if (options?.failGroupIds?.includes(group.id)) {
        throw new Error(`Exploration failed for "${group.id}"`);
      }
      // If specific findings were provided, find matching one
      const specific = options?.findings?.find((f) => f.groupId === group.id);
      if (specific) return specific;
      return makeExplorationFindings(group.id);
    },
  );
  return { run: runFn } as unknown as ExplorationAgent & {
    run: ReturnType<typeof vi.fn>;
  };
}

/**
 * Create a mock ExplorationAgent that fails a specified number of times
 * per group before succeeding. Useful for testing retry logic.
 */
export function makeMockExplorationAgentWithRetry(options: {
  /** Map of groupId to number of times it should fail before succeeding. */
  failCountByGroup: Record<string, number>;
  /** Optional error factory — defaults to a generic Error. */
  errorFactory?: (groupId: string, attempt: number) => Error;
}) {
  const attemptCounts = new Map<string, number>();

  const runFn = vi.fn(
    async (
      group: FileGroup,
      _sourceRoot: string,
      _allGroups: Array<{ id: string; label: string; files: string[] }>,
    ): Promise<ExplorationFindings> => {
      const current = (attemptCounts.get(group.id) ?? 0) + 1;
      attemptCounts.set(group.id, current);

      const failCount = options.failCountByGroup[group.id] ?? 0;
      if (current <= failCount) {
        const err =
          options.errorFactory?.(group.id, current) ??
          new Error(`Exploration failed for "${group.id}" (attempt ${current})`);
        throw err;
      }
      return makeExplorationFindings(group.id);
    },
  );

  return { run: runFn } as unknown as ExplorationAgent & {
    run: ReturnType<typeof vi.fn>;
  };
}

/**
 * Create a group with many files (for testing multi-agent exploration paths).
 */
export function makeLargeGroup(
  id: string,
  label: string,
  fileCount: number,
  type: "vertical" | "horizontal" = "vertical",
): FileGroup {
  const filePaths = Array.from(
    { length: fileCount },
    (_, i) => `${id}/file-${String(i + 1).padStart(3, "0")}.ts`,
  );
  return makeGroup(id, label, type, filePaths);
}
