# Provider Contract

## What it is

The `Provider` interface (`src/providers/types.ts`) is the type contract that
all LLM backend implementations must satisfy. It defines the complete API
surface available to agents: session creation, prompting, cleanup, low-level
session control, and SSE event streaming. The companion `ProviderConfig`
interface defines the configuration shape passed to provider factories.

This page documents the **contract** (what agents depend on). For the concrete
implementations, see [OpenCode Provider](../providers/opencode-provider.md) and
[Copilot Provider](../providers/copilot-provider.md).

## Why it exists

Hem supports two fundamentally different LLM backends (see [LLM Provider Abstraction Layer](../providers/overview.md) for the full architecture):

- **OpenCode** -- a local HTTP server with REST APIs, declarative permission
  configuration, and native SSE streaming.
- **GitHub Copilot** -- a client SDK with event-driven sessions, imperative
  permission callbacks, and hook-based tool interception.

The `Provider` interface abstracts away these differences so that agents
interact with a single, stable API regardless of which backend is active.
Without this interface, every agent would need backend-specific code branches.

## Interface structure

### Identity

```ts
readonly name: string;      // e.g., "copilot", "opencode"
readonly model?: string;     // e.g., "anthropic/claude-sonnet-4"
```

The `model` property may be `undefined` until after the first session is
created. The Copilot provider performs best-effort model detection on the first
session via `rpc.model.getCurrent()` (see `src/providers/copilot.ts:568-578`).

### High-level methods (dispatch-compatible)

These three methods form the core Dispatch-compatible API that all agents use:

| Method | Signature | Purpose |
|---|---|---|
| `createSession()` | `() → Promise<string>` | Create an isolated session; returns an opaque session ID |
| `prompt()` | `(sessionId, text, options?) → Promise<string \| null>` | Send a prompt and wait for completion; returns the assistant's text response |
| `cleanup()` | `() → Promise<void>` | Tear down the provider; safe to call multiple times |

The `prompt()` method accepts an optional `options.agent` parameter that
selects the permission profile for the session. For the OpenCode provider,
this is forwarded to the SDK and activates the corresponding agent permission
block. For the Copilot provider, this is ignored at the prompt level (the
permission callback reads the agent name from session metadata). See
[Per-Agent Permission Matrix](../providers/permission-matrix.md) for the
complete permission profiles.

### Low-level session control

For agents that need direct session management ([OrganizationAgent](../inter-agent-communication/organization-agent.md) and
[CrossRefAgent](../cross-references/overview.md)), the provider exposes a `session` property:

| Method | Signature | Purpose |
|---|---|---|
| `session.promptAsync()` | `(options) → Promise<{data?, error?}>` | Fire-and-forget prompt; does not wait for completion |
| `session.abort()` | `(options) → Promise<{data?, error?}>` | Abort in-progress work (best-effort) |
| `session.delete()` | `(options) → Promise<{data?, error?}>` | Destroy the session and release resources |

The `promptAsync` method is used exclusively for broadcast relay: when a worker
broadcasts a message, the orchestrating agent relays it to all peer sessions
using `promptAsync` without waiting for each recipient to finish. Completion
is monitored externally via the SSE event stream.

The `abort` and `delete` methods are used during cleanup after parallel worker
coordination completes. The typical pattern is `abort()` then `delete()` for
each worker session.

### SSE event streaming

The `event` property provides access to the provider's SSE stream:

```ts
readonly event: {
  subscribe(options?): Promise<{
    stream: AsyncGenerator<SseEvent, void, unknown>;
  }>;
};
```

The `subscribe()` method returns an async generator that yields `SseEvent`
objects. Callers iterate the stream until they break or receive a terminal
condition. The `SseEvent` type (defined in `src/session.ts:133-136`) is
intentionally minimal:

```ts
interface SseEvent {
  type: string;                         // Event type identifier
  properties: Record<string, unknown>;  // Event-specific payload
}
```

Four event types flow through the stream: `session.idle`, `session.error`,
`session.created`, and `message.part.updated`. For full details on each event
type and its properties, see
[SSE Events and Broadcast Relay](../providers/sse-events.md).

### Configuration

The `config` property returns the `ProviderConfig` used to initialize the
provider:

```ts
readonly config: ProviderConfig;
```

## ProviderConfig

The `ProviderConfig` interface defines the configuration shape for provider
initialization:

| Field | Type | Purpose |
|---|---|---|
| `model` | `ModelSelection` | The resolved model to use (provider ID + model ID) |
| `destinationPath` | `string` | Absolute path to the documentation output directory; used for scoped file-write permissions |
| `agentPermissions?` | `Record<string, AgentPermissionConfig>` | Optional per-agent permission overrides |
| `verbose?` | `(msg: string) => void` | Optional diagnostic logging callback |
| `searchDbPath?` | `string` | Absolute path to `.hem/search-index.db`; when set, the `hem-search` MCP tool is registered |

### How `agentPermissions` translates to file-write restrictions

The `AgentPermissionConfig` type (defined in `src/types.ts:304-313`) includes
three fields:

