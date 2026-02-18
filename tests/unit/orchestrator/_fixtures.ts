import { vi } from "vitest";
import type {
  FileGroup,
  FileInfo,
  CLIOptions,
  ProgressState,
  ExplorationFindings,
  GenerationContext,
  AgentManifest,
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
    concurrency: 5,
    model: undefined,
    apiKey: undefined,
    verbose: false,
    command: "generate",
    authAction: undefined,
    authTarget: undefined,
    ...overrides,
  };
}

/**
 * Create a mock AgentManifest for a successful doc agent run on a group.
 * Uses the group id as both the subdirectory and filename (agent-chosen structure).
 */
export function makeSuccessfulManifest(group: FileGroup): AgentManifest {
  return {
    filesWritten: [`${group.id}/${group.id}.md`],
  };
}

/**
 * Create a mock DocumentationAgent whose `run` method returns a predefined
 * manifest for each group. Optionally makes specific group IDs fail.
 */
export function makeMockAgent(options?: {
  failGroupIds?: string[];
}) {
  const runFn = vi.fn(
    async (
      group: FileGroup,
      _context: GenerationContext,
    ): Promise<AgentManifest> => {
      if (options?.failGroupIds?.includes(group.id)) {
        throw new Error(`Session failed for "${group.id}"`);
      }
      return makeSuccessfulManifest(group);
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
