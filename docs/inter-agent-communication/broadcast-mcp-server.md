# Broadcast MCP Server

The broadcast MCP server is a minimal stdio-based process that exposes a single
`broadcast` tool to LLM agents. It acts as a no-op acknowledgement stub -- the
actual message relay is handled by the orchestrator through SSE event interception.

## What it does

The server registers one tool (`broadcast`) that accepts a `message` string and
immediately returns `{ status: "sent" }`. It performs no networking, queuing, or
message relay. Its sole purpose is to give agents a callable tool that satisfies
the MCP protocol contract, so the agent receives a success response and continues
working.

The real broadcast delivery happens at a higher layer: the orchestrator subscribes
to the OpenCode [SSE event stream](../exploration-and-documentation/session-management.md#sse-subscription-and-graceful-degradation), detects `hem-broadcast_broadcast` tool calls,
extracts the message content, and routes it to the appropriate peer sessions via
`promptAsync`.

See: `src/broadcast-mcp.ts`

## Why a stub instead of real relay

Three reasons drive this design:

1. **MCP servers lack session awareness.** An MCP server runs as a child process
   of the OpenCode runtime. It has no knowledge of other sessions, session IDs,
   or the relay topology. Routing messages requires access to the orchestrator's
   session maps, which live in the parent Node.js process.

2. **Decoupled lifecycle.** The MCP server process is started once by OpenCode
   when the configuration is loaded. It stays alive for the entire OpenCode
   server lifetime. The orchestrator's relay logic, by contrast, is scoped to a
   single `runParallel()` invocation and is torn down afterward. Keeping relay
   logic out of the MCP process avoids lifecycle coupling.

3. **Simplicity.** A 68-line stub with zero state is easy to reason about and
   unlikely to crash. All complexity is centralized in the orchestrator where it
   can be tested as a unit alongside session management.

## How OpenCode discovers the tool

The broadcast MCP server is registered in the OpenCode configuration under the
`mcp` key:

```text
{
  "hem-broadcast": {
    "type": "local",
    "command": ["node", "dist/broadcast-mcp.js"],
    "enabled": true
  }
}
```

OpenCode's [MCP server integration](https://opencode.ai/docs/mcp-servers/)
prefixes tool names with the server name, producing the composite tool name
`hem-broadcast_broadcast`. This is the exact string the orchestrator matches
in SSE events.

See: `src/agents/organization-agent.ts:47` (`BROADCAST_TOOL_NAME` constant)

## Input validation with Zod

The tool's input schema uses `zod/v4` (imported as `z` from `"zod/v4"`). The
MCP SDK's `registerTool` method accepts Zod schemas directly for input
validation, so the message parameter is defined as `z.string()` with a
`.describe()` annotation. The description text instructs agents to use structured
prefixes (`RENAMED:`, `DELETED:`, `CONVENTION:`, `ACK:`, `SUGGESTION:`) in their
messages, which downstream parsing in the orchestrator and decision queue relies
on.

See: `src/broadcast-mcp.ts:38-43`

## Stdio transport and logging

The MCP server uses `StdioServerTransport` from the MCP SDK. This means:

- **stdout** is reserved exclusively for JSON-RPC MCP protocol messages. Any
  non-protocol output on stdout will corrupt the transport and crash the
  connection.
- **stderr** is used for logging. The server logs a startup message
  (`[hem-broadcast] MCP server running on stdio`) and fatal errors to stderr.

The `console.error` calls go to stderr by default in Node.js. The server does
not use `console.log` anywhere, which would write to stdout and interfere with
the MCP transport.

See: `src/broadcast-mcp.ts:58-67`

## Message prefixes

Agents are instructed to prefix their broadcast messages with one of five
structured tags:

| Prefix | Sender | Meaning |
|--------|--------|---------|
| `RENAMED:` | Worker | A file was renamed or moved |
| `DELETED:` | Worker | A file was deleted (usually after a merge) |
| `CONVENTION:` | Worker | A structural or naming convention was established |
| `SUGGESTION:` | Worker | A cross-subset issue that the arbiter should evaluate |
| `ACK:` | Worker | Confirmation that a DECISION was executed |
| `DECISION:` | [Arbiter](arbiter-agent.md) | A directive to a specific worker (parsed by `DecisionQueue`) |
| `RECALL:` | [Arbiter](arbiter-agent.md) | A request to respawn a completed worker for fixes |

The prefix is not enforced by the MCP server itself -- it is a convention
established by the agent prompts. The orchestrator's SSE relay and the
[Decision Queue](decision-queue.md) parse these prefixes to determine routing
and sequencing behavior.

## How SSE interception works

The full interception flow:

1. An agent (worker or arbiter) calls `broadcast({ message: "..." })`.
2. OpenCode dispatches the tool call to the `hem-broadcast` MCP child process
   via stdio.
3. The MCP server returns `{ status: "sent", message: "<original>" }`.
4. OpenCode emits an SSE event with `type: "message.part.updated"` containing
   the tool call details: tool name, session ID, input parameters, and status.
5. The orchestrator's SSE relay loop (running in the background via
   `client.event.subscribe()`) receives this event.
