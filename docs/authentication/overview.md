# Authentication System

Hem handles LLM provider authentication end-to-end so users never need to
configure credentials outside the tool. The system supports three authentication
paths -- OAuth browser login, manual API key entry, and free models from the
OpenCode catalog -- unified behind a single interactive prompt on first run and
the `hem auth` subcommand family for ongoing management.

## Why authentication is built in

Documentation generation requires an LLM provider, and most LLM providers
require credentials. Rather than forcing users to configure environment variables
or edit config files before running Hem for the first time, the auth system
detects existing credentials at startup, offers an interactive setup flow when
none are found, and persists the choice for future runs. This zero-friction
onboarding means `npx hem` works immediately -- the first invocation walks the
user through setup, and every subsequent invocation reuses the stored selection.

## Authentication flow

The auth system follows a multi-path decision tree that runs at startup before
the generation pipeline begins. The flow starts by querying the OpenCode SDK for
connected providers, checking for GitHub Copilot environment variables, and
loading persisted preferences.

```mermaid
flowchart TD
    start["CLI entry"] --> detect["detectAuthState(client)"]
    detect --> querySDK["client.config.providers()"]
    querySDK --> filterCreds["Filter providers with credentials"]
    filterCreds --> checkEnv{"COPILOT_GITHUB_TOKEN\nor GH_TOKEN\nor GITHUB_TOKEN?"}
    checkEnv -->|yes| addCopilot["Add github-copilot provider"]
    checkEnv -->|no| loadPrefs
    addCopilot --> loadPrefs["loadPreferences()"]
    loadPrefs --> firstRun{"isFirstRun?\n(no prefs AND no creds)"}

    firstRun -->|yes| authPrompt["AuthPrompt\n(4-option menu)"]
    firstRun -->|no| checkModel{"--model flag\nprovided?"}

    authPrompt --> choiceOAuth["OAuth"]
    authPrompt --> choiceApiKey["API Key"]
    authPrompt --> choiceFree["Free Models"]
    authPrompt --> choiceExit["Exit"]

    choiceOAuth --> oauthSelect["OAuthProviderSelect"]
    oauthSelect --> oauthInit["client.provider.oauth.authorize()"]
    oauthInit --> oauthWait["OAuthWaiting\n(browser callback)"]
    oauthWait --> savePrefs["savePreferences()"]

    choiceApiKey --> apiKeyInput["ApiKeyInput\n(provider select → key entry)"]
    apiKeyInput --> injectKey["client.auth.set()"]
    injectKey --> savePrefs

    choiceFree --> fetchModels["fetchFreeModels()\nfrom Zen catalog"]
    fetchModels --> freeModelPicker["FreeModelPicker\n(with retention annotations)"]
    freeModelPicker --> savePrefs

    choiceExit --> abort["Exit process"]

    savePrefs --> pipeline["Start generation pipeline"]

    checkModel -->|yes| injectDirect["injectApiKey()\nor use stored creds"]
    checkModel -->|no| validateStored["validateStoredModel()"]
    validateStored --> pipeline
    injectDirect --> pipeline
```

### Question: What OAuth providers are available and how does the browser callback work?

OAuth providers are not hardcoded. The system queries `client.config.providers()`
at runtime to discover available providers, maps them to `OAuthProviderOption`
objects (id + display name), and presents them in the `OAuthProviderSelect`
component. When the user selects a provider, the SDK's
`client.provider.oauth.authorize()` endpoint is called, which returns an object
containing a `url` field (the browser authorization URL) and optionally a `wait`
function.

If a URL is returned, Hem renders the `OAuthWaiting` component showing a spinner
and the URL (for manual copy if the browser does not open automatically). If the
SDK provides a `wait()` function, Hem awaits it for the callback to complete. If
no `wait()` is provided, the flow assumes the SDK handled the callback
internally. The callback mechanics are delegated entirely to the OpenCode SDK --
Hem does not implement a local HTTP callback server.

See `src/auth.ts:963-1035` for the OAuth flow implementation and
`src/progress.tsx:260-348` for the UI components.

## Auth subcommands

Hem exposes three subcommands under `hem auth`:

### `hem auth login`

Runs the same interactive prompt as the first-run flow (`runAuthPrompt`). The
user picks an auth method, authenticates, and preferences are saved. No
documentation generation follows. This allows re-authentication without
triggering a full pipeline run.

See `src/auth.ts:1172-1182`.

### `hem auth list`

