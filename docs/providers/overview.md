# LLM Provider Abstraction Layer

## What It Is

The provider abstraction layer is Hem's interface between its agent system and the
underlying LLM backends. It defines a single `Provider` interface that every agent
depends on, without knowing whether the backend is a local OpenCode server or the
GitHub Copilot SDK. This decoupling lets Hem support multiple LLM backends with
identical behavior: session lifecycle management, per-agent permission enforcement,
MCP tool registration, SSE event streaming, and model string normalization.

## Why It Exists

Hem needs to work with fundamentally different LLM backends:

- **OpenCode** runs a local HTTP server (via `@opencode-ai/sdk`) that exposes a
  REST API with SSE event streaming, declarative permission configuration, and
  native MCP server registration.
- **GitHub Copilot** uses a client SDK (`@github/copilot-sdk`) with an event-driven
  session model, imperative permission callbacks, and hook-based tool interception.

Without the abstraction layer, every agent would need backend-specific code. The
`Provider` interface eliminates this coupling: agents call `createSession()`,
`prompt()`, and `cleanup()` regardless of which backend is active.

## How Provider Selection Works

The provider abstraction group itself contains no selection logic. Provider selection
happens in the CLI entry point (`src/index.ts`), where both `OpenCodeProvider` and
`CopilotProvider` are imported from `providers/index.ts`. The active provider is
chosen based on the resolved `AuthState` and `ModelSelection` from the
[authentication system](../authentication/overview.md):

- If the resolved `ModelSelection.providerID` maps to a Copilot-compatible
  provider (e.g., `github-copilot`), the `CopilotProvider` is instantiated.
- Otherwise, the `OpenCodeProvider` is used as the default backend.

The `--model` CLI flag, project config (`.hem/config.json`), and user preferences
(`~/.config/hem/preferences.json`) all feed into this resolution chain. See
[Authentication Overview](../authentication/overview.md),
[Model Resolution](../authentication/model-resolution.md), and
[Preferences and Configuration](../authentication/preferences-and-config.md) for the full precedence
order.

## Architecture

```mermaid
graph TB
    subgraph "Agent Layer"
        EA[ExplorationAgent]
        DA[DocumentationAgent]
        GA[GroupingAgent]
        OA[OrganizationAgent]
        XA[CrossRefAgent]
        AA[ArchitectureAgent]
        IA[IndexAgent]
    end

    subgraph "Provider Interface"
        PI["Provider\n(providers/types.ts)"]
    end

    subgraph "Implementations"
        OP["OpenCodeProvider\n(providers/opencode.ts)"]
        CP["CopilotProvider\n(providers/copilot.ts)"]
    end

    subgraph "External Services"
        SDK["@opencode-ai/sdk\nLocal HTTP Server"]
        CSDK["@github/copilot-sdk\nCopilot Client"]
    end

    subgraph "MCP Tools"
        BC["hem-broadcast\n(broadcast-mcp.ts)"]
        SR["hem-search\n(search-mcp.ts)"]
    end

    EA & DA & GA & OA & XA & AA & IA --> PI
    PI -.-> OP
    PI -.-> CP
    OP --> SDK
    CP --> CSDK
    OP --> BC
    OP --> SR
    CP --> BC
```

## The Dispatch ProviderInstance Pattern

Both provider implementations reference alignment with "Dispatch's ProviderInstance
pattern." This is an internal design convention that prescribes a specific lifecycle
for provider instances:

1. **Static `create()` factory** -- Callers never call `new` directly. The static
   `create()` method constructs the provider and calls `initialize()`, returning a
   fully ready instance. This mirrors Dispatch's `boot()` pattern.

2. **`createSession()`** -- Creates an isolated LLM session. Returns an opaque
   session ID that callers use for all subsequent operations.

3. **`prompt(sessionId, text, options?)`** -- Sends a prompt to a session and
   waits for the LLM to finish. Returns the assistant's text response.

4. **`cleanup()`** -- Tears down the provider: stops servers, destroys sessions,
   releases resources. Safe to call multiple times.

5. **Low-level `session` and `event` properties** -- For agents that need direct
   session control (OrganizationAgent, CrossRefAgent), the provider exposes
   `session.promptAsync()`, `session.abort()`, `session.delete()`, and
   `event.subscribe()`.

## Source Files

| File | Role |
|------|------|
| `src/providers/types.ts` | `Provider` interface, `ProviderConfig`, `SseEvent` re-export |
| `src/providers/opencode.ts` | OpenCode SDK implementation |
| `src/providers/copilot.ts` | GitHub Copilot SDK implementation |
| `src/providers/index.ts` | Barrel export for all provider types and implementations |
| `src/server-utils.ts` | Port discovery, server tracking, and retry utilities |
| `src/broadcast-mcp.ts` | Standalone MCP server for inter-agent broadcast |
| `src/search-mcp.ts` | Standalone MCP server for documentation search |

## Related Documentation

- [OpenCode Provider](./opencode-provider.md) -- Server lifecycle, port management,
  and SDK integration
- [Copilot Provider](./copilot-provider.md) -- Client SDK, token discovery, and
  hook-based interception
- [Per-Agent Permission Matrix](./permission-matrix.md) -- Which agents can read,
  write, and execute commands
- [SSE Events and Broadcast Relay](./sse-events.md) -- Event contract, broadcast
  interception, and relay flow
- [Troubleshooting](./troubleshooting.md) -- Diagnosing startup failures, session
  errors, and port conflicts
- [Authentication System](../authentication/overview.md) -- Auth detection and
  model resolution that drives provider selection
- [Model Resolution](../authentication/model-resolution.md) -- The precedence chain
  that determines `providerID` and `modelID` passed to provider creation
- [Agent Base Class](../agent-base-and-lifecycle/overview.md) -- The `BaseAgent`
  class and `Provider` interface contract shared across all agents
- [Inter-Agent Communication](../inter-agent-communication/overview.md) -- The
  organization layer that uses the low-level provider API for broadcast relay
- [Cross-Reference Linking](../cross-references/overview.md) -- The cross-reference
  phase that also uses the low-level provider API for parallel coordination
- [Search MCP Server](../search-index/mcp-server.md) -- The `hem-search` MCP
  server registered in the provider configuration
- [Broadcast MCP Server](../inter-agent-communication/broadcast-mcp-server.md) --
  The `hem-broadcast` MCP server registered in the provider configuration
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- Where the provider
  is created (step 10b) and consumed throughout the pipeline
