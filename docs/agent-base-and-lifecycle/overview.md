# Agent Base Class and Session Lifecycle

## What It Is

This layer defines the foundational contract between Hem's nine agent
subclasses and the LLM providers they depend on. It consists of three modules:

- **`BaseAgent`** (`src/agents/base-agent.ts`) -- an abstract class that all
  agents extend, providing shared session-creation and auth-error-handling
  boilerplate.
- **`Provider` interface** (`src/providers/types.ts`) -- the type contract that
  all LLM backends must satisfy, covering session lifecycle, prompting, SSE
  event streaming, and per-agent permission configuration.
- **Session lifecycle infrastructure** (`src/session.ts`) -- the `SessionTracker`
  for monitoring concurrent session completion with subagent awareness, the
  `promptAndWait` helper for async prompt-response cycles, and shared types
  (`SessionClient`, `MessagePart`, `SseEvent`) used across the codebase.

Together, these files establish a clean separation: agents depend on the
`Provider` interface without knowing which backend is active, and providers
implement the interface without knowing which agent is calling.

## Why It Exists

Without this layer, every agent would need to:

1. Handle auth-error detection and wrapping at every API call site.
2. Know whether it is talking to an OpenCode server or a Copilot SDK client.
3. Implement its own polling loop and timeout logic for session completion.
4. Manage subagent (child session) tracking independently.

The base class and provider contract centralize these concerns so that agents
can focus on their domain logic (exploration, documentation, organization, etc.)
rather than infrastructure boilerplate.

## Architecture

```mermaid
graph TB
    subgraph "Agent Layer (9 subclasses)"
        EA[ExplorationAgent]
        DA[DocumentationAgent]
        GA[GroupingAgent]
        OA[OrganizationAgent]
        XA[CrossRefAgent]
        AA[ArchitectureAgent]
        IA[IndexAgent]
        ArA[ArbiterAgent]
        XAr[CrossRefArbiterAgent]
    end

    subgraph "Base Layer"
        BA["BaseAgent\n(agents/base-agent.ts)"]
        PI["Provider interface\n(providers/types.ts)"]
        ST["SessionTracker\n(session.ts)"]
    end

    subgraph "Auth"
        AE["isAuthExpired()\nAuthExpiredError\n(auth.ts)"]
    end

    EA & DA & GA & OA & XA & AA & IA & ArA & XAr -->|extends| BA
    BA -->|depends on| PI
    BA -->|depends on| AE
    ST -->|depends on| AE
    OA & XA -->|low-level session/event| PI
    EA & DA & GA & AA & IA & ArA & XAr -->|high-level prompt()| PI
```

## How Agents, Provider, and Tracker Interact

The typical lifecycle of an agent session follows this sequence:

```mermaid
sequenceDiagram
    participant Agent as Agent Subclass
    participant Base as BaseAgent
    participant Prov as Provider
    participant Track as SessionTracker
    participant Server as LLM Server

    Agent->>Base: createSession()
    Base->>Prov: createSession()
    Prov->>Server: Create session
    Server-->>Prov: Session ID
    Prov-->>Base: Session ID
    Base-->>Agent: Session ID

    Agent->>Prov: prompt(sessionId, text, {agent})
    Prov->>Server: promptAsync (fire-and-forget)
    Prov->>Track: track(sessionId)
    Note over Track,Server: Poll loop + SSE monitor<br/>until session disappears from status map
    Track-->>Prov: "done" or "timeout"
    Prov->>Server: messages(sessionId)
    Server-->>Prov: Response parts
    Prov-->>Agent: Text response
```

Most agents use the high-level `prompt()` method, which handles the full
prompt-track-read cycle internally. Two agents -- OrganizationAgent and
CrossRefAgent -- use the low-level `session.promptAsync()` and
`event.subscribe()` APIs directly because they need fire-and-forget prompting
for broadcast relay and external completion monitoring via SSE.

## The Dispatch ProviderInstance Pattern

All provider code references alignment with "Dispatch's ProviderInstance
pattern." This is an internal design convention that prescribes a specific
lifecycle for provider instances:

1. **Static `create()` factory** -- callers never call `new` directly.
2. **`createSession()`** -- creates an isolated session, returns an opaque ID.
3. **`prompt(sessionId, text)`** -- sends a prompt and waits for completion.
4. **`cleanup()`** -- tears down the provider (safe to call multiple times).
5. **Low-level `session` and `event` properties** -- for agents that need
   direct session control.

The name "Dispatch" refers to an internal project. The pattern is not documented
externally. The important thing is the lifecycle contract it establishes: agents
receive an already-initialized provider and interact with it through a fixed
set of methods.

## Dual API Surface

The `Provider` interface exposes two layers:

| Layer | Methods | Used By |
|---|---|---|
| High-level (Dispatch-compatible) | `createSession()`, `prompt()`, `cleanup()` | All 9 agents via `BaseAgent` |
| Low-level (direct session control) | `session.promptAsync()`, `session.abort()`, `session.delete()`, `event.subscribe()` | OrganizationAgent, CrossRefAgent |

The high-level layer is sufficient for most agents. The low-level layer exists
because [OrganizationAgent](../inter-agent-communication/organization-agent.md) and [CrossRefAgent](../cross-references/overview.md) implement broadcast relay patterns
that require:

- **Fire-and-forget prompts** (`session.promptAsync`) -- relaying broadcast
  messages to multiple peer sessions concurrently without waiting for each to
  finish.
- **SSE event interception** (`event.subscribe`) -- detecting broadcast tool
  calls and child session creation events in real time.
- **Session lifecycle management** (`session.abort`, `session.delete`) --
  cleaning up worker sessions after the coordination pass completes.

## Source Files

| File | Role |
|---|---|
| `src/agents/base-agent.ts` | Abstract base class with auth-safe session creation |
| `src/providers/types.ts` | `Provider` interface, `ProviderConfig`, `SseEvent` re-export |
| `src/session.ts` | `SessionTracker`, `promptAndWait`, `SessionClient`, `MessagePart`, `SseEvent` |

## Related Documentation

- [BaseAgent Class](./base-agent.md) -- Detailed documentation of the abstract
  base class
- [Provider Contract](./provider-contract.md) -- The `Provider` interface, its
  two API surfaces, and `ProviderConfig`
- [Session Lifecycle and Tracker](./session-tracker.md) -- Poll-based completion
  detection, SSE subagent awareness, timeouts, and concurrent poll handling
- [Provider Abstraction Layer](../providers/overview.md) -- How OpenCode and
  Copilot providers implement the `Provider` interface
- [SSE Events and Broadcast Relay](../providers/sse-events.md) -- Event types,
  broadcast interception, and relay flow
- [Per-Agent Permission Matrix](../providers/permission-matrix.md) -- Which
  agents can read, write, and execute commands
- [Session Management (Exploration)](../exploration-and-documentation/session-management.md) --
  How exploration and documentation agents consume the session infrastructure
- [Authentication and Preferences](../authentication/overview.md) -- Auth
  detection, `AuthExpiredError`, and credential management
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- How sessions are
  created and consumed across the numbered pipeline steps
- [Cross-Reference Linking](../cross-references/overview.md) -- The `CrossRefAgent`
  and `CrossRefArbiterAgent` that extend `BaseAgent` for post-processing
- [Inter-Agent Communication](../inter-agent-communication/overview.md) -- The
  `OrganizationAgent` that uses the low-level provider API surface
