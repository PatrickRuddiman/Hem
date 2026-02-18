/**
 * Shared fixtures and test data for progress component tests.
 *
 * This file is prefixed with _ so Vitest won't pick it up as a test file.
 */
import type { FreeModelInfo, ProgressState, GroupStatus } from "../../../src/types.js";
import type { OAuthProviderOption } from "../../../src/progress.js";

// ── Key constants ─────────────────────────────────────────────────────

export const ARROW_UP = "\u001B[A";
export const ARROW_DOWN = "\u001B[B";
export const ENTER = "\r";
export const BACKSPACE = "\u007F";

// ── Sample data ───────────────────────────────────────────────────────

export const sampleModels: FreeModelInfo[] = [
  {
    id: "gpt-5-nano",
    name: "GPT-5 Nano",
    providerID: "opencode",
    dataRetention: "zero-retention",
    retentionNote: "Zero data retention policy.",
  },
  {
    id: "kimi-k2.5-free",
    name: "Kimi K2.5 Free",
    providerID: "opencode",
    dataRetention: "may-train",
    retentionNote: "Data may be used for training during free period.",
  },
  {
    id: "minimax-m2.5-free",
    name: "MiniMax M2.5 Free",
    providerID: "opencode",
    dataRetention: "may-train",
    retentionNote: "Data may be used for training.",
  },
  {
    id: "big-pickle",
    name: "Big Pickle",
    providerID: "opencode",
    dataRetention: "unknown",
    retentionNote: "Data retention policy unknown.",
  },
];

export const sampleProviders = ["anthropic", "openai", "google"];

export const sampleOAuthProviders: OAuthProviderOption[] = [
  { id: "anthropic", name: "Anthropic" },
  { id: "openai", name: "OpenAI" },
  { id: "google", name: "Google AI" },
];

// ── Helpers ───────────────────────────────────────────────────────────

export function createProgressState(
  overrides?: Partial<ProgressState>,
): ProgressState {
  return {
    phase: "discovery",
    modelLabel: "anthropic/claude-sonnet-4",
    totalFiles: 0,
    binaryFilesSkipped: 0,
    totalGroups: 0,
    featureGroups: 0,
    layerGroups: 0,
    totalPages: 0,
    groupStatuses: [],
    explorationStatuses: [],
    dedupResult: undefined,
    indexFiles: [],
    completedSessions: 0,
    failedSessions: 0,
    startedAt: 1000000,
    completedAt: undefined,
    warnings: [],
    ...overrides,
  };
}

export const sampleGroupStatuses: GroupStatus[] = [
  {
    topicId: "user-feature",
    outputPath: "features/user.md",
    label: "UserController, UserService, UserModel",
    status: "completed",
  },
  {
    topicId: "order-feature",
    outputPath: "features/order.md",
    label: "OrderController, OrderService",
    status: "completed",
  },
  {
    topicId: "services-layer",
    outputPath: "layers/services.md",
    label: "Generating...",
    status: "generating",
  },
  {
    topicId: "notification-feature",
    outputPath: "features/notification.md",
    label: "NotificationService",
    status: "queued",
  },
  {
    topicId: "payment-feature",
    outputPath: "features/payment.md",
    label: "PaymentController",
    status: "failed",
  },
];

export const sampleExplorationStatuses: GroupStatus[] = [
  {
    topicId: "user-feature",
    outputPath: "features/user.md",
    label: "User Feature",
    status: "completed",
  },
  {
    topicId: "order-feature",
    outputPath: "features/order.md",
    label: "Order Feature",
    status: "completed",
  },
  {
    topicId: "services-layer",
    outputPath: "layers/services.md",
    label: "Services Layer",
    status: "generating",
  },
  {
    topicId: "notification-feature",
    outputPath: "features/notification.md",
    label: "Notification Feature",
    status: "queued",
  },
  {
    topicId: "payment-feature",
    outputPath: "features/payment.md",
    label: "Payment Feature",
    status: "failed",
  },
];
