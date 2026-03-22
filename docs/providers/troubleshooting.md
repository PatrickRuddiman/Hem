# Provider Troubleshooting

## OpenCode Server Startup Failures

### Port Conflicts (`EADDRINUSE`)

**Symptom**: Hem fails to start with an error like:

```
Failed to start OpenCode server: listen EADDRINUSE: address already in use 127.0.0.1:<port>
  A process is already using this port. Kill stale OpenCode processes or restart your terminal.
  Run with --verbose for detailed logs.
```

**Cause**: A stale OpenCode server process from a previous run is still holding
a port. This commonly happens after Hem crashes without running cleanup, or when
running multiple Hem instances concurrently.

**Resolution**:

1. Find and kill stale OpenCode processes:
    ```
    ps aux | grep opencode
    kill <pid>
    ```

2. If the problem persists, restart your terminal session to clear any zombie
   processes.

3. The provider retries port acquisition up to 3 times automatically
   (`src/server-utils.ts:134-152`). If all 3 attempts fail, the issue is
   persistent and requires manual process cleanup.

### Node.js Version Incompatibility

**Symptom**: Cryptic errors during server startup, potentially related to
missing APIs.

**Cause**: The OpenCode SDK requires Node.js 20+. Earlier versions may lack
APIs used by the SDK (e.g., native `fetch`, `AbortController`).

**Resolution**: Verify your Node.js version:
```
node --version  # Must be 20.x or later
```

**Diagnostic**: The error message at `src/providers/opencode.ts:353` specifically
suggests Node.js version issues: "This may be a Node.js version issue (requires
20+) or a network problem."

### Empty Destination Path

**Symptom**: Error at initialization:
```
destinationPath must be a non-empty string. Provide a valid directory path for generated documentation.
```

**Cause**: `ProviderConfig.destinationPath` was empty or blank.

**Resolution**: Ensure the destination directory is specified via CLI arguments or
defaults before provider creation.

## Copilot Authentication Failures

### No Token Found

**Symptom**: Error during Copilot client startup:
```
Failed to start Copilot client: <error>
  Ensure the Copilot CLI is installed and authenticated.
  Run `gh auth login` or set the COPILOT_GITHUB_TOKEN environment variable.
  Run with --verbose for detailed logs.
```

**Cause**: None of the expected environment variables are set
(`COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`), and the Copilot CLI is
not authenticated.

**Resolution**:

1. **Set an environment variable** (any of the three):
    ```
    export COPILOT_GITHUB_TOKEN=<your-token>
    ```

2. **Or authenticate via GitHub CLI**:
    ```
    gh auth login
    ```

**Token precedence**: When multiple variables are set, the provider checks them
in this order (`src/providers/copilot.ts:134`):
1. `COPILOT_GITHUB_TOKEN` (highest priority)
2. `GH_TOKEN`
3. `GITHUB_TOKEN` (lowest priority)

Run with `--verbose` to see which token source was detected.

### Token Expiry Mid-Pipeline

**Symptom**: Sessions start failing with authentication errors after running
successfully for some time.

**Cause**: The token or auth session expired during a long-running pipeline.
Neither provider implements explicit timeout logic at the provider layer.
Session-level timeouts are defined in `src/session.ts`:
- `MAX_PROMPT_TIMEOUT_MS`: 30 minutes (hard ceiling)
- `EXPLORATION_TIMEOUT_MS`: 5 minutes
- `DOCUMENTATION_TIMEOUT_MS`: 10 minutes

**Resolution**: Auth errors are detected by `isAuthExpired()` in `src/auth.ts`,
which pattern-matches on error codes, status fields, and message strings (see
[Authentication Troubleshooting](../authentication/troubleshooting.md) for the
full pattern list). When
detected, `AuthExpiredError` is thrown and propagates to the pipeline, which
surfaces it to the user.

To prevent mid-pipeline expiry:
- Use long-lived API keys rather than short-lived OAuth tokens.
- For OAuth tokens, ensure the token lifetime exceeds the expected pipeline
  duration (typically 15-60 minutes for large projects).

## Session Errors and Hangs

### Session Error During Prompt

**Symptom**: A `prompt()` call throws:
```
OpenCode session error: <error details>
```
or:
```
Copilot session error: <error details>
```

**Cause**: The LLM session encountered an error. Common causes include:
- Rate limiting by the LLM provider
- Context window exceeded
- Model unavailable or deployment issues
- Network connectivity problems

**Resolution**:
1. Run with `--verbose` to see detailed session diagnostics.
2. Check the LLM provider's status page for outages.
3. If rate-limited, reduce concurrency via the `--concurrency` flag.

### Session Hangs (No Response)

**Symptom**: A prompt appears to hang indefinitely with no error.

**Cause**: Neither provider implements explicit timeout logic at the provider
layer. The `SessionTracker` in `src/session.ts:138+` handles deadlines (see
[Session Management](../exploration-and-documentation/session-management.md) for
full details):
- Exploration sessions timeout after 5 minutes.
- Documentation sessions timeout after 10 minutes.
- All sessions have a hard ceiling of 30 minutes.

