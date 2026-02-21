# Authentication Module Deep Dive

The `src/auth.ts` module implements Hem's complete authentication lifecycle:
credential detection, first-run onboarding, free model discovery, stored model
validation, auth expiry detection, API key injection, and the `hem auth`
subcommands.

## How first-run detection works

The `detectAuthState()` function at
[`src/auth.ts:558-598`](../../src/auth.ts) determines whether this is a first
run by evaluating two conditions:

1. **No preferences file exists**: `loadPreferences()` returns `null` (file
   missing or unparseable JSON).
2. **No credentials detected**: `client.config.providers()` returns no providers
   with active keys or recognized sources (`"custom"`, `"api"`, `"config"`).

The `isFirstRun` flag is set to `true` only when *both* conditions are met
([`src/auth.ts:587`](../../src/auth.ts)). This means:

- A user with environment variables set (e.g., `ANTHROPIC_API_KEY`) but no
  preferences file will **not** see the first-run prompt -- their env-var
  credentials are detected automatically.
- A user with a preferences file but expired credentials will **not** see the
  first-run prompt -- they have been onboarded previously.

## First-run authentication flow

When `isFirstRun` is true, the CLI calls `handleFirstRun()` which delegates to
`runAuthPrompt()`. This renders the `AuthPrompt` component with four options:

```mermaid
flowchart TD
    A[handleFirstRun called] --> B[Render AuthPrompt]
    B --> C{User choice}
    C -->|oauth| D[handleOAuthFlow]
    C -->|api-key| E[handleApiKeyFlow]
    C -->|free| F[handleFreeModelSelection]
    C -->|exit| G[Return null]

    D --> D1[client.config.providers]
    D1 --> D2[Render OAuthProviderSelect]
    D2 --> D3[client.provider.oauth.authorize]
    D3 --> D4{SDK returns URL?}
    D4 -->|yes| D5[Render OAuthWaiting]
    D5 --> D6[oauthData.wait]
    D6 --> D7[Unmount waiting UI]
    D4 -->|no| D7
    D7 --> H[Return ModelSelection]

    E --> E1[client.config.providers]
    E1 --> E2[Render ApiKeyInput]
    E2 --> E3[User enters provider + key]
    E3 --> E4[client.auth.set]
    E4 --> H

    F --> F1[fetchFreeModels from Zen]
    F1 --> F2[Render FreeModelPicker]
    F2 --> F3[User selects model]
    F3 --> H

    H --> I[savePreferences]
    I --> J[Return ModelSelection to CLI]
```

### OAuth flow details

The OAuth flow in `handleOAuthFlow()` at
[`src/auth.ts:697-769`](../../src/auth.ts) works as follows:

