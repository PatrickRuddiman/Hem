# Integration Reference

This page documents the external dependencies and platform APIs used by Hem's
authentication system. Each integration includes its role, how Hem uses it, and
behavioral details relevant to understanding or debugging the auth subsystem.

## OpenCode SDK (`@opencode-ai/sdk`)

The OpenCode SDK is the backbone for provider management, credential storage,
OAuth flows, and model enumeration. Hem imports it as an npm dependency and
manages the server lifecycle internally -- users do not install OpenCode
separately.

### Question: What is the shape of `client.config.providers()`?

The SDK client is typed as `any` throughout `src/auth.ts` because the SDK's
TypeScript types are unstable across versions. The actual runtime shape observed
from `client.config.providers()` is:

```typescript
{
  data: {
    providers: Array<{
      id: string;           // e.g., "anthropic", "openai", "github-copilot"
      name: string;         // e.g., "Anthropic", "OpenAI"
      key?: string;         // Non-empty if credentials are present
      source?: string;      // "env" | "api" | "config" | "custom"
      models?: Record<string, { name?: string }>;  // Available models map
    }>
  }
}
```

The `data.providers` array contains all registered providers regardless of
whether they have credentials. Hem filters to connected providers by checking for
a non-empty `key` field or a `source` of `"custom"`, `"api"`, or `"config"`.

### Question: Why is the SDK client typed as `any`?

The SDK client is typed as `any` in all function signatures
(`src/auth.ts:394`, `src/auth.ts:461`, `src/auth.ts:663`, `src/auth.ts:729`,
etc.) because the OpenCode SDK does not publish stable TypeScript declarations.
The SDK's API surface has changed across versions, and using `any` prevents type
errors when the SDK updates without requiring Hem to pin an exact SDK version.

This is a pragmatic trade-off: type safety is sacrificed at the SDK boundary in
exchange for forward compatibility. All SDK interactions are concentrated in
`src/auth.ts` (and `src/orchestrator.ts` for server lifecycle), making it
straightforward to audit the actual API surface being used.

### SDK API surface used by auth

| Method | Purpose | Called from |
|---|---|---|
| `client.config.providers()` | List all providers with credentials and models | `detectAuthState`, `validateStoredModel`, `handleApiKeyFlow`, `handleOAuthFlow`, `handleAuthList`, `handleAuthLogout`, `listProviderModels` |
| `client.auth.set({ path: { id }, body: { type, key } })` | Inject API key credentials | `injectApiKey`, `handleApiKeyFlow` |
| `client.auth.remove({ path: { id } })` | Remove provider credentials | `handleAuthLogout` |
| `client.provider.oauth.authorize({ path: { id } })` | Initiate OAuth flow (returns URL + wait function) | `handleOAuthFlow` |
| `client.provider.list()` | List providers with default model map | `resolveActualModel` |

## Ink (`ink` + `react`)

