/**
 * Provider abstraction barrel export for Hem.
 *
 * Re-exports the {@link Provider} interface, {@link ProviderConfig},
 * the {@link OpenCodeProvider} implementation, and all session types
 * so consumers can import everything from `providers/` in a single
 * import statement.
 */

export type {
  Provider,
  ProviderConfig,
  SessionClient,
  SessionTracker,
  SessionStatus,
  SseEvent,
  MessagePart,
} from "./types.js";

export { OpenCodeProvider, READ_ONLY_BASH, ORG_AGENT_BASH } from "./opencode.js";
export type { CreateOpencodeFn } from "./opencode.js";

export { CopilotProvider } from "./copilot.js";
export type { CreateCopilotClientFn } from "./copilot.js";
export { CopilotSessionAdapter } from "./copilot-adapter.js";