1. Queries `client.config.providers()` for available OAuth providers.
2. Renders `OAuthProviderSelect` so the user picks a provider.
3. Calls `client.provider.oauth.authorize({ path: { id } })` on the OpenCode
   SDK. Per the [SDK Auth docs](https://opencode.ai/docs/sdk/#auth), this
   initiates an OAuth flow that opens the user's browser.
4. If the SDK response includes a `url` and a `wait()` callback, Hem renders the
   `OAuthWaiting` component (showing the URL) and awaits `oauthData.wait()`.
5. Once the callback resolves (browser auth complete), the waiting UI is
   unmounted and a `ModelSelection` with `modelID: "default"` is returned.

The SDK handles all OAuth callback URL registration and browser redirection
internally. Hem does not run its own HTTP server for callbacks.

### API key flow details

The API key flow in `handleApiKeyFlow()` at
[`src/auth.ts:641-679`](../../src/auth.ts):

1. Queries `client.config.providers()` for available provider IDs. Falls back to
   `["anthropic", "openai", "google"]` if the SDK returns no providers.
2. Renders `ApiKeyInput` for provider selection and key entry.
3. Injects the key via `client.auth.set({ path: { id: providerId }, body: { type: "api", key } })`.
4. Returns `ModelSelection` with `modelID: "default"`.

### API key format

The `injectApiKey()` function at [`src/auth.ts:492-511`](../../src/auth.ts)
expects the model string in `provider/model-name` format (e.g.,
`"anthropic/claude-sonnet-4"`). The provider ID is extracted as everything
before the first `/`. If the string contains no `/` or starts with `/`, an
error is thrown with guidance on the expected format.

### Free model flow details

The free model flow in `handleFreeModelSelection()` at
[`src/auth.ts:786-804`](../../src/auth.ts):

1. Calls `fetchFreeModels()` to query the Zen catalog.
2. Renders `FreeModelPicker` showing available models with data retention
   annotations.
3. Returns `ModelSelection` with `providerID: "opencode"` and the chosen model
   ID.

### Preference persistence after auth

After any successful authentication path, `runAuthPrompt()` at
[`src/auth.ts:826-864`](../../src/auth.ts) saves preferences:

```
{
  model: { providerID: "...", modelID: "..." },
  agreedToFreeModelTerms: true/false,  // true only when choice === "free"
  lastUsedAt: "2026-02-21T..."          // ISO 8601 timestamp
}
```

The `agreedToFreeModelTerms` flag is set at
[`src/auth.ts:856`](../../src/auth.ts) and tracks whether the user has
acknowledged data retention warnings for free models.

## Stored model validation

`validateStoredModel()` at [`src/auth.ts:286-324`](../../src/auth.ts) checks
whether a previously saved model is still available:

1. Calls `client.config.providers()` to get the current provider list.
2. Verifies the stored `providerID` exists in the provider list.
3. If `modelID` is `"default"`, validation always passes (defers to provider
   default).
4. If the provider has a `models` map with entries, checks that `modelID`
   exists in it.
5. If the provider has no `models` map (or it's empty), validation passes --
   the provider is assumed to support any model.

When validation fails, the caller should display the `INVALID_MODEL_WARNING`
message template at [`src/auth.ts:266-268`](../../src/auth.ts):

```
Model "{providerID}/{modelID}" is no longer available.
  Run `npx hem` without --model to select a new model.
```

## Auth expiry detection

`isAuthExpired()` at [`src/auth.ts:377-436`](../../src/auth.ts) inspects
errors from LLM provider APIs to determine if credentials have expired. It
checks multiple error formats because different providers return errors
differently:

| Check | What it matches | Example providers |
|---|---|---|
| `error.status === 401 or 403` | Fetch-style Response errors | OpenAI, Anthropic |
| `error.statusCode === 401 or 403` | Node.js HTTP errors | Custom integrations |
| `error.code` string matching | SDK/provider error codes | `"unauthorized"`, `"invalid_api_key"`, `"expired_token"` |
| `error.message` substring matching | Catch-all for varied formats | Any provider returning `"401"`, `"forbidden"`, `"expired"`, or `"invalid.*key"` in message text |

Non-object errors (strings, numbers) are also handled by converting to string
and checking for the same keywords.

When auth expiry is detected, an `AuthExpiredError` is thrown with the
`AUTH_EXPIRED_ERROR` message template suggesting `npx hem auth login`.

## Auth subcommands

### `hem auth login`

Calls `handleAuthLogin()` at [`src/auth.ts:906-916`](../../src/auth.ts), which
runs the same interactive flow as `handleFirstRun()`. This allows users to
re-authenticate or switch providers at any time.

### `hem auth list`

Calls `handleAuthList()` at [`src/auth.ts:962-1021`](../../src/auth.ts).
Output format:

```
  Connected providers:
    ✓ anthropic    Anthropic API Key
    ✓ opencode     OpenCode Zen (OAuth)

  Default model: anthropic/claude-sonnet-4
```

### `hem auth logout`

Calls `handleAuthLogout()` at [`src/auth.ts:1036-1067`](../../src/auth.ts).

**Important behavioral detail**: Logout removes credentials via
`client.auth.remove()` per provider but does **not** clear the preferences
file. This means:

- The stored model selection in `~/.config/hem/preferences.json` persists after
  logout.
- On the next run, `detectAuthState()` will find `preferences !== null` but
  `hasCredentials === false`, so `isFirstRun` will be `false`.
- The user will need to re-authenticate, but the pipeline won't treat them as a
  brand-new user.

If `target` is provided (e.g., `hem auth logout anthropic`), only that
provider's credentials are removed. Without a target, all connected providers
are removed.

## Data retention classification

The `classifyRetention()` function at
[`src/auth.ts:140-179`](../../src/auth.ts) examines a model's privacy metadata
to classify its data retention policy:

| Classification | Condition | UI indicator |
|---|---|---|
| `"zero-retention"` | `privacy["zero-retention"]`, `privacy["zero_retention"]`, or `privacy.zeroRetention` is truthy | Green checkmark: "Free · Zero data retention ✓" |
| `"may-train"` | The stringified privacy object contains "training" or "train" | Yellow warning: "Free · Data may be used for training ⚠" |
| `"unknown"` | Neither condition met | No color: "Free · Data retention unknown" |

Per the [OpenCode Zen privacy docs](https://opencode.ai/docs/zen/#privacy):

- **Paid models**: Hosted in the US with zero-retention policy. Providers do
  not use data for training.
- **Free models**: During their free period, data from Big Pickle, GLM 5 Free,
  Kimi K2.5 Free, and MiniMax M2.5 Free may be used to improve the model.
- **OpenAI APIs**: 30-day retention per OpenAI Data Policies.
- **Anthropic APIs**: 30-day retention per Anthropic Data Policies.

The classification drives both the UI display in `FreeModelPicker` and the
`agreedToFreeModelTerms` consent tracking in `UserPreferences`.

## Related pages

- [Overview](./overview.md)
- [Terminal UI & Dashboard](./terminal-ui.md)
- [Type Reference](./type-reference.md)
- [Integrations](./integrations.md)
- [Auth Troubleshooting TSG](../tsgs/auth-troubleshooting.md)
- [Zen Catalog Failures TSG](../tsgs/zen-catalog-failures.md)
