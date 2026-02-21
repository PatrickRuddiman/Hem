# Authentication & User Preferences

Hem's authentication system provides zero-friction onboarding so users can start
generating documentation immediately, whether they bring their own API keys, log
in via OAuth, or use free models from the OpenCode Zen catalog.

## Why this system exists

Documentation generation requires access to an LLM provider. Different users
have different constraints: some have enterprise API keys, others prefer OAuth
for convenience, and many want to try Hem without any account at all. The auth
layer abstracts these differences behind a single `ModelSelection` value that
the rest of the pipeline consumes, while persisting the choice locally so
subsequent runs skip the prompt entirely.

## What this group contains

| Module | Purpose |
|---|---|
| [`src/auth.ts`](../../src/auth.ts) | Credential detection, first-run onboarding, Zen catalog integration, preference I/O, and `hem auth` subcommands |
| [`src/progress.tsx`](../../src/progress.tsx) | Ink-based terminal UI: interactive auth prompts, real-time pipeline dashboard, and non-TTY fallback |
| [`src/types.ts`](../../src/types.ts) | Shared type hierarchy consumed by auth, progress, and the rest of the pipeline |

## How the pieces connect

The auth module detects whether credentials exist at startup and, if not,
renders interactive prompts via the progress module's Ink components. Once a
model is selected, the result is persisted through the preferences store and
threaded into the pipeline as a `ModelSelection`. The progress module then takes
over to display real-time pipeline status using the same `ProgressState` shape
defined in the types module.

```mermaid
sequenceDiagram
    participant CLI as CLI Entry (index.ts)
    participant Auth as auth.ts
    participant SDK as OpenCode SDK
    participant Zen as Zen Catalog
    participant Prefs as ~/.config/hem/preferences.json
    participant UI as progress.tsx

    CLI->>Auth: detectAuthState(client)
    Auth->>SDK: client.config.providers()
    SDK-->>Auth: connected providers
    Auth->>Prefs: loadPreferences()
    Prefs-->>Auth: UserPreferences | null
    Auth-->>CLI: AuthState {isFirstRun, hasCredentials, ...}

    alt First run (no prefs, no credentials)
        CLI->>Auth: handleFirstRun(client)
        Auth->>UI: render AuthPrompt
        UI-->>Auth: user choice (oauth | api-key | free | exit)
        alt OAuth
            Auth->>SDK: client.provider.oauth.authorize()
            SDK-->>Auth: OAuth URL + wait callback
            Auth->>UI: render OAuthWaiting
            SDK-->>Auth: OAuth complete
        else API Key
            Auth->>UI: render ApiKeyInput
            UI-->>Auth: providerId + key
            Auth->>SDK: client.auth.set({path, body})
        else Free Models
            Auth->>Zen: fetch https://opencode.ai/zen/v1/models
            Zen-->>Auth: model list (JSON)
            Auth->>UI: render FreeModelPicker
            UI-->>Auth: selected FreeModelInfo
        end
        Auth->>Prefs: savePreferences(model, terms, timestamp)
        Auth-->>CLI: ModelSelection
    else Returning user
        CLI->>Auth: validateStoredModel(client, prefs)
        Auth->>SDK: client.config.providers()
        SDK-->>Auth: provider list with models map
        Auth-->>CLI: valid (true) or invalid (false)
    end
```

## Authentication methods

Hem supports three authentication methods, each mapping to a different
`ConnectedProvider.authMethod` value:

| Method | authMethod value | How it works |
|---|---|---|
| **OAuth** | `"oauth"` | Opens the user's browser via the OpenCode SDK's `provider.oauth.authorize()`. The SDK handles the redirect callback. Mapped from SDK source `"custom"`. |
| **API Key** | `"api-key"` | User pastes a key in the terminal. Injected via `client.auth.set()`. Mapped from SDK sources `"api"` and `"config"`. |
| **Environment Variable** | `"env-var"` | User exports a provider-specific variable (e.g., `ANTHROPIC_API_KEY`). Detected automatically. Mapped from SDK source `"env"` and the default fallback. |

The mapping is performed by `mapSourceToAuthMethod()` in
[`src/auth.ts:527-541`](../../src/auth.ts).

## Pipeline phases displayed in the dashboard

The terminal dashboard tracks eight sequential pipeline phases:

1. **discovery** -- File scanning and binary detection
2. **grouping** -- Organizing files into feature/layer groups
3. **exploration** -- LLM-driven question discovery per group
4. **generation** -- Parallel documentation writing sessions
5. **organization** -- Review and reorganization of output
6. **cross-references** -- Adding inter-document links
7. **architecture** -- Generating architecture overview
8. **indexing** -- Creating index and navigation files

These phases are defined in the `PIPELINE_PHASES` array at
[`src/progress.tsx:474-540`](../../src/progress.tsx) and ordered by
`PHASE_ORDER` at line 543.

## Related documentation

- [Authentication Deep Dive](./authentication.md) -- Detailed auth module reference
- [Terminal UI & Dashboard](./terminal-ui.md) -- Progress display architecture
- [Type Reference](./type-reference.md) -- Shared type definitions
- [Integrations](./integrations.md) -- OpenCode SDK, Zen catalog, Ink, preferences store
- [Auth Troubleshooting](../tsgs/auth-troubleshooting.md) -- Diagnosing credential failures
- [Zen Catalog Failures](../tsgs/zen-catalog-failures.md) -- Handling catalog connectivity issues
- [Terminal UI Issues](../tsgs/terminal-ui-issues.md) -- Non-TTY and rendering problems

## Cross-group dependencies

- **[Session Utilities](../exploration-and-documentation/session-infrastructure.md)** -- Shares the `types.ts` module
- **[Exploration & Documentation Generation](../exploration-and-documentation/overview.md)** -- Consumes `ExplorationFindings` type defined in `types.ts`
