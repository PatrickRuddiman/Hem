# OpenCode Provider

## What It Is

`OpenCodeProvider` is the primary LLM provider implementation in Hem. It wraps the
`@opencode-ai/sdk` package to manage a local OpenCode server process, configure
per-agent permissions declaratively, register MCP tools, and expose SSE event
streaming -- all behind the standard `Provider` interface.

## Why It Exists

The OpenCode SDK provides a local HTTP server that handles LLM communication,
tool execution, and permission enforcement. The provider translates Hem's
`ProviderConfig` into the SDK's configuration format, manages server lifecycle
(startup, port discovery, shutdown), and normalizes the SDK's event stream into
the `SseEvent` type consumed by agents.

## How It Works

### Server Lifecycle

The `OpenCodeProvider` manages a complete server lifecycle:

```
create() → initialize() → [createSession / prompt / cleanup]
```

1. **Port discovery**: The provider calls `findFreePort()` from `src/server-utils.ts`,
   which binds a temporary TCP server to port 0 on `127.0.0.1`, reads the
   OS-assigned ephemeral port, and closes the server. This avoids the SDK's
   default port 4096 which may be held by a stale process.

2. **Server creation with retry**: The `startWithRetry()` utility wraps the
   `createOpencode()` call. If the factory throws an `EADDRINUSE` error, it retries
   up to 3 times with a fresh port each attempt. Non-port-conflict errors propagate
   immediately.

3. **Server tracking**: After successful creation, `trackServer()` registers the
   server's `close()` function for automatic cleanup on process signals
   (`SIGINT`, `SIGTERM`, `SIGHUP`) and unhandled exceptions. This prevents zombie
   child processes if Hem crashes.

4. **Shutdown**: `cleanup()` calls `server.close()` and then `untrackServer()` to
   clear the registered cleanup handler, preventing double-close on normal exit.

### Configuration Passed to the SDK

The provider passes a structured configuration object to `createOpencode()` at
`src/providers/opencode.ts:282-337`:

```
{
  port: <discovered-port>,
  config: {
    model: "<providerID>/<modelID>",    // omitted if "default"
    mcp: {
      "hem-broadcast": { type: "local", command: ["node", "broadcast-mcp.js"] },
      "hem-search":    { type: "local", command: ["node", "search-mcp.js", dbPath] }  // conditional
    },
    permission: {
      edit: "deny",      // global default: deny all
      bash: "deny",
      webfetch: "deny"
    },
    agent: {
      "hem-explore": { permission: { edit: "deny", bash: READ_ONLY_BASH, webfetch: "allow" } },
      "hem-doc":     { permission: { edit: "allow", bash: READ_ONLY_BASH, webfetch: "allow" } },
      "hem-arch":    { permission: { edit: "allow", bash: READ_ONLY_BASH, webfetch: "allow" } },
      "hem-index":   { permission: { edit: "allow", bash: READ_ONLY_BASH, webfetch: "allow" } },
      "hem-org":     { permission: { edit: "allow", bash: ORG_AGENT_BASH, webfetch: "allow" } },
      "hem-xref":    { permission: { edit: "allow", bash: READ_ONLY_BASH, webfetch: "allow" } },
      "hem-group":   { permission: { edit: "deny",  bash: READ_ONLY_BASH, webfetch: "deny"  } }
    }
  }
}
```

The `permission` and `agent` blocks use the OpenCode SDK's native permission system.
Global defaults deny everything; per-agent overrides grant specific capabilities.
See [Per-Agent Permission Matrix](./permission-matrix.md) for the full breakdown.

### Model String Normalization

The OpenCode SDK concatenates `providerID + "/" + modelID` internally. When the
user selects an "opencode" meta-provider model (e.g., `modelID = "github-copilot/claude-opus-4.6"`),
the `modelID` already contains a slash. The provider handles this in two places:

- **`model` getter** (`src/providers/opencode.ts:198-203`): Returns the model ID
  as-is when it contains a slash, avoiding double-prefixing.
- **`_modelOverride` constructor logic** (`src/providers/opencode.ts:153-164`):
  Splits the encoded `modelID` on `/` to produce separate `providerID` and
  `modelID` fields for the SDK's `prompt()` body.

### The Prompt Flow

The `prompt()` method uses an async flow to avoid HTTP timeout issues on slow
LLM responses:

```mermaid
sequenceDiagram
    participant Caller
    participant Provider as OpenCodeProvider
    participant SDK as OpenCode SDK
    participant SSE as SSE Stream

    Caller->>Provider: prompt(sessionId, text)
    Provider->>SDK: session.promptAsync(sessionId, parts, agent, model)
    SDK-->>Provider: 204 No Content (immediate)
    Provider->>SDK: event.subscribe({ signal })
    SDK-->>SSE: SSE stream opened

    loop Wait for completion
        SSE-->>Provider: event (filter by sessionId)
        alt session.idle
            Provider->>Provider: break loop
        else session.error
            Provider->>Provider: throw Error
        end
    end

    Provider->>Provider: controller.abort() (close SSE)
    Provider->>SDK: session.messages(sessionId)
    SDK-->>Provider: Message[]
    Provider->>Provider: Extract last assistant text parts
    Provider-->>Caller: string | null
```