Hem uses [Ink](https://github.com/vadimdemedes/ink) (React for CLIs) to render
interactive auth prompts in the terminal. Ink uses Yoga (a Flexbox layout engine)
to position elements and provides hooks like `useInput` for keyboard handling and
`useStdout` for terminal dimension detection.

### Auth-specific Ink components

| Component | File | Purpose |
|---|---|---|
| `AuthPrompt` | `src/progress.tsx:81-127` | First-run 4-option select menu (OAuth, API key, free, exit) |
| `ApiKeyInput` | `src/progress.tsx:149-237` | Two-phase flow: provider select then masked key entry |
| `OAuthProviderSelect` | `src/progress.tsx:260-307` | Provider selection for OAuth login |
| `OAuthWaiting` | `src/progress.tsx:322-348` | Spinner + URL display while awaiting OAuth callback |
| `FreeModelPicker` | `src/progress.tsx:385-458` | Free model list with retention annotations and warnings |
| `ConfigPrompt` | `src/progress.tsx:490-581` | Scrollable viewport provider/model selector for `hem config` |

All interactive components use the same navigation pattern: arrow keys to move
selection, Enter to confirm. The `useInput` hook captures keypresses without
requiring raw mode configuration.

### `renderAndWait` helper

The `renderAndWait<T>()` function (`src/auth.ts:880-894`) wraps Ink's `render()`
in a Promise pattern. It accepts a function that receives a `resolve` callback
and returns a React element. The component calls the callback when the user makes
a selection, which resolves the Promise and unmounts the Ink instance. This
bridges Ink's React rendering model with async/await control flow.

### Question: How does Ink handle non-TTY environments?

Ink requires a TTY for interactive rendering. The `renderDashboard()` function
in `src/progress.tsx:1302-1337` checks `process.stdout.isTTY` and falls back to
`LogDashboard` (a class that emits structured log messages) when running in a
non-TTY environment (CI pipelines, piped output).

However, the auth prompt components (`AuthPrompt`, `ApiKeyInput`, etc.) do not
have this fallback -- they always use Ink's `render()`. If `hem auth login` is
run in a non-TTY environment, Ink will still attempt to render but keyboard input
will not work. The `--model` and `--api-key` CLI flags provide a non-interactive
alternative for CI environments.

See also
[Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) for the
full TTY detection and fallback behavior during the generation pipeline.

## GitHub environment variables

### Question: Which GitHub environment variables does Hem detect?

Hem checks three environment variables for GitHub Copilot credentials in
`detectAuthState()` (`src/auth.ts:754-768`):

| Variable | Precedence | Source |
|---|---|---|
| `COPILOT_GITHUB_TOKEN` | 1 (highest) | Set by GitHub Copilot extensions and agents |
| `GH_TOKEN` | 2 | GitHub CLI (`gh`) authentication token |
| `GITHUB_TOKEN` | 3 (lowest) | GitHub Actions workflow token |

The variables are checked with logical OR (`||`), so the first truthy value wins.
If any of these variables is set AND no `github-copilot` provider was already
detected by the SDK, a `github-copilot` provider is added to the connected
providers list with `authMethod: "env-var"`.

`COPILOT_GITHUB_TOKEN` is not documented in the GitHub CLI documentation -- it is
a Copilot-specific variable used by GitHub Copilot extensions. `GH_TOKEN` and
`GITHUB_TOKEN` are documented in the
[GitHub CLI manual](https://cli.github.com/manual/gh_help_environment) with
`GH_TOKEN` taking precedence over `GITHUB_TOKEN` for the `gh` CLI itself.

## Node.js `fetch`

The Zen catalog is accessed using the global `fetch` API available in Node.js
20+. No external HTTP library (like `axios` or `node-fetch`) is used. The
[`fetchFreeModels()`](./free-model-catalog.md) function accepts a `fetchFn` parameter (defaulting to
`globalThis.fetch`) to allow test injection of mock responses.

Network errors are caught and wrapped in `ZenCatalogError`. Non-200 responses
also throw `ZenCatalogError`. JSON parse failures on the response body throw
`ZenCatalogError` with the parse error as the `cause`.

See `src/auth.ts:274-363`.

## Node.js `fs/promises`

The auth system uses `fs/promises` for all file I/O:

| Function | Usage |
|---|---|
| `mkdir(dir, { recursive: true })` | Create config directories idempotently |
| `readFile(path, "utf-8")` | Read preferences, project config, and cache |
| `writeFile(path, content, "utf-8")` | Write preferences, project config, and cache |

All reads are wrapped in try/catch blocks that return `null` on failure (missing
file or malformed JSON). Writes use 2-space indented JSON with a trailing
newline for human readability.

## Node.js `os`

The `os.homedir()` function is used to construct the [preferences directory](./preferences-and-config.md)
path (`~/.config/hem/`). See `src/auth.ts:7-8, 31`.

## Related documentation

- [Authentication Overview](./overview.md) -- how these integrations are used in
  the auth flow
- [Troubleshooting](./troubleshooting.md) -- error handling for SDK and network
  failures
- [Free Model Catalog](./free-model-catalog.md) -- the Zen catalog integration
  that uses `fetch` and caching documented on this page
- [Model Resolution](./model-resolution.md) -- how provider and model selection
  uses the SDK's `client.config.providers()` and `client.provider.list()` APIs
- [Preferences and Configuration](./preferences-and-config.md) -- the `fs/promises`
  I/O patterns for reading and writing configuration files
- [Terminal UI Integration Reference](../terminal-ui-and-progress/integration-reference.md) --
  Ink and React usage in the pipeline dashboard
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- where auth server
  startup and credential injection occur in the pipeline sequence
- [Agent Base Class](../agent-base-and-lifecycle/overview.md) -- how
  `AuthExpiredError` from the auth system propagates through the agent layer
