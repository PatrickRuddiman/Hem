# BaseAgent Class

## What it is

`BaseAgent` is the abstract class that all nine Hem agent subclasses extend.
It encapsulates session-creation boilerplate with built-in authentication error
detection, so that every agent gets consistent auth-error handling without
duplicating the same try/catch pattern.

Defined in `src/agents/base-agent.ts`.

## Why it exists

Before `BaseAgent` was introduced, every agent duplicated the same pattern:

1. Call `provider.createSession()`.
2. Catch errors and check for auth expiry via `isAuthExpired()`.
3. Wrap auth errors in `AuthExpiredError` with the provider name.
4. Re-throw other errors unchanged.

The abstract class consolidates this into a single `createSession()` method
that all subclasses inherit.

## Design decisions

### Abstract class, not interface

The value of `BaseAgent` is shared *implementation* (the `createSession()`
method with auth-error wrapping), not just a type contract. An interface cannot
provide implementation, so an abstract class is the correct choice.

### No abstract `run()` method

Agents have intentionally different parameter lists and return types for their
`run()` methods:

| Agent | `run()` Signature |
|---|---|
| `ExplorationAgent` | `run(group, options) → ExplorationFindings` |
| `DocumentationAgent` | `run(context) → void` |
| `GroupingAgent` | `run(files, options) → FileGroup[] \| null` |
| [`OrganizationAgent`](../inter-agent-communication/organization-agent.md) | `run(files, options) → void` |
| `CrossRefAgent` | `run(files, options) → void` |
| `ArchitectureAgent` | `run(findings, groups, options) → void` |
| [`IndexAgent`](../post-processing/index-agent.md) | `run(findings, groups, files, options) → void` |
| [`ArbiterAgent`](../inter-agent-communication/arbiter-agent.md) | `run(prompt) → string \| null` |
| `CrossRefArbiterAgent` | `run(prompt) → string \| null` |

Forcing a common `run()` signature would require agents to accept and return
`any`, which provides no type safety. The base class does not constrain the
`run()` method at all -- subclasses define their own signatures.

### The `_title` parameter

The `createSession()` method accepts an optional `_title` parameter that is
explicitly ignored:

```ts
protected async createSession(_title?: string): Promise<string> {
```

This parameter exists purely for call-site compatibility. Earlier versions of
the codebase passed session titles, but the Dispatch pattern's `createSession()`
takes no arguments. Keeping the parameter prevents breaking existing call sites
while the leading underscore signals that it is unused.

The `Provider.createSession()` method at `src/providers/types.ts:96` confirms
this: it takes no arguments and returns only a session ID.

## How auth error handling works

The `createSession()` method wraps `provider.createSession()` in a try/catch
that intercepts authentication failures:

```mermaid
flowchart TD
    A[Agent calls createSession] --> B[provider.createSession]
    B -->|success| C[Return session ID]
    B -->|throws| D{isAuthExpired?}
    D -->|yes| E[Throw AuthExpiredError]
    D -->|no| F[Re-throw original error]
```

### `isAuthExpired()` detection heuristic

The `isAuthExpired()` function (defined in `src/auth.ts:548-607`) uses a
multi-layered heuristic to detect authentication failures across different
error formats returned by LLM provider APIs:

1. **HTTP status codes**: Checks `error.status` and `error.statusCode` for
   `401` (Unauthorized) and `403` (Forbidden).
2. **String error codes**: Matches `error.code` against known values:
   `"unauthorized"`, `"forbidden"`, `"authentication_error"`,
   `"invalid_api_key"`, `"expired_token"`.
3. **Error message patterns**: Searches `error.message` for substrings:
   `"401"`, `"403"`, `"unauthorized"`, `"forbidden"`, `"authentication"`,
   `"expired"`, and the regex `/invalid\s*(api[_\s-]?)?key/i`.
4. **Primitive errors**: If the error is a string or number (not an object),
   converts to string and checks for the same keywords.

