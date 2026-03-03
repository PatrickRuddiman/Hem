/**
 * Shared fixtures and test data for progress component tests.
 *
 * This file is prefixed with _ so Vitest won't pick it up as a test file.
 */
import type { FreeModelInfo, ModelSelection, ProgressState, GroupStatus } from "../../../src/types.js";
import type { ConfigOption, OAuthProviderOption } from "../../../src/progress.js";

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

export const sampleConfigOptions: ConfigOption[] = [
  {
    value: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    label: "Anthropic — claude-sonnet-4",
    description: "Fast and capable model from Anthropic.",
  },
  {
    value: { providerID: "openai", modelID: "gpt-5" },
    label: "OpenAI — gpt-5",
    description: "Latest model from OpenAI.",
  },
  {
    value: { providerID: "google", modelID: "gemini-3-pro" },
    label: "Google — gemini-3-pro",
  },
];

// ── Helpers ───────────────────────────────────────────────────────────

export function createProgressState(
  overrides?: Partial<ProgressState>,
): ProgressState {
  return {
    phase: "discovery",
    modelLabel: "anthropic/claude-sonnet-4",
    providerLabel: "Anthropic",
    totalFiles: 0,
    binaryFilesSkipped: 0,
    totalGroups: 0,
    featureGroups: 0,
    layerGroups: 0,
    totalPages: 0,
    groupStatuses: [],
    explorationStatuses: [],
    explorationComplete: false,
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
    groupId: "user-feature",
    label: "UserController, UserService, UserModel",
    status: "completed",
  },
  {
    groupId: "order-feature",
    label: "OrderController, OrderService",
    status: "completed",
  },
  {
    groupId: "services-layer",
    label: "Generating...",
    status: "generating",
  },
  {
    groupId: "notification-feature",
    label: "NotificationService",
    status: "queued",
  },
  {
    groupId: "payment-feature",
    label: "PaymentController",
    status: "failed",
  },
];

export const sampleExplorationStatuses: GroupStatus[] = [
  {
    groupId: "user-feature",
    label: "User Feature",
    status: "completed",
  },
  {
    groupId: "order-feature",
    label: "Order Feature",
    status: "completed",
  },
  {
    groupId: "services-layer",
    label: "Services Layer",
    status: "generating",
  },
  {
    groupId: "notification-feature",
    label: "Notification Feature",
    status: "queued",
  },
  {
    groupId: "payment-feature",
    label: "Payment Feature",
    status: "failed",
  },
];

export const sampleMultiAgentGroupStatuses: GroupStatus[] = [
  {
    groupId: "user-feature",
    label: "UserController, UserService, UserModel",
    status: "completed",
    subAgentProgress: { completed: 4, total: 4 },
  },
  {
    groupId: "order-feature",
    label: "OrderController, OrderService",
    status: "completed",
    subAgentProgress: { completed: 4, total: 4 },
  },
  {
    groupId: "services-layer",
    label: "Generating...",
    status: "generating",
    subAgentProgress: { completed: 2, total: 6 },
  },
  {
    groupId: "notification-feature",
    label: "NotificationService",
    status: "queued",
    subAgentProgress: { completed: 0, total: 4 },
  },
  {
    groupId: "payment-feature",
    label: "PaymentController",
    status: "failed",
    subAgentProgress: { completed: 1, total: 4 },
  },
];

export const sampleMultiAgentExplorationStatuses: GroupStatus[] = [
  {
    groupId: "user-feature",
    label: "User Feature",
    status: "completed",
    subAgentProgress: { completed: 4, total: 4 },
  },
  {
    groupId: "order-feature",
    label: "Order Feature",
    status: "completed",
    subAgentProgress: { completed: 4, total: 4 },
  },
  {
    groupId: "services-layer",
    label: "Services Layer",
    status: "generating",
    subAgentProgress: { completed: 3, total: 6 },
  },
  {
    groupId: "notification-feature",
    label: "Notification Feature",
    status: "queued",
    subAgentProgress: { completed: 0, total: 4 },
  },
  {
    groupId: "payment-feature",
    label: "Payment Feature",
    status: "failed",
    subAgentProgress: { completed: 2, total: 4 },
  },
];
