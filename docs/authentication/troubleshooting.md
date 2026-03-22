# Troubleshooting

This page documents the error classes, detection heuristics, and debugging
strategies for Hem's authentication system. It covers the three custom error
types, the auth expiry detection mechanism, and the distinction between auth
errors and pipeline failures.

## Error classes

Hem defines three custom error classes for authentication failures. Each carries
structured metadata that allows callers to present actionable error messages.

### `ZenCatalogError`

Thrown when the OpenCode model catalog at `https://opencode.ai/zen/v1/models`
cannot be reached or returns invalid data.

| Property | Value |
|---|---|
| `name` | `"ZenCatalogError"` |
| `message` | `"Could not reach Opencode model catalog.\n  Check your internet connection, or log in with an existing provider:\n  npx hem auth login\n"` |
| `cause` | The underlying error (network error, JSON parse error), or `undefined` |

**Triggers:**
- Network error during `fetch()` (DNS failure, connection refused, timeout).
- Non-200 HTTP status code from the catalog endpoint.
- JSON parse failure on the response body.

**Resolution:** Check internet connectivity. If the catalog is temporarily
unavailable, use `hem auth login` to authenticate with a paid provider instead.
Alternatively, delete the cache file (`~/.config/hem/model-catalog-cache.json`)
and retry if you suspect a corrupted cache.

See `src/auth.ts:201-209`.

### `AuthExpiredError`

Thrown when authentication credentials have expired or been revoked during a
pipeline run. This is the **only error that causes immediate pipeline abort** --
all other errors are handled with retry or graceful degradation.

| Property | Value |
|---|---|
| `name` | `"AuthExpiredError"` |
| `message` | `"Authentication expired for {providerName}.\n  Run \`npx hem auth login\` to re-authenticate.\n"` |
| `providerName` | The provider whose credentials expired (e.g., `"anthropic"`) |
| `cause` | The underlying error, or `undefined` |

**Triggers:** Detected by `isAuthExpired()` heuristic (see below) during any
agent session creation, prompt delivery, status polling, or message reading.

**Resolution:** Run `npx hem auth login` to re-authenticate. If using an API
key, verify it has not been revoked or expired at the provider's dashboard.

See `src/auth.ts:516-530`.

### `InvalidApiKeyError`

Thrown when an API key is specifically rejected by the provider, as opposed to a
general auth expiry (e.g., OAuth token expired).

| Property | Value |
|---|---|
| `name` | `"InvalidApiKeyError"` |
| `message` | `"Authentication failed for provider \"{providerID}\".\n  Please verify your API key is correct and has not expired.\n"` |
| `providerID` | The provider that rejected the key (e.g., `"anthropic"`) |
| `cause` | The underlying error, or `undefined` |

**Resolution:** Verify the API key at the provider's dashboard. Common causes:
key was rotated, account was suspended, or the key was pasted with
leading/trailing whitespace.

See `src/auth.ts:633-645`.

## Auth expiry detection

### Question: How does Hem distinguish auth errors from pipeline failures?

The `isAuthExpired()` function (`src/auth.ts:548-607`) uses heuristic pattern
matching to determine whether an error indicates expired or invalid
authentication. It checks multiple error shapes to accommodate different
provider APIs and SDK wrappers:

**Numeric status checks:**
- `error.status === 401` or `error.status === 403` (fetch-style responses)
- `error.statusCode === 401` or `error.statusCode === 403` (Node.js HTTP errors)

**String code checks:**
- `error.code` matching: `"unauthorized"`, `"forbidden"`,
  `"authentication_error"`, `"invalid_api_key"`, `"expired_token"`

**Message substring checks:**
- `error.message` containing (case-insensitive): `"401"`, `"403"`,
  `"unauthorized"`, `"forbidden"`, `"authentication"`, `"expired"`
- `error.message` matching regex: `/invalid\s*(api[_\s-]?)?key/i`

**Primitive error handling:**
- Non-object errors (strings, numbers) are converted to strings and checked for
  the same keywords.

The function returns `true` if ANY of these checks match, `false` otherwise. It
returns `false` for `null` and `undefined` errors.

This heuristic-based approach has a known limitation: false positives are possible
if a non-auth error happens to contain words like "unauthorized" or "forbidden"
in its message. In practice this is rare because LLM provider APIs use these
terms specifically for authentication failures.

### Error propagation path