If a session exceeds its deadline, the tracker resolves with `"timeout"` and
the caller handles recovery.

**Resolution**:
1. Check if the LLM provider is experiencing high latency.
2. Verify network connectivity to the LLM service.
3. For OpenCode, check if the local server process is still running:
    ```
    ps aux | grep opencode
    ```

### OpenCode Provider Not Initialized

**Symptom**: Operations throw:
```
OpenCodeProvider not initialized. Call initialize() first.
```

**Cause**: The provider was used before `initialize()` completed, or after
`cleanup()` was called.

**Resolution**: Always use the static `create()` factory method, which handles
initialization:
```ts
const provider = await OpenCodeProvider.create(config);
// Provider is ready to use
```

Never reuse a provider instance after calling `cleanup()`.

## MCP Tool Issues

### Broadcast Tool Not Available

**Symptom**: Agents cannot find the `broadcast` tool, or broadcast messages
are not being relayed.

**Possible causes**:
1. The `broadcast-mcp.js` compiled script is missing from the expected location.
2. The MCP server process failed to start (check stderr for
   `[hem-broadcast] Fatal:` messages).
3. The SSE event stream is not being monitored (see SSE debugging below).

**Resolution**:
1. Verify the compiled broadcast MCP script exists:
    ```
    ls dist/broadcast-mcp.js
    ```
2. Ensure `npm run build` has been run after any changes.
3. Run with `--verbose` to see MCP server startup logs.

### Search Tool Not Available

**Symptom**: Writing agents cannot access the `hem-search` documentation search
tool.

**Cause**: The `hem-search` MCP tool is only registered when
`ProviderConfig.searchDbPath` is set (`src/providers/opencode.ts:292-298`). If
the search index was not built, or if using the Copilot provider (which does not
register `hem-search`), the tool is unavailable.

**Resolution**:
1. Ensure the search index has been built before the documentation phase.
2. Check that `searchDbPath` is passed in `ProviderConfig`.
3. Note: `hem-search` is currently **only available with the OpenCode provider**.

## SSE Event Debugging

### Events Not Being Received

**Symptom**: OrganizationAgent or CrossRefAgent does not detect broadcast
messages from workers.

**Diagnostic steps**:

1. **OpenCode provider**: The SSE stream comes from the SDK's `GET /event`
   endpoint. Use `--verbose` to confirm the subscription was established.

2. **Copilot provider**: Events flow through the custom emitter. Check:
    - The `onPreToolUse` hook is detecting the broadcast tool call (look for
      `toolName === "broadcast"` matching).
    - The `_eventHandlers` set has active subscribers.
    - The `_emit()` method is being called (add verbose logging if needed).

3. **Session ID filtering**: In the OpenCode provider, `isSessionEvent()` at
   `src/providers/opencode.ts:507-528` filters events by session ID. Events
   from other sessions are silently dropped. Verify the correct session ID is
   being used.

### SSE Generators Hanging on Cleanup

**Symptom**: The process hangs during shutdown, potentially with pending
async generators.

**Cause**: SSE generators were not properly terminated before provider cleanup.

**Resolution**: The Copilot provider's `cleanup()` explicitly terminates all
generators via `_sseCleanupHandlers`. For the OpenCode provider, ensure
`AbortController.abort()` is called for all active SSE subscriptions.

## Verbose Logging

Both providers support verbose logging via `ProviderConfig.verbose`. When set,
diagnostic messages are emitted for:

- Client/server startup and shutdown
- Session creation (with session ID and model hint)
- Prompt dispatch (with character count and agent name)
- Session idle/completion events
- Token source detection (Copilot provider)
- Cleanup progress (session count)

Enable verbose logging with the `--verbose` CLI flag. All provider log messages
are prefixed with `[copilot]` or appear in the OpenCode server's log output.

## Related documentation

- [Provider Abstraction Overview](./overview.md) -- Architecture and interface design
- [OpenCode Provider](./opencode-provider.md) -- Server lifecycle details
- [Copilot Provider](./copilot-provider.md) -- Client lifecycle details
- [SSE Events and Broadcast Relay](./sse-events.md) -- Event system details
- [Per-Agent Permission Matrix](./permission-matrix.md) -- Permission configuration
- [Authentication Overview](../authentication/overview.md) -- Auth flow and credential management
- [Authentication Troubleshooting](../authentication/troubleshooting.md) -- Auth error patterns and `AuthExpiredError` propagation
- [Session Management](../exploration-and-documentation/session-management.md) -- `SessionTracker` timeouts and `promptAndWait()` error handling
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- SSE relay and broadcast issues during parallel organization
- [Cross-Reference Message Protocol](../cross-references/message-protocol.md) -- SSE relay and broadcast issues during cross-reference phase
- [CLI Pipeline Troubleshooting](../cli-and-pipeline/troubleshooting.md) -- Pipeline-level error handling and exit codes
- [Search Index Module](../search-index/search-index-module.md) -- The `hem-search` MCP tool's database backend
