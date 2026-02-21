# Broadcast MCP Server

How inter-agent communication works during parallel documentation organization.

## What it is

The broadcast MCP server (`src/broadcast-mcp.ts`) is a minimal
[Model Context Protocol](https://modelcontextprotocol.io/docs) server that
exposes a single tool — `broadcast` — to AI agent sessions. It enables workers
and the arbiter to send structured messages to each other during a parallel
organization pass.

## Why the server returns a dummy response

A common question when reading the source: the broadcast tool handler returns
`{ status: "sent", message }` without actually relaying the message to anyone.
This is intentional.

The architecture splits responsibility between two layers:

1. **MCP server** (this file): Accepts the tool call from the agent, returns
   a success acknowledgement so the agent can continue working immediately.
2. **SSE relay** (in `src/agents/organization-agent.ts`): The orchestrator
   subscribes to the OpenCode SSE event stream and intercepts
   `message.part.updated` events. When it sees a tool call to
   `hem-broadcast_broadcast`, it extracts the message and routes it to the
   appropriate target sessions using `promptAsync`.

This split exists because MCP servers are stateless stdio processes — they have
no knowledge of other sessions or the relay topology. The orchestrator, which
manages all sessions, is the only component with enough context to perform
targeted routing.

## How it is registered with OpenCode

The broadcast MCP server is registered in the OpenCode configuration during
server creation in `src/orchestrator.ts:160-183`:

```
mcp: {
  "hem-broadcast": {
    type: "local",
    command: ["node", broadcastMcpPath],
    enabled: true,
  },
}
```

The `broadcastMcpPath` is resolved relative to the compiled `dist/` directory
at runtime. Since `orchestrator.ts` compiles to `dist/orchestrator.js`, the
broadcast script lives at `dist/broadcast-mcp.js` in the same directory.

OpenCode starts the MCP server as a child process using stdio transport. The
server name `hem-broadcast` means the tool appears as
`hem-broadcast_broadcast` in SSE events (format: `{server-name}_{tool-name}`).

## Tool specification

| Property | Value |
|----------|-------|
| **Server name** | `hem-broadcast` |
| **Tool name** | `broadcast` |
| **SSE tool identifier** | `hem-broadcast_broadcast` |
| **Transport** | stdio |
| **Input schema** | `{ message: string }` |
| **Response** | `{ status: "sent", message: string }` |

### Message prefixes

Workers and the arbiter use structured message prefixes for routing and
parsing:

| Prefix | Sender | Purpose |
|--------|--------|---------|
| `RENAMED:` | Worker | File was renamed or moved |
| `DELETED:` | Worker | File was deleted (merged into another) |
| `CONVENTION:` | Worker | Naming/structure convention established |
| `SUGGESTION:` | Worker | Cross-subset issue requiring arbiter attention |
| `ACK:` | Worker | Completed an action (edited files, updated links) |
| `DECISION:` | Arbiter | Directive for a specific worker |
| `RECALL:` | Arbiter | Request to respawn a terminated worker |

## Dependencies

### Model Context Protocol SDK

The server uses `@modelcontextprotocol/sdk` for the MCP server framework:

- `McpServer` from `@modelcontextprotocol/sdk/server/mcp.js` — Server class
  with tool registration
- `StdioServerTransport` from `@modelcontextprotocol/sdk/server/stdio.js` —
  stdio-based transport (stdout for MCP, stderr for logging)

The MCP SDK provides the protocol handling, JSON-RPC framing, and tool
registration. The server only needs to define the tool schema and handler.

### Zod v4 (via `zod/v4` subpath)

The input schema uses Zod for validation: `z.string()` for the message
parameter. The import `from "zod/v4"` uses the Zod v4 subpath export rather
than the default import. This is because the MCP SDK's `registerTool` method
expects Zod v4 schema objects specifically — the SDK internally uses the v4
API for input validation and JSON Schema generation. The `zod/v4` subpath is
part of Zod 4's package exports, allowing projects to explicitly opt into the
v4 API.

## Lifecycle

1. **Startup**: The OpenCode server spawns `node dist/broadcast-mcp.js` as
   a child process when the generation server starts.
2. **Running**: The server listens on stdio for JSON-RPC tool calls. Each
   `broadcast` call returns immediately with `{ status: "sent" }`.
3. **Shutdown**: The process terminates when the OpenCode server shuts down
   (the parent process closes stdin).

If the MCP process crashes, the broadcast tool becomes unavailable to agents.
Agents that attempt to call it will receive a tool call error. The SSE relay
continues running but has nothing to intercept. See
[TSG: SSE Stream Disconnection](../tsgs/sse-stream-disconnection.md) for
recovery guidance.

## How Zod integrates with MCP SDK validation

The `registerTool` method accepts an `inputSchema` object where each key maps
to a Zod schema. The MCP SDK uses these schemas to:

1. Generate JSON Schema for the tool's input specification (sent to the LLM)
2. Validate incoming tool call arguments at runtime
3. Provide type-safe access to validated parameters in the handler function

## Related pages

- [Parallel Coordination Overview](./overview.md) — Architecture and lifecycle
- [Organization Agent](./organization-agent.md) — SSE interception and routing
- [Arbiter Agent](./arbiter-agent.md) — DECISION message format
- [TSG: SSE Stream Disconnection](../tsgs/sse-stream-disconnection.md) —
  What happens when broadcasts are lost