```mermaid
stateDiagram-v2
    [*] --> SessionCreation: Agent starts
    SessionCreation --> PromptDelivery: Session created
    PromptDelivery --> StatusPolling: Prompt sent
    StatusPolling --> MessageReading: Session active
    MessageReading --> Completed: Success

    SessionCreation --> AuthCheck: Error thrown
    PromptDelivery --> AuthCheck: Error thrown
    StatusPolling --> AuthCheck: Error thrown
    MessageReading --> AuthCheck: Error thrown

    AuthCheck --> PipelineAbort: isAuthExpired() = true
    AuthCheck --> RetryOrDegrade: isAuthExpired() = false

    RetryOrDegrade --> SessionCreation: Retry (max 1)
    RetryOrDegrade --> PartialFailure: No retries left

    PipelineAbort --> [*]: Exit code 2

    note right of AuthCheck: Checked at every\nerror boundary in\nBaseAgent and\nSessionTracker
```

When `isAuthExpired()` returns `true`, the error is wrapped in an
`AuthExpiredError` and propagated up through the orchestrator. The
[`BaseAgent`](../agent-base-and-lifecycle/overview.md) class and
[`SessionTracker`](../exploration-and-documentation/session-management.md) both
check `isAuthExpired()` at every error boundary. The pipeline
catches `AuthExpiredError` specifically and aborts immediately -- no retries, no
graceful degradation, no fallback to other providers. This is intentional: if
credentials are expired, continuing would waste time and produce confusing
failures.

When `isAuthExpired()` returns `false`, normal error handling applies: the
operation is retried once, and if it fails again, the group is marked as failed
but the pipeline continues with remaining groups.

## Stored model validation

The `validateStoredModel()` function (`src/auth.ts:394-453`) checks whether a
previously stored model selection is still valid. Invalid models produce the
`INVALID_MODEL_WARNING`:

```
Model "{providerID}/{modelID}" is no longer available.
  Run `npx hem` without --model to select a new model.
```

Validation passes (returns `true`) when:
- No model is stored (`prefs.model` is falsy).
- The model ID is `"default"` (always valid).
- The provider exists in the SDK and either has no models map or the model is in
  the map.
- For the `"opencode"` meta-provider with an encoded sub-provider, the
  sub-provider exists and contains the sub-model.

Validation fails (returns `false`) when:
- The provider ID does not match any provider in the SDK.
- The provider has a non-empty models map and the model ID is not in it.

## Common issues and resolutions

### "No LLM provider configured"

The `AuthPrompt` message. Means `detectAuthState()` found no connected providers
and no stored preferences. Run `npx hem auth login` or `npx hem` to trigger the
interactive setup.

### "Could not reach Opencode model catalog"

`ZenCatalogError`. The Zen catalog at `https://opencode.ai/zen/v1/models` is
unreachable. Check internet connectivity. If the service is down, use
`hem auth login` to authenticate with a paid provider.

### "Authentication expired for {providerName}"

`AuthExpiredError`. Credentials have expired mid-run. Re-authenticate with
`npx hem auth login`. If using OAuth, the token may have expired due to
inactivity.

### "Authentication failed for provider {providerID}"

`InvalidApiKeyError`. The API key was rejected. Verify the key at the provider's
dashboard. Check for typos, expiry, or account suspension.

### "Model {providerID}/{modelID} is no longer available"

`INVALID_MODEL_WARNING`. The stored model was removed or the provider
disconnected. Run `npx hem` without `--model` to re-select, or run
`npx hem auth login` to reconfigure.

### "Invalid model format"

The `--model` flag value does not contain a `/` separator. Use the format
`provider/model-name` (e.g., `anthropic/claude-sonnet-4`).

### No interactive prompt in CI

Auth prompt components require a TTY. In CI environments, use `--model` and
`--api-key` flags for non-interactive authentication:

```bash
npx hem --model anthropic/claude-sonnet-4 --api-key "$ANTHROPIC_API_KEY"
```

## Related documentation

- [Authentication Overview](./overview.md) -- the full auth flow where these
  errors can occur
- [Integration Reference](./integration-reference.md) -- SDK and network
  dependencies that produce these errors
- [Free Model Catalog](./free-model-catalog.md) -- `ZenCatalogError` origin and
  catalog caching behavior
- [Model Resolution](./model-resolution.md) -- how stored model validation fits
  into the resolution precedence chain
- [Session Management](../exploration-and-documentation/session-management.md) --
  `AuthExpiredError` propagation through the session tracking system
- [Agent Base Class](../agent-base-and-lifecycle/overview.md) -- `BaseAgent`
  auth-error wrapping at session creation boundaries
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- where auth
  detection and first-run flow execute in the pipeline sequence
- [Provider Troubleshooting](../providers/troubleshooting.md) -- diagnosing
  provider startup and session errors that may surface as auth failures
- [CLI Overview](../cli-and-pipeline/overview.md) -- CLI commands and option
  context for auth-related flags (`--model`, `--api-key`, `hem auth`)
- [Architecture Overview](../architecture.md) -- system-wide error handling
  strategy
