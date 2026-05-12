/**
 * Provider abstraction barrel export for Hem.
 *
 * Re-exports the {@link Provider} interface, {@link ProviderConfig},
 * the provider implementations, and permission constants so consumers
 * can import everything from `providers/` in a single statement.
 *
 * Also exposes a {@link ProviderRegistry} that maps provider-IDs to factory
 * functions.  Adding a new provider only requires registering it here —
 * call sites use {@link createProviderFromConfig} and never branch on
 * provider IDs.
 *
 * Note: SessionClient, SessionTracker, CopilotSessionAdapter are no longer
 * exported — they are internal implementation details of the providers.
 */

import type { Provider, ProviderConfig } from "./types.js";
import { OpenCodeProvider } from "./opencode.js";
import { CopilotProvider } from "./copilot.js";
import { isCliAvailable } from "../server-utils.js";

export type {
  Provider,
  ProviderConfig,
  SseEvent,
} from "./types.js";

export { OpenCodeProvider, READ_ONLY_BASH, ORG_AGENT_BASH } from "./opencode.js";
export type { CreateOpencodeFn } from "./opencode.js";

export { CopilotProvider } from "./copilot.js";
export type {
  CreateCopilotClientFn,
  CopilotClientLike,
  CopilotSessionLike,
} from "./copilot.js";

// ── Provider registry ───────────────────────────────────────────────

/**
 * Factory function for a provider.  Each entry in {@link PROVIDER_REGISTRY}
 * is responsible for translating a {@link ProviderConfig} into a fully
 * initialized {@link Provider}.
 */
export type ProviderFactory = (config: ProviderConfig) => Promise<Provider>;

/**
 * Provider-ID → factory map.  The keys must match the `providerID` field
 * on {@link ProviderConfig.model}.
 *
 * To add a new provider: import its class, wrap `.create(config)` in a
 * factory, and register it here.  Call sites use {@link createProviderFromConfig}
 * and never need to know which providers exist.
 *
 * Aliases (multiple keys mapping to the same factory) are supported — see
 * `github-copilot` / `copilot` below.
 */
export const PROVIDER_REGISTRY: Readonly<Record<string, ProviderFactory>> = Object.freeze({
  "github-copilot": (config) => CopilotProvider.create(config),
  "copilot": (config) => CopilotProvider.create(config),
});

/** Default factory used when no registry entry matches the provider ID. */
const DEFAULT_PROVIDER_FACTORY: ProviderFactory = (config) =>
  OpenCodeProvider.create(config);

/**
 * Resolve a provider for the given config by looking up its `providerID`
 * in {@link PROVIDER_REGISTRY}, falling back to OpenCode when no entry
 * matches.  This replaces the previous if-else branch in
 * `defaultDeps.createProvider` so provider selection lives in one place.
 */
export function createProviderFromConfig(config: ProviderConfig): Promise<Provider> {
  const factory = PROVIDER_REGISTRY[config.model.providerID] ?? DEFAULT_PROVIDER_FACTORY;
  return factory(config);
}

// ── Backbone availability ───────────────────────────────────────────

/**
 * Backbone identifier — the underlying CLI that ultimately runs a model.
 *
 * Hem currently has two: `opencode` (covers most third-party model providers
 * via the OpenCode server) and `copilot` (the @github/copilot CLI used by
 * {@link CopilotProvider}).
 */
export type Backbone = "opencode" | "copilot";

/**
 * Map of backbone → `{ cli, installHint }`. The `cli` field is the bare
 * binary name expected on `PATH`; `installHint` is the suggested install
 * command surfaced when the CLI is missing.
 */
export const BACKBONES: Readonly<
  Record<Backbone, { cli: string; installHint: string }>
> = Object.freeze({
  opencode: {
    cli: "opencode",
    installHint: "npm install -g opencode-ai  (https://opencode.ai)",
  },
  copilot: {
    cli: "copilot",
    installHint: "npm install -g @github/copilot",
  },
});

/** Result of {@link getBackboneAvailability}: which backbones are usable. */
export type BackboneAvailability = Record<Backbone, boolean>;

/**
 * Probe each known backbone CLI and return a presence map. Pure, cheap,
 * synchronous — safe to call before any UI or server-startup decision so
 * hem can degrade gracefully when, e.g., `opencode` is not installed but
 * `copilot` is.
 *
 * @param check - Override for testing (defaults to {@link isCliAvailable}).
 */
export function getBackboneAvailability(
  check: (name: string) => boolean = isCliAvailable,
): BackboneAvailability {
  return {
    opencode: check(BACKBONES.opencode.cli),
    copilot: check(BACKBONES.copilot.cli),
  };
}

/**
 * Determine which backbone an opencode-style provider ID belongs to.
 *
 * Provider IDs in {@link PROVIDER_REGISTRY} (currently `github-copilot` and
 * `copilot`) map to the copilot backbone; everything else flows through
 * the opencode server.
 */
export function backboneForProviderID(providerID: string): Backbone {
  return providerID in PROVIDER_REGISTRY ? "copilot" : "opencode";
}
