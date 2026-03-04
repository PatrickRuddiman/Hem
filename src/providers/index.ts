/**
 * Provider abstraction barrel export for Hem.
 *
 * Re-exports the {@link Provider} interface, {@link ProviderConfig},
 * the provider implementations, and permission constants so consumers
 * can import everything from `providers/` in a single statement.
 *
 * Note: SessionClient, SessionTracker, CopilotSessionAdapter are no longer
 * exported — they are internal implementation details of the providers.
 */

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
