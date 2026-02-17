import { vi } from "vitest";
import type {
  DocumentationPage,
  PlannedTopic,
  FileGroup,
  FileInfo,
  CLIOptions,
  ProgressState,
  DocumentationPlan,
} from "../../../src/types.js";
import type { DocumentationAgent } from "../../../src/agents/documentation-agent.js";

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

export function makeTopic(
  id: string,
  title: string,
  group: FileGroup,
): PlannedTopic {
  return {
    id,
    title,
    group,
    outputPath:
      group.type === "vertical"
        ? `features/${id}.md`
        : `layers/${id}.md`,
    level: "module",
    dependsOn: [],
  };
}

export function makePlan(topics: PlannedTopic[]): DocumentationPlan {
  return {
    title: "Test Project Documentation",
    groups: topics,
    hierarchy: {
      id: "root",
      label: "Root",
      children: [],
      outputPath: null,
    },
    totalFiles: topics.reduce((sum, t) => sum + t.group.files.length, 0),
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

export function makeSuccessfulPage(topic: PlannedTopic): DocumentationPage {
  return {
    topicId: topic.id,
    title: topic.title,
    content: `# ${topic.title}\n\n## Overview\nGenerated docs.`,
    outputPath: topic.outputPath,
    sections: [
      {
        id: "overview",
        heading: "Overview",
        content: "Generated docs.",
        concepts: [],
        vectorId: undefined,
      },
    ],
    relatedFiles: topic.group.files.map((f) => f.path),
    crossReferences: [],
    status: "generated",
    error: undefined,
  };
}

/**
 * Create a mock DocumentationAgent whose `run` method returns a predefined
 * page for each topic. Optionally makes specific topic IDs fail.
 */
export function makeMockAgent(options?: {
  failTopicIds?: string[];
}) {
  const runFn = vi.fn(
    async (
      topic: PlannedTopic,
      _context: any,
    ): Promise<DocumentationPage> => {
      if (options?.failTopicIds?.includes(topic.id)) {
        throw new Error(`Session failed for "${topic.id}"`);
      }
      return makeSuccessfulPage(topic);
    },
  );
  return { run: runFn } as unknown as DocumentationAgent & { run: ReturnType<typeof vi.fn> };
}

export type { ProgressState };