This heuristic approach is necessary because different providers return errors
in different formats. The OpenCode SDK may return HTTP-style errors with
`status` fields, while the Copilot SDK may throw errors with string `code`
fields.

### `AuthExpiredError` class

`AuthExpiredError` (defined in `src/auth.ts:516-530`) extends `Error` with:

- **`providerName`** (`string`) -- identifies which provider's credentials
  expired (e.g., `"the configured provider"`).
- **`cause`** (`unknown`) -- the original error that triggered the detection,
  preserved for diagnostic purposes. Callers can inspect `error.cause` to
  determine the specific failure.

The error message is generated from a template string with `{providerName}`
replacement. The original error is passed as the second constructor argument
and stored via the standard `Error.cause` property.

### How auth errors propagate

`AuthExpiredError` propagates up through multiple layers:

1. **`BaseAgent.createSession()`** -- detects and wraps auth errors during
   session creation.
2. **[`SessionTracker.pollOnce()`](./session-tracker.md)** (`src/session.ts:329-337`) -- when auth
   expires during a status poll, the tracker rejects ALL currently tracked
   sessions with `AuthExpiredError` and stops the poll loop. This means a
   single auth expiration terminates all in-flight sessions.
3. **`promptAndWait()`** (`src/session.ts:486-504`) -- detects auth errors
   when firing prompts and reading messages.
4. **[Orchestrator](../cli-and-pipeline/orchestrator.md)** (`src/orchestrator.ts`) -- the top-level caller catches
   `AuthExpiredError` and surfaces it to the user. There is no automatic
   re-authentication or retry for auth failures; the user must re-authenticate
   and restart the pipeline.

## All nine subclasses

| Agent Class | File | Agent Name | API Surface Used |
|---|---|---|---|
| `ExplorationAgent` | `src/agents/exploration-agent.ts` | `hem-explore` | High-level |
| `DocumentationAgent` | `src/agents/documentation-agent.ts` | `hem-doc` | High-level |
| `GroupingAgent` | `src/agents/grouping-agent.ts` | `hem-group` | High-level |
| `OrganizationAgent` | `src/agents/organization-agent.ts` | `hem-org` | Low-level |
| `CrossRefAgent` | `src/agents/crossref-agent.ts` | `hem-xref` | Low-level |
| `ArchitectureAgent` | `src/agents/architecture-agent.ts` | `hem-arch` | High-level |
| `IndexAgent` | `src/agents/index-agent.ts` | `hem-index` | High-level |
| `ArbiterAgent` | `src/agents/arbiter-agent.ts` | (uses org session) | High-level |
| `CrossRefArbiterAgent` | `src/agents/crossref-arbiter-agent.ts` | (uses xref session) | High-level |

"High-level" agents use only `createSession()` and `provider.prompt()`.
"Low-level" agents additionally use `provider.session.promptAsync()`,
`provider.session.abort()`, `provider.session.delete()`, and
`provider.event.subscribe()` for broadcast relay and direct session lifecycle
management.

## Related documentation

- [Overview](./overview.md) -- How BaseAgent, Provider, and SessionTracker fit
  together
- [Provider Contract](./provider-contract.md) -- The interface that
  `this.provider` satisfies
- [Session Lifecycle and Tracker](./session-tracker.md) -- How session
  completion is detected
- [Authentication Overview](../authentication/overview.md) -- Full auth
  lifecycle and credential management
- [Authentication Troubleshooting](../authentication/troubleshooting.md) --
  `AuthExpiredError` details and detection heuristics
- [Per-Agent Permission Matrix](../providers/permission-matrix.md) -- What
  each agent name grants access to
- [Organization Agent](../inter-agent-communication/organization-agent.md) --
  Low-level agent that uses direct session control
- [Index Agent](../post-processing/index-agent.md) -- Post-processing agent
  that extends BaseAgent
- [CLI Pipeline Troubleshooting](../cli-and-pipeline/troubleshooting.md) --
  How `AuthExpiredError` propagates through the pipeline
