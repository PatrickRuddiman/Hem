import { describe, it, expect } from "vitest";
import type {
  AgentPermissionConfig,
  AuthState,
  CLIOptions,
  CodeQuestion,
  ComplexitySignal,
  ConnectedProvider,
  ExplorationFindings,
  FileGroup,
  FileInfo,
  FreeModelInfo,
  GenerationContext,
  GenerationResult,
  GenerationSession,
  GroupStatus,
  IntegrationDiscovery,
  ModelSelection,
  ProgressState,
  StyleGuideReference,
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

  // ── GenerationResult ─────────────────────────────────────────────

  it("should accept a valid GenerationResult", () => {
    const result: GenerationResult = {
      groupId: "user-feature",
      status: "generated",
      error: undefined,
    };
    expect(result.status).toBe("generated");
  });

  it("should accept a failed GenerationResult", () => {
    const result: GenerationResult = {
      groupId: "user-feature",
      status: "failed",
      error: "Prompt timeout",
    };
    expect(result.status).toBe("failed");
    expect(result.error).toBe("Prompt timeout");
  });

  // ── GenerationSession ─────────────────────────────────────────────

  it("should accept a valid GenerationSession", () => {
    const session: GenerationSession = {
      sessionId: "sess-001",
      groupId: "user-feature",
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
      sourceRoot: "/project",
      destinationPath: "/project/docs",
      allGroups: [{ id: "user", label: "User", files: ["user.ts"] }],
      explorationFindings: [],
      existingDocs: [],
    };
    expect(ctx.allGroups).toHaveLength(1);
  });

  // ── ProgressState ─────────────────────────────────────────────────

  it("should accept a valid ProgressState", () => {
    const state: ProgressState = {
      phase: "generation",
      modelLabel: "anthropic/claude-sonnet-4",
      providerLabel: "Anthropic",
      totalFiles: 47,
      binaryFilesSkipped: 3,
      totalGroups: 12,
      featureGroups: 8,
      layerGroups: 4,
      totalPages: 14,
      groupStatuses: [],
      indexFiles: [],
      completedSessions: 7,
      failedSessions: 0,
      startedAt: Date.now(),
      completedAt: undefined,
      warnings: [],
      explorationStatuses: [],
      explorationComplete: false,
    };
    expect(state.phase).toBe("generation");
  });

  it("should accept all ProgressState phase values", () => {
    const phases: ProgressState["phase"][] = [
      "discovery",
      "grouping",
      "exploration",
      "generation",
      "organization",
      "crossref",
      "architecture",
      "indexing",
      "complete",
      "error",
    ];
    expect(phases).toHaveLength(10);
  });

  // ── GroupStatus ───────────────────────────────────────────────────

  it("should accept a valid GroupStatus", () => {
    const gs: GroupStatus = {
      groupId: "user-feature",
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

  it("should accept an optional error field on GroupStatus", () => {
    const failed: GroupStatus = {
      groupId: "auth-module",
      label: "AuthController, AuthService",
      status: "failed",
      error: "LLM request timed out",
    };
    expect(failed.error).toBe("LLM request timed out");

    const ok: GroupStatus = {
      groupId: "user-feature",
      label: "UserController",
      status: "completed",
    };
    expect(ok.error).toBeUndefined();
  });

  it("should accept subAgentProgress on GroupStatus", () => {
    const gs: GroupStatus = {
      groupId: "large-group",
      label: "LargeService",
      status: "generating",
      subAgentProgress: { completed: 3, total: 7 },
    };
    expect(gs.subAgentProgress).toEqual({ completed: 3, total: 7 });
  });

  it("should accept undefined subAgentProgress on GroupStatus", () => {
    const gs: GroupStatus = {
      groupId: "small-group",
      label: "SmallService",
      status: "completed",
    };
    expect(gs.subAgentProgress).toBeUndefined();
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
      name: undefined,
      verbose: false,
      full: false,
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
      name: undefined,
      verbose: false,
      full: false,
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
      name: undefined,
      verbose: false,
      full: false,
      command: "generate",
      authAction: undefined,
      authTarget: undefined,
    };
    expect(opts.model).toBe("anthropic/claude-sonnet-4");
    expect(opts.apiKey).toBe("sk-ant-xxx");
  });

  // ── CodeQuestion ─────────────────────────────────────────────────

  it("should accept a valid CodeQuestion", () => {
    const q: CodeQuestion = {
      question: "Where is the telemetry data stored?",
      context: "Call to `AddApplicationInsights()` in `startup.ts:42`",
      category: "operational",
      suggestedSource: "Azure Application Insights docs",
    };
    expect(q.category).toBe("operational");
  });

  it("should accept CodeQuestion without suggestedSource", () => {
    const q: CodeQuestion = {
      question: "Why is retry logic custom?",
      context: "Retry loop in orchestrator.ts:120",
      category: "architectural",
    };
    expect(q.suggestedSource).toBeUndefined();
  });

  it("should accept all CodeQuestion category values", () => {
    const categories: CodeQuestion["category"][] = [
      "operational",
      "conceptual",
      "architectural",
    ];
    expect(categories).toHaveLength(3);
  });

  // ── IntegrationDiscovery ─────────────────────────────────────────

  it("should accept a valid IntegrationDiscovery", () => {
    const discovery: IntegrationDiscovery = {
      name: "PostgreSQL",
      type: "database",
      sourceLocations: ["src/db/connection.ts", "src/db/migrations.ts"],
      officialDocsUrl: "https://www.postgresql.org/docs/",
      operationalQuestions: ["How to access the dashboard?"],
    };
    expect(discovery.type).toBe("database");
    expect(discovery.sourceLocations).toHaveLength(2);
  });

  it("should accept IntegrationDiscovery without officialDocsUrl", () => {
    const discovery: IntegrationDiscovery = {
      name: "Custom Queue",
      type: "messaging",
      sourceLocations: ["src/queue/index.ts"],
      operationalQuestions: [],
    };
    expect(discovery.officialDocsUrl).toBeUndefined();
  });

  it("should accept all IntegrationDiscovery type values", () => {
    const types: IntegrationDiscovery["type"][] = [
      "cloud-service",
      "database",
      "messaging",
      "auth",
      "monitoring",
      "storage",
      "other",
    ];
    expect(types).toHaveLength(7);
  });

  // ── ComplexitySignal ─────────────────────────────────────────────

  it("should accept a valid ComplexitySignal", () => {
    const signal: ComplexitySignal = {
      type: "database-schema",
      description: "5 database tables with foreign key relationships",
      involvedFiles: ["src/models/user.ts", "src/models/order.ts"],
      diagramType: "er",
    };
    expect(signal.type).toBe("database-schema");
    expect(signal.diagramType).toBe("er");
  });

  it("should accept all ComplexitySignal type values", () => {
    const types: ComplexitySignal["type"][] = [
      "multi-service",
      "database-schema",
      "data-flow",
      "infrastructure",
      "state-machine",
    ];
    expect(types).toHaveLength(5);
  });

  it("should accept all ComplexitySignal diagramType values", () => {
    const diagrams: ComplexitySignal["diagramType"][] = [
      "flowchart",
      "sequence",
      "er",
      "c4",
      "state",
    ];
    expect(diagrams).toHaveLength(5);
  });

  // ── StyleGuideReference ──────────────────────────────────────────

  it("should accept a valid StyleGuideReference", () => {
    const ref: StyleGuideReference = {
      name: "ESLint config",
      filePath: ".eslintrc.json",
      type: "linter",
      description: "Enforces coding style and catches common errors",
    };
    expect(ref.type).toBe("linter");
  });

  it("should accept all StyleGuideReference type values", () => {
    const types: StyleGuideReference["type"][] = [
      "coding-style",
      "brand",
      "design-system",
      "linter",
      "formatter",
      "other",
    ];
    expect(types).toHaveLength(6);
  });

  // ── ExplorationFindings ──────────────────────────────────────────

  it("should accept a valid ExplorationFindings", () => {
    const findings: ExplorationFindings = {
      groupId: "user-feature",
      questions: [
        {
          question: "How are users authenticated?",
          context: "jwt.verify call in auth.ts:15",
          category: "conceptual",
        },
      ],
      integrations: [
        {
          name: "Redis",
          type: "storage",
          sourceLocations: ["src/cache.ts"],
          operationalQuestions: ["How to flush the cache?"],
        },
      ],
      complexitySignals: [
        {
          type: "data-flow",
          description: "Request pipeline with 4 middleware stages",
          involvedFiles: ["src/middleware/index.ts"],
          diagramType: "flowchart",
        },
      ],
      crossGroupDependencies: ["auth-feature", "db-layer"],
      styleGuides: [
        {
          name: "Prettier config",
          filePath: ".prettierrc",
          type: "formatter",
          description: "Code formatting rules",
        },
      ],
      summary:
        "The user feature handles registration, login, and profile management.",
    };
    expect(findings.groupId).toBe("user-feature");
    expect(findings.questions).toHaveLength(1);
    expect(findings.integrations).toHaveLength(1);
    expect(findings.complexitySignals).toHaveLength(1);
    expect(findings.crossGroupDependencies).toHaveLength(2);
    expect(findings.styleGuides).toHaveLength(1);
  });

  it("should accept ExplorationFindings with empty arrays", () => {
    const findings: ExplorationFindings = {
      groupId: "simple-util",
      questions: [],
      integrations: [],
      complexitySignals: [],
      crossGroupDependencies: [],
      styleGuides: [],
      summary: "Simple utility functions.",
    };
    expect(findings.questions).toHaveLength(0);
    expect(findings.integrations).toHaveLength(0);
  });



  // ── AgentPermissionConfig ────────────────────────────────────────

  it("should accept AgentPermissionConfig with simple permissions", () => {
    const config: AgentPermissionConfig = {
      agentName: "hem-explore",
      edit: "deny",
      bash: "deny",
      webfetch: "allow",
    };
    expect(config.agentName).toBe("hem-explore");
    expect(config.edit).toBe("deny");
  });

  it("should accept AgentPermissionConfig with glob-pattern bash permissions", () => {
    const config: AgentPermissionConfig = {
      agentName: "hem-generate",
      edit: "deny",
      bash: {
        "cat *": "allow",
        "ls *": "allow",
        "rm *": "deny",
      },
      webfetch: "deny",
    };
    expect(config.bash).toEqual({
      "cat *": "allow",
      "ls *": "allow",
      "rm *": "deny",
    });
  });

  it("should accept all AgentPermissionConfig edit values", () => {
    const edits: AgentPermissionConfig["edit"][] = ["allow", "deny"];
    expect(edits).toHaveLength(2);
  });

  it("should accept all AgentPermissionConfig webfetch values", () => {
    const vals: AgentPermissionConfig["webfetch"][] = ["allow", "deny"];
    expect(vals).toHaveLength(2);
  });

});