Queries `client.config.providers()` and displays connected providers with their
auth method in a formatted table:

```
  Connected providers:
    ✓ anthropic    Anthropic (OAuth)
    ✓ opencode     Opencode API Key

  Default model: anthropic/claude-sonnet-4
```

Also loads preferences to show the currently selected default model.

See `src/auth.ts:1228-1287`.

### `hem auth logout`

Removes credentials for a specific provider (when a target is given) or all
connected providers (when no target is specified).

### Question: What does `hem auth logout` remove?

When called with a target provider ID (e.g., `hem auth logout anthropic`), it
calls `client.auth.remove({ path: { id: target } })` to remove credentials for
that single provider. When called without a target, it iterates over all
connected providers (those with a `key` field or an `api`/`config`/`custom`
source) and removes each one sequentially.

Logout removes **SDK-level credentials only** -- it does not delete environment
variables, preferences files, or project config files. After logout, the
provider will no longer appear in `hem auth list` output, but
`~/.config/hem/preferences.json` retains the stored model selection. On the next
run, `validateStoredModel()` will detect that the provider is no longer
connected and prompt re-authentication.

See `src/auth.ts:1302-1333`.

## Auth detection at startup

The `detectAuthState()` function (`src/auth.ts:729-787`) produces a complete
`AuthState` object by:

1. Querying `client.config.providers()` for SDK-known providers with credentials.
2. Filtering to providers that have a non-empty `key` field or a `source` of
   `"custom"`, `"api"`, or `"config"`.
3. Checking `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, and `GITHUB_TOKEN` environment
   variables (in that order) to detect GitHub Copilot credentials not visible to
   the SDK. These same environment variables are checked by the
   [Copilot Provider](../providers/copilot-provider.md) during initialization.
4. Loading user preferences from `~/.config/hem/preferences.json`.
5. Setting `isFirstRun = true` only when both preferences are `null` AND no
   credentials are detected.

The `AuthState` interface (`src/types.ts:9-18`) carries:

| Field | Type | Meaning |
|---|---|---|
| `hasCredentials` | `boolean` | At least one provider has active credentials |
| `connectedProviders` | `ConnectedProvider[]` | Providers with credentials and their auth methods |
| `activeModel` | `ModelSelection \| undefined` | Resolved from preferences |
| `isFirstRun` | `boolean` | No preferences AND no credentials |

## Source-to-auth-method mapping

The SDK reports a `source` field for each provider indicating how credentials
were supplied. Hem maps these to the `ConnectedProvider.authMethod` union:

| SDK source | Hem authMethod | Meaning |
|---|---|---|
| `"api"` | `"api-key"` | Injected via `client.auth.set()` |
| `"config"` | `"api-key"` | Set in opencode.json config |
| `"env"` | `"env-var"` | Environment variable (e.g., `ANTHROPIC_API_KEY`) |
| `"custom"` | `"oauth"` | Custom provider configuration (OAuth) |

See `src/auth.ts:698-712` for the `mapSourceToAuthMethod()` function.

## Related documentation

- [Model Resolution](./model-resolution.md) -- how the active model is resolved
  from CLI flags, project config, preferences, and provider defaults
- [Preferences and Configuration](./preferences-and-config.md) -- persistence
  layer for user preferences and project-local configuration
- [Free Model Catalog](./free-model-catalog.md) -- Zen catalog API, cache
  behavior, and data retention classification
- [Integration Reference](./integration-reference.md) -- OpenCode SDK, Ink,
  GitHub environment variables, and Node.js fetch
- [Troubleshooting](./troubleshooting.md) -- error classes, auth expiry
  detection, and debugging guide
- [Architecture Overview](../architecture.md) -- system-wide architecture
  including the auth-to-pipeline transition
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) --
  Ink components used by the auth prompt UI
- [CLI Troubleshooting](../cli-and-pipeline/troubleshooting.md) -- exit code 2
  triggers for auth failures, `AuthExpiredError` propagation path, and
  `--api-key` validation
- [Session Tracker](../agent-base-and-lifecycle/session-tracker.md) -- how
  `AuthExpiredError` is detected during session polling and propagated to the
  pipeline
- [Provider Troubleshooting](../providers/troubleshooting.md) -- provider-related
  auth troubleshooting including credential validation failures and provider
  connection errors
- [CLI and Pipeline Overview](../cli-and-pipeline/overview.md) -- CLI auth
  integration context, how authentication feeds into the pipeline entry point
