import { describe, it, expect } from "vitest";
import type {
  AuthState,
  CLIOptions,
  ConnectedProvider,
  CrossReference,
  DocumentationPage,
  DocumentationPlan,
  FileGroup,
  FileInfo,
  FreeModelInfo,
  GenerationContext,
  GenerationSession,
  GroupStatus,
  HierarchyNode,
  ModelSelection,
  PageSection,
  PlannedTopic,
  ProgressState,
  UserPreferences,
} from "../../src/types.js";

/*
 * These tests verify that every interface exported from src/types.ts
 * is structurally correct by constructing valid values and asserting
 * that TypeScript (at compile time) and Vitest (at runtime) accept them.
 */

describe("types", () => {
  // ── Helpers ─────────────────────────────────────────────────────────

  const sampleFileInfo: FileInfo = {
    path: "user/controller.ts",
    absolutePath: "/repo/src/user/controller.ts",
    extension: ".ts",
    size: 1024,
    isBinary: false,
  };

  const sampleFileGroup: FileGroup = {
    id: "user-feature",
    label: "User Feature",
    type: "vertical",
    files: [sampleFileInfo],
    directory: "user",
  };

  const sampleHierarchy: HierarchyNode = {
    id: "root",
    label: "Root",
    children: [],
    outputPath: null,
  };

  // ── AuthState ─────────────────────────────────────────────────────

  it("should accept a valid AuthState", () => {
    const state: AuthState = {
      hasCredentials: true,
      connectedProviders: [],
      activeModel: undefined,
      isFirstRun: false,
    };
    expect(state.hasCredentials).toBe(true);
  });

  // ── ConnectedProvider ─────────────────────────────────────────────

  it("should accept a valid ConnectedProvider", () => {
    const provider: ConnectedProvider = {
      id: "anthropic",
      name: "Anthropic",
      authMethod: "oauth",
    };
    expect(provider.authMethod).toBe("oauth");
  });

  it("should accept all ConnectedProvider authMethod values", () => {
    const methods: ConnectedProvider["authMethod"][] = [
      "oauth",
      "api-key",
      "env-var",
    ];
    expect(methods).toHaveLength(3);
  });

  // ── ModelSelection ────────────────────────────────────────────────

  it("should accept a valid ModelSelection", () => {
    const model: ModelSelection = {
      providerID: "opencode",
      modelID: "gpt-5-nano",
    };
    expect(model.providerID).toBe("opencode");
  });

  // ── UserPreferences ───────────────────────────────────────────────

  it("should accept a valid UserPreferences", () => {
    const prefs: UserPreferences = {
      model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
      agreedToFreeModelTerms: true,
      lastUsedAt: "2026-02-16T00:00:00Z",
    };
    expect(prefs.agreedToFreeModelTerms).toBe(true);
  });

  it("should accept UserPreferences with undefined optionals", () => {
    const prefs: UserPreferences = {
      model: undefined,
      agreedToFreeModelTerms: false,
      lastUsedAt: undefined,
    };
    expect(prefs.model).toBeUndefined();
  });

  // ── FreeModelInfo ─────────────────────────────────────────────────

  it("should accept a valid FreeModelInfo", () => {
    const info: FreeModelInfo = {
      id: "gpt-5-nano",
      name: "GPT-5 Nano",
      providerID: "opencode",
      dataRetention: "zero-retention",
      retentionNote: "Zero data retention policy",
    };
    expect(info.dataRetention).toBe("zero-retention");
  });

  it("should accept all FreeModelInfo dataRetention values", () => {
    const vals: FreeModelInfo["dataRetention"][] = [
      "zero-retention",
      "may-train",
      "unknown",
    ];
    expect(vals).toHaveLength(3);
  });

  // ── FileInfo ──────────────────────────────────────────────────────

  it("should accept a valid FileInfo", () => {
    expect(sampleFileInfo.path).toBe("user/controller.ts");
    expect(sampleFileInfo.isBinary).toBe(false);
  });

  // ── FileGroup ─────────────────────────────────────────────────────

  it("should accept a valid FileGroup", () => {
    expect(sampleFileGroup.type).toBe("vertical");
    expect(sampleFileGroup.files).toHaveLength(1);
  });

  it("should accept FileGroup with horizontal type", () => {
    const group: FileGroup = { ...sampleFileGroup, type: "horizontal" };
    expect(group.type).toBe("horizontal");
  });

  // ── DocumentationPlan ─────────────────────────────────────────────

  it("should accept a valid DocumentationPlan", () => {
    const plan: DocumentationPlan = {
      title: "My Project Docs",
      groups: [],
      hierarchy: sampleHierarchy,
      totalFiles: 10,
    };
    expect(plan.totalFiles).toBe(10);
  });

  // ── PlannedTopic ──────────────────────────────────────────────────

  it("should accept a valid PlannedTopic", () => {
    const topic: PlannedTopic = {
      id: "user-feature",
      title: "User Feature",
      group: sampleFileGroup,
      outputPath: "features/user.md",
      level: "module",
      dependsOn: ["auth-feature"],
    };
    expect(topic.level).toBe("module");
  });

  it("should accept all PlannedTopic level values", () => {
    const levels: PlannedTopic["level"][] = [
      "overview",
      "module",
      "component",
    ];
    expect(levels).toHaveLength(3);
  });

  // ── HierarchyNode ────────────────────────────────────────────────

  it("should accept a HierarchyNode with children", () => {
    const node: HierarchyNode = {
      id: "root",
      label: "Root",
      children: [
        {
          id: "child",
          label: "Child",
          children: [],
          outputPath: "features/child.md",
        },
      ],
      outputPath: null,
    };
    expect(node.children).toHaveLength(1);
    expect(node.outputPath).toBeNull();
  });

  // ── DocumentationPage ─────────────────────────────────────────────

  it("should accept a valid DocumentationPage", () => {
    const page: DocumentationPage = {
      topicId: "user-feature",
      title: "User Feature",
      content: "# User Feature\n\nOverview...",
      outputPath: "features/user.md",
      sections: [],
      relatedFiles: ["user/controller.ts"],
      crossReferences: [],
      status: "generated",
      error: undefined,
    };
    expect(page.status).toBe("generated");
  });

  it("should accept all DocumentationPage status values", () => {
    const statuses: DocumentationPage["status"][] = [
      "pending",
      "generated",
      "deduped",
      "failed",
    ];
    expect(statuses).toHaveLength(4);
  });

  // ── PageSection ───────────────────────────────────────────────────

  it("should accept a valid PageSection", () => {
    const section: PageSection = {
      id: "overview",
      heading: "Overview",
      content: "This module handles user management.",
      concepts: ["user", "authentication"],
      vectorId: undefined,
    };
    expect(section.concepts).toHaveLength(2);
  });

  // ── CrossReference ────────────────────────────────────────────────

  it("should accept a valid CrossReference", () => {
    const ref: CrossReference = {
      fromPageId: "user-feature",
      toPageId: "auth-feature",
      concept: "authentication",
      anchor: "#auth-flow",
    };
    expect(ref.concept).toBe("authentication");
  });

  // ── GenerationSession ─────────────────────────────────────────────

  it("should accept a valid GenerationSession", () => {
    const session: GenerationSession = {
      sessionId: "sess-001",
      topicId: "user-feature",
      status: "active",
      startedAt: Date.now(),
      completedAt: undefined,
      retryCount: 0,
      error: undefined,
    };
    expect(session.status).toBe("active");
  });

  it("should accept all GenerationSession status values", () => {
    const statuses: GenerationSession["status"][] = [
      "pending",
      "active",
      "completed",
      "failed",
      "retrying",
    ];
    expect(statuses).toHaveLength(5);
  });

  // ── GenerationContext ─────────────────────────────────────────────

  it("should accept a valid GenerationContext", () => {
    const ctx: GenerationContext = {
      projectName: "my-project",
      allGroups: [{ id: "user", label: "User", files: ["user.ts"] }],
      completedPages: [
        { id: "auth", title: "Auth", path: "features/auth.md" },
      ],
      template: "# {title}\n\n## Overview",
    };
    expect(ctx.allGroups).toHaveLength(1);
  });

  // ── ProgressState ─────────────────────────────────────────────────

  it("should accept a valid ProgressState", () => {
    const state: ProgressState = {
      phase: "generation",
      modelLabel: "anthropic/claude-sonnet-4",
      totalFiles: 47,
      binaryFilesSkipped: 3,
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
      totalPages: 14,
      groupStatuses: [],
      dedupResult: undefined,
      indexFiles: [],
      completedSessions: 7,
      failedSessions: 0,
      startedAt: Date.now(),
      completedAt: undefined,
      warnings: [],
    };
    expect(state.phase).toBe("generation");
  });

  it("should accept all ProgressState phase values", () => {
    const phases: ProgressState["phase"][] = [
      "discovery",
      "grouping",
      "planning",
      "generation",
      "dedup",
      "indexing",
      "complete",
      "error",
    ];
    expect(phases).toHaveLength(8);
  });

  // ── GroupStatus ───────────────────────────────────────────────────

  it("should accept a valid GroupStatus", () => {
    const gs: GroupStatus = {
      topicId: "user-feature",
      outputPath: "features/user.md",
      label: "UserController, UserService",
      status: "generating",
    };
    expect(gs.status).toBe("generating");
  });

  it("should accept all GroupStatus status values", () => {
    const statuses: GroupStatus["status"][] = [
      "queued",
      "generating",
      "completed",
      "failed",
    ];
    expect(statuses).toHaveLength(4);
  });

  // ── CLIOptions ────────────────────────────────────────────────────

  it("should accept a valid CLIOptions for generate command", () => {
    const opts: CLIOptions = {
      source: "./src",
      destination: "./docs",
      files: "**/*",
      concurrency: 5,
      model: undefined,
      apiKey: undefined,
      verbose: false,
      command: "generate",
      authAction: undefined,
      authTarget: undefined,
    };
    expect(opts.command).toBe("generate");
  });

  it("should accept CLIOptions for auth command", () => {
    const opts: CLIOptions = {
      source: "./src",
      destination: "./docs",
      files: "**/*",
      concurrency: 5,
      model: undefined,
      apiKey: undefined,
      verbose: false,
      command: "auth",
      authAction: "login",
      authTarget: undefined,
    };
    expect(opts.authAction).toBe("login");
  });

  it("should accept CLIOptions with model and apiKey", () => {
    const opts: CLIOptions = {
      source: "./src",
      destination: "./docs",
      files: "**/*",
      concurrency: 5,
      model: "anthropic/claude-sonnet-4",
      apiKey: "sk-ant-xxx",
      verbose: false,
      command: "generate",
      authAction: undefined,
      authTarget: undefined,
    };
    expect(opts.model).toBe("anthropic/claude-sonnet-4");
    expect(opts.apiKey).toBe("sk-ant-xxx");
  });
});