- **`edit`**: `"allow"` or `"deny"` -- controls whether the agent can use the
  edit tool to modify files.
- **`bash`**: A glob-pattern allowlist (`Record<string, "allow" | "deny">`) or
  a simple `"allow"` / `"deny"` -- controls which shell commands the agent can
  execute.
- **`webfetch`**: `"allow"` or `"deny"` -- controls whether the agent can
  fetch URLs.

Provider implementations translate these config values into backend-specific
enforcement:

- **OpenCode provider** (`src/providers/opencode.ts:257-335`): Passes
  permission configs as declarative rules in the SDK's configuration object.
  The SDK enforces them natively at the server level.
- **Copilot provider** (`src/providers/copilot.ts:148-176`): Maps the configs
  to imperative helper functions that are called from the `onPermissionRequest`
  callback at runtime.

Both implementations must produce identical permission decisions. See
[Per-Agent Permission Matrix](../providers/permission-matrix.md) for the
complete mapping.

### How `searchDbPath` enables the search MCP tool

When `searchDbPath` is set in the provider config, the [hem-search MCP server](../search-index/mcp-server.md)
is registered as a tool available to agents. This tool allows documentation,
organization, and cross-reference agents to query the full-text search index
of existing documentation at runtime.

The MCP server is a separate Node.js process spawned with stdio transport:
`node dist/search-mcp.js <dbPath>`. It opens the SQLite database in read-only
mode and exposes two tools: `search_docs` (full-text search with BM25 ranking)
and `get_docs_for_source` (find documentation covering a specific source file).

The registration happens in `src/providers/opencode.ts:292-298` for the
OpenCode provider. For the Copilot provider, MCP tool registration follows a
similar pattern through the SDK's tool system. See
[Search Index and MCP Server](../cli-and-pipeline/overview.md) for full
details on the search infrastructure.

## How agents specify which API surface to use

The `BaseAgent` class wraps only the high-level `createSession()` method.
Agents that need the low-level API access it directly via `this.provider`:

```
// High-level (all agents via BaseAgent):
const sessionId = await this.createSession();
const response = await this.provider.prompt(sessionId, text, { agent: "hem-doc" });

// Low-level (OrganizationAgent, CrossRefAgent only):
await this.provider.session.promptAsync({ path: { id: sessionId }, body: { parts, agent } });
await this.provider.session.abort({ path: { id: sessionId } });
await this.provider.session.delete({ path: { id: sessionId } });
const { stream } = await this.provider.event.subscribe();
```

The decision of which surface to use is made by each agent subclass at design
time:

- **OrganizationAgent** (`src/agents/organization-agent.ts`) uses
  `session.promptAsync` for relaying broadcast messages to peer sessions
  without blocking, and `event.subscribe` for intercepting broadcast tool
  calls and child session creation events.
- **CrossRefAgent** (`src/agents/crossref-agent.ts`) uses the same pattern
  for its parallel worker coordination with targeted message routing.
- **All other agents** use only `createSession()` and `prompt()`, relying on
  the provider's internal completion tracking.

## Provider lifecycle

Providers are never constructed directly. The static `create()` factory method
handles construction and initialization:

```mermaid
flowchart LR
    A[Caller] -->|"Provider.create(config)"| B[Factory]
    B --> C[Construct instance]
    C --> D[Initialize backend]
    D --> E[Return ready provider]
    E -->|"createSession, prompt, ..."| F[Active use]
    F -->|"cleanup()"| G[Torn down]
```

The caller (typically the CLI entry point at `src/index.ts`, see [CLI Entry Point and Pipeline](../cli-and-pipeline/overview.md)) receives an
already-initialized provider. The provider selection logic is in the CLI layer:
if the resolved `ModelSelection.providerID` maps to a Copilot-compatible
provider, `CopilotProvider.create()` is called; otherwise,
`OpenCodeProvider.create()` is used. See [Model Resolution](../authentication/model-resolution.md) for how the model is resolved.

## Related documentation

- [Overview](./overview.md) -- How BaseAgent, Provider, and SessionTracker fit
  together
- [BaseAgent Class](./base-agent.md) -- How agents wrap `createSession()` with
  auth-error handling
- [Session Lifecycle and Tracker](./session-tracker.md) -- How session
  completion is tracked
- [Provider Abstraction Layer](../providers/overview.md) -- Architecture of the
  provider implementations
- [OpenCode Provider](../providers/opencode-provider.md) -- Server lifecycle
  and SDK integration
- [Copilot Provider](../providers/copilot-provider.md) -- Client SDK and
  hook-based interception
- [SSE Events and Broadcast Relay](../providers/sse-events.md) -- Event types
  and relay flow
- [Per-Agent Permission Matrix](../providers/permission-matrix.md) -- Complete
  permission profiles
- [Search Index and MCP Server](../search-index/overview.md) -- Search
  infrastructure and MCP tool registration
- [Model Resolution](../authentication/model-resolution.md) -- How the resolved
  model determines which provider is instantiated
- [CLI Entry Point](../cli-and-pipeline/overview.md) -- Where provider
  selection and lifecycle management occur
