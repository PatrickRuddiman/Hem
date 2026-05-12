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