Key points:
- `promptAsync()` returns a `204 No Content` immediately -- it does **not** wait
  for the LLM to finish.
- The SSE stream is filtered by session ID using `isSessionEvent()`, which checks
  `properties.sessionID`, `properties.info.sessionID`, and `properties.part.sessionID`.
- On `session.idle`, the loop breaks and messages are fetched.
- On `session.error`, the error is extracted and thrown.
- The `AbortController` ensures the SSE subscription is cleaned up in the `finally` block.

### MCP Tool Registration

Two MCP servers are registered with the OpenCode SDK:

1. **`hem-broadcast`** (always registered): A standalone stdio-based MCP server
   (`src/broadcast-mcp.ts`) that exposes a single `broadcast({ message })` tool.
   The tool returns `{ status: "sent" }` immediately; actual message relay happens
   via SSE interception in the orchestrator. See
   [SSE Events and Broadcast Relay](./sse-events.md) for details.

2. **`hem-search`** (conditionally registered): Only registered when
   `ProviderConfig.searchDbPath` is set. Provides doc-search capabilities to
   writing agents. The command includes the database path as an argument:
   `["node", "search-mcp.js", searchDbPath]`.

Both are registered as `type: "local"` MCP servers, meaning the OpenCode SDK
spawns them as child processes communicating over stdio. See
[Search Index Module](../search-index/search-index-module.md) for details on
the search database and [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md)
for the broadcast tool implementation.

### Low-Level Session Operations

For agents that need direct session control (OrganizationAgent, CrossRefAgent),
the provider exposes `session` and `event` properties that delegate directly to
the underlying SDK client:

- `session.promptAsync()` -- fire-and-forget prompt (returns immediately)
- `session.abort()` -- best-effort abort of in-progress work
- `session.delete()` -- destroy the session and release resources
- `event.subscribe()` -- returns an async generator of SSE events

These operations are used by the broadcast relay system to send messages to peer
sessions without waiting for completion and to monitor the event stream for
broadcast tool calls.

## Integration: `@opencode-ai/sdk`

- **Package**: `@opencode-ai/sdk` version `^1.2.6`
- **Import**: `createOpencode` from `@opencode-ai/sdk`
- **Types used**: `Part`, `TextPart`, `Event` (aliased as `SdkEvent`)

The SDK starts a local HTTP server and returns a `{ client, server }` pair:
- `client` provides typed methods for session management, prompting, and event
  subscription (matching the OpenCode Server API).
- `server` has a `close()` method and a `url` property.

The SDK server listens on `127.0.0.1:<port>` and supports the full OpenCode
Server API, including SSE event streaming at `GET /event`. For comprehensive API
documentation, see the [OpenCode SDK docs](https://opencode.ai/docs/sdk) and
[OpenCode Server docs](https://opencode.ai/docs/server).

## Port Management Details

The port discovery sequence in `src/server-utils.ts`:

1. `findFreePort()` binds a `net.Server` to port 0 on `127.0.0.1`.
2. The OS assigns an ephemeral port (typically in the 49152-65535 range).
3. The port number is read from `server.address().port`.
4. The temporary server is closed, freeing the port.
5. The port is passed to `createOpencode({ port })`.

There is a small TOCTOU (time-of-check-time-of-use) window between closing the
temporary server and the SDK binding to the same port. The `startWithRetry()`
wrapper handles this race by retrying up to 3 times on `EADDRINUSE` errors.

If the OS runs out of ephemeral ports, all 3 attempts will fail with `EADDRINUSE`,
and the provider will throw with a diagnostic message advising the user to kill
stale processes.

## Related Documentation

- [Provider Abstraction Overview](./overview.md) -- Architecture and interface design
- [Copilot Provider](./copilot-provider.md) -- Alternative backend implementation
- [Per-Agent Permission Matrix](./permission-matrix.md) -- Detailed permission breakdown
- [SSE Events and Broadcast Relay](./sse-events.md) -- Event types and relay mechanism
- [Troubleshooting](./troubleshooting.md) -- Startup failures and port conflicts
- [Authentication Overview](../authentication/overview.md) -- Auth detection and credential management consumed by the provider
- [Session Management](../exploration-and-documentation/session-management.md) -- `promptAndWait()` and `SessionTracker` that wrap provider calls
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- Uses low-level session operations (`promptAsync`, `event.subscribe`) for parallel coordination
- [Cross-Reference Message Protocol](../cross-references/message-protocol.md) -- Uses the same SSE relay pattern for cross-ref workers
- [Search Index Module](../search-index/search-index-module.md) -- The SQLite database that powers the `hem-search` MCP tool
- [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md) -- The `hem-broadcast` MCP tool registered with the provider
- [CLI Entry Point](../cli-and-pipeline/overview.md) -- Provider selection logic based on `providerID`