6. The relay checks: is `part.tool === "hem-broadcast_broadcast"` and
   `part.state.status === "running"`?
7. If yes, it extracts `part.state.input.message` and `part.sessionID`, looks up
   the sender label, and applies [routing rules](message-routing.md).

The relay detects the tool call at the `"running"` status rather than
`"completed"` because the message content is available in the input at that
point. Waiting for completion would add unnecessary latency.

See: `src/agents/organization-agent.ts:288-434` (SSE relay loop)

## Crash behavior and recovery

If the MCP server process crashes:

- **OpenCode restarts it automatically.** Local MCP servers configured in
  `opencode.json` are managed by the OpenCode runtime, which monitors child
  processes and restarts them on unexpected exit.
- **Agents see a tool error.** If the tool call arrives while the MCP server is
  restarting, the agent receives a tool error response. Most LLM agents retry
  tool calls on error, so the message will typically be delivered on the next
  attempt.
- **No messages are lost in the queue.** Since the MCP server holds no state
  (it is a pure no-op stub), there is nothing to recover. The orchestrator's
  relay depends on SSE events, not on the MCP server's internal state.

The fatal error handler at `src/broadcast-mcp.ts:65-67` logs to stderr and
exits with code 1, which triggers the OpenCode restart mechanism.

## Monitoring

Since stdout is reserved for the MCP transport, all diagnostic output goes to
stderr. To monitor the broadcast server:

- Check for `[hem-broadcast] MCP server running on stdio` in stderr on startup.
- Check for `[hem-broadcast] Fatal: ...` in stderr if the process exits
  unexpectedly.
- The orchestrator logs all intercepted broadcasts with the
  `[org-parallel] Broadcast from <label>: <message>` pattern when verbose mode
  is enabled.

For tool call failures at the agent level, see
[Troubleshooting](troubleshooting.md#broadcast-tool-call-failures).

## Related documentation

- [Overview](overview.md) -- architecture context and component table
- [Message Routing](message-routing.md) -- how intercepted messages are routed
- [Decision Queue](decision-queue.md) -- how DECISION messages are sequenced
- [Organization Agent](organization-agent.md) -- the orchestrator that runs the SSE relay
- [Arbiter Agent](arbiter-agent.md) -- the coordinator that issues DECISION and RECALL messages through this tool
- [Cross-Reference Linking](../cross-references/overview.md) -- the `CrossRefAgent`
  that reuses this same broadcast relay pattern for cross-reference coordination
- [Cross-Reference Message Protocol](../cross-references/message-protocol.md) --
  the message types used by cross-reference workers through this broadcast tool
- [Search MCP Server](../search-index/mcp-server.md) -- the other MCP server following the same stdio-based pattern
- [Provider Abstraction](../providers/overview.md) -- how MCP servers are registered in the provider configuration
- [OpenCode Provider](../providers/opencode-provider.md) -- the provider
  implementation that starts the OpenCode server and registers the broadcast MCP
- [Index Agent](../post-processing/index-agent.md) -- downstream post-processing agent that runs after the organization pass
- [Session Management](../exploration-and-documentation/session-management.md) -- SSE event subscription and `promptAsync` used for relay delivery
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- where the organization phase (step 10f) and cross-reference phase (step 10g) use this server
