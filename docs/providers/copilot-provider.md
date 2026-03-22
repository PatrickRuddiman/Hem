# Copilot Provider

## What It Is

`CopilotProvider` is an alternative LLM provider implementation that wraps the
`@github/copilot-sdk` behind Hem's `Provider` interface. It provides full feature
parity with `OpenCodeProvider`: per-agent permission enforcement, MCP tool
registration, broadcast interception, and SSE event streaming -- but implemented
through the Copilot SDK's client-side APIs rather than a server configuration.

## Why It Exists

Users with GitHub Copilot access can run Hem without setting up separate LLM
provider credentials. The Copilot SDK handles authentication through existing
GitHub CLI tokens or environment variables, making it a zero-configuration option
for teams already using GitHub Copilot.

## How It Works

### Authentication

The Copilot provider checks for a GitHub token in three environment variables,
in priority order (`src/providers/copilot.ts:134`):

1. `COPILOT_GITHUB_TOKEN` -- Copilot-specific token (highest priority)
2. `GH_TOKEN` -- GitHub CLI token
3. `GITHUB_TOKEN` -- Standard GitHub token (lowest priority)

These are the same environment variables checked by
[`detectAuthState()`](../authentication/overview.md#auth-detection-at-startup)
during startup auth detection.

If none are set, the SDK falls back to the Copilot CLI's own auth state, which
requires a prior `gh auth login`. The token is passed to the client factory as
an optional parameter.

**What scopes or permissions does the token need?** The token needs access to
the GitHub Copilot API. For `GH_TOKEN` and `GITHUB_TOKEN`, this typically means
the token was issued through `gh auth login` with Copilot access enabled. For
`COPILOT_GITHUB_TOKEN`, it should be a Copilot-specific access token. The exact
required scopes depend on the `@github/copilot-sdk` version and are not
documented in Hem's source.

### Client Lifecycle

Unlike `OpenCodeProvider`, which manages a server process, `CopilotProvider`
manages a client instance:

```
create() → initialize() → [createSession / prompt / cleanup]
```

1. **Initialize**: Discovers a token from environment variables, creates a
   `CopilotClient` instance, and starts the client. Registers a client-level
   `session.created` listener for child session tracking.

2. **Create session**: Each `createSession()` call creates a new Copilot session
   with full MCP configuration, a permission handler, and an `onPreToolUse` hook.
   Sessions are tracked in two internal maps:
    - `_sessions: Map<string, CopilotSessionLike>` -- session objects by ID
    - `_sessionMeta: Map<string, { agentContext }>` -- per-session agent context

3. **Cleanup**: Terminates all SSE generators, destroys all sessions, and stops
   the client. The cleanup sequence is ordered to prevent hanging:
    1. Terminate SSE generators (unblock pending iterators)
    2. Destroy all sessions (with error swallowing)
    3. Stop the client

### Model Detection

The Copilot provider attempts best-effort model detection on the first created
session (`src/providers/copilot.ts:568-578`):

```ts
const result = await (copilotSession as any).rpc?.model.getCurrent();
if (result?.modelId) {
  this._modelValue = result.modelId;
}
```

This uses an undocumented RPC method that may not exist in all SDK versions. If
detection fails, `provider.model` returns `undefined`. When successful, the model
string is prefixed with `github-copilot/` (e.g., `github-copilot/gpt-4o`).

### Per-Session Configuration

Each session is created with a full configuration object built by
`_buildSessionConfig()` (`src/providers/copilot.ts:429-477`):

- **Model**: The `modelID` from `ProviderConfig`, passed directly (without
  provider prefix, unlike OpenCode).
- **Working directory**: Scoped to `ProviderConfig.destinationPath`.
- **MCP servers**: `hem-broadcast` is registered on every session as a local
  MCP server (`node broadcast-mcp.js`).
- **Permission handler**: An `onPermissionRequest` callback that enforces
  agent-specific policies (see [Per-Agent Permission Matrix](./permission-matrix.md)).
- **Tool interception hook**: An `onPreToolUse` callback that intercepts broadcast
  tool calls and emits normalized SSE events.

### The Prompt Flow

The `prompt()` method follows a simpler pattern than OpenCode since the Copilot
SDK's `send()` method handles the full request-response cycle:

1. **Set agent context**: Updates `meta.agentContext.name` so the permission
   handler enforces the correct policy for subsequent tool calls.
2. **Fire prompt**: `copilotSession.send({ prompt: text })` sends the prompt
   and waits for the LLM to produce a response.
3. **Wait for completion**: Subscribes to `session.idle` and `session.error`
   events on the session. The promise resolves on idle or rejects on error.
4. **Fetch messages**: `copilotSession.getMessages()` retrieves the conversation
   history. The last `assistant.message` entry's content is returned.

### Permission Enforcement

Where OpenCode uses declarative config objects, the Copilot provider uses
imperative permission callbacks. The `_buildPermissionHandler()` method creates
a function that maps Copilot SDK `PermissionRequest` types to allow/deny
decisions:

| Request Kind | Decision Logic |
|---|---|
| `write` | Calls `agentAllowsEdit(agentName)` |
| `shell` | Calls `agentAllowsShell(agentName, command)` |
| `url` | Calls `agentAllowsWebfetch(agentName)` |
| `mcp` | Always approved |
| `read` | Always approved |
| `custom-tool` | Always approved |
| (default) | Denied by rules |

When no agent context is set (before the first `prompt()` call), all requests
are approved. In practice, all tool calls arrive after the prompt, so the agent
name is always available.

### Broadcast Interception

The Copilot SDK does not produce SSE events natively for MCP tool calls. Instead,
the provider uses an `onPreToolUse` hook to intercept broadcast calls and emit
synthetic events:

```
Agent calls broadcast() tool
  → Copilot SDK invokes onPreToolUse hook
    → Hook checks if toolName === "broadcast"
      → Emits normalized message.part.updated SSE event
        → Event enters the central emitter → all subscribers receive it
```

The hook at `src/providers/copilot.ts:449-474` translates the Copilot SDK's plain
tool name (`"broadcast"`) into the OpenCode-compatible
`"hem-broadcast_broadcast"` format in the emitted event. This normalization is
critical: consuming agents (OrganizationAgent, CrossRefAgent) use the tool name
`"hem-broadcast_broadcast"` to detect broadcast events regardless of which
provider is active.

### Central SSE Event Emitter

The Copilot provider implements its own SSE event system since the Copilot SDK
does not have a built-in global event stream like OpenCode's `GET /event`
endpoint.

The system uses three components:
- `_eventHandlers: Set<(event: SseEvent) => void>` -- active subscriber callbacks
- `_sseCleanupHandlers: Set<() => void>` -- cleanup functions for each subscriber
- `_emit(event)` -- fans out an event to all active handlers

The `event.subscribe()` method returns an async generator that:
1. Registers a handler that pushes events into a queue
2. Yields events from the queue
3. Waits on a promise when the queue is empty
4. Terminates when `stopped` is set to `true`
5. Cleans up its handler on generator return or termination

Events are emitted from three sources:
- **Session lifecycle**: `session.idle` and `session.error` from per-session
  `copilotSession.on()` listeners
- **Session creation**: `session.created` from the client-level
  `client.on("session.created")` listener
- **Broadcast interception**: `message.part.updated` from the `onPreToolUse` hook

## Integration: `@github/copilot-sdk`

- **Package**: `@github/copilot-sdk` version `^0.1.29`
- **Import**: Dynamic import at `src/providers/copilot.ts:232`
- **Key types**: `CopilotClient` (aliased via `CopilotClientLike`)

The SDK is dynamically imported to avoid loading it when the OpenCode provider
is active. The `CopilotClientLike` interface defines the minimal surface used:

- `createSession(config?)` -- creates a session with MCP, permissions, and hooks
- `deleteSession(sessionId)` -- destroys a session
- `on(eventType, handler)` -- registers a client-level event listener

Sessions (`CopilotSessionLike`) expose:
- `send({ prompt })` -- sends a prompt and waits for response
- `abort()` -- aborts in-progress work
- `destroy()` -- destroys the session
- `getMessages()` -- retrieves conversation history
- `on(eventType, handler)` -- registers session-level event listeners

## Differences from OpenCodeProvider

| Aspect | OpenCodeProvider | CopilotProvider |
|---|---|---|
| Backend | Local HTTP server | Client SDK process |
| Permission system | Declarative config objects | Imperative callbacks |
| MCP registration | SDK config at server startup | Per-session config |
| SSE events | Native SDK event stream | Custom emitter pattern |
| Broadcast detection | Native SSE `message.part.updated` | `onPreToolUse` hook + synthetic events |
| Model detection | From config (deterministic) | Best-effort RPC probe |
| Auth | Delegated to SDK | Env vars + CLI fallback |
| Port management | Ephemeral port + retry | None (no server) |
| `hem-search` MCP | Conditionally registered | Not registered |

A notable difference: the `hem-search` MCP tool is **only registered in
OpenCodeProvider**. When using the Copilot provider, documentation search
capabilities are not available to agents. This is a current limitation, not
an architectural constraint.

## Related documentation

- [Provider Abstraction Overview](./overview.md) -- Architecture and interface design
- [OpenCode Provider](./opencode-provider.md) -- Alternative backend implementation
- [Per-Agent Permission Matrix](./permission-matrix.md) -- Detailed permission breakdown
- [SSE Events and Broadcast Relay](./sse-events.md) -- Event types and relay mechanism
- [Troubleshooting](./troubleshooting.md) -- Authentication and startup issues
- [Authentication Overview](../authentication/overview.md) -- How auth detection
  checks the same environment variables used by this provider
- [Session Tracker](../agent-base-and-lifecycle/session-tracker.md) -- Session
  lifecycle tracking that consumes the SSE events emitted by this provider
