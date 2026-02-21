# Integrations

The authentication and preferences group integrates with four external systems:
the OpenCode SDK for credential management, the OpenCode Zen model catalog for
free model discovery, the Ink terminal UI framework for interactive prompts, and
the local filesystem for preference persistence.

## OpenCode SDK (@opencode-ai/sdk)

**Type**: Auth integration
**Official docs**: [opencode.ai/docs/sdk](https://opencode.ai/docs/sdk/)
**Used in**: [`src/auth.ts`](../../src/auth.ts)

### How to set up the SDK client

The SDK client is created elsewhere in the pipeline (in the CLI entry point at
`src/index.ts`) using:

```
import { createOpencode } from "@opencode-ai/sdk"
const { client } = await createOpencode()
```

The auth module receives the client as a parameter -- it does not create its
own instance. All auth functions accept `client: any` to avoid tight coupling
to specific SDK versions.

### How to monitor connected providers

Call `client.config.providers()` which returns:

```
{
  data: {
    providers: [
      { id: "anthropic", name: "Anthropic", key: "sk-...", source: "env", models: {...} },
      { id: "opencode", name: "OpenCode Zen", source: "api", models: {...} }
    ]
  }
}
```

Hem filters this list to providers with active credentials by checking:
- `key` is non-empty, OR
- `source` is `"custom"`, `"api"`, or `"config"`

### SDK API methods used by auth

| Method | Purpose | Used at |
|---|---|---|
| `client.config.providers()` | List providers with status | [`src/auth.ts:563`](../../src/auth.ts), [`src/auth.ts:297`](../../src/auth.ts), [`src/auth.ts:645`](../../src/auth.ts), [`src/auth.ts:701`](../../src/auth.ts) |
| `client.auth.set({ path: { id }, body: { type: "api", key } })` | Inject API key | [`src/auth.ts:507-510`](../../src/auth.ts), [`src/auth.ts:670-673`](../../src/auth.ts) |
| `client.auth.remove({ path: { id } })` | Remove credentials | [`src/auth.ts:1043`](../../src/auth.ts), [`src/auth.ts:1062`](../../src/auth.ts) |
| `client.provider.oauth.authorize({ path: { id } })` | Initiate OAuth flow | [`src/auth.ts:729-731`](../../src/auth.ts) |

### Error codes from client.auth.set()

The SDK's `auth.set()` returns a boolean indicating success. Per the
[SDK docs](https://opencode.ai/docs/sdk/#auth), the method signature is:

```
await client.auth.set({
  path: { id: "anthropic" },
  body: { type: "api", key: "your-api-key" },
})
```

If credential injection fails (e.g., invalid provider ID), the SDK throws a
standard JavaScript Error. Hem wraps this in its `InvalidApiKeyError` class at
[`src/auth.ts:462-474`](../../src/auth.ts).

### OAuth callback handling

The SDK handles OAuth callback URLs and browser redirection internally. When
`client.provider.oauth.authorize()` is called:

1. The SDK returns `{ data: { url: "https://...", wait: [Function] } }`.
2. The `url` is the authorization URL that should open in the user's browser.
3. `wait()` returns a Promise that resolves when the OAuth flow completes
   (the SDK manages the local callback listener).
4. Hem does not need to run its own HTTP server or handle redirect URIs.

### Troubleshooting empty provider results

If `client.config.providers()` returns an empty providers array:

1. The OpenCode server may not have started properly. Check that
   `createOpencode()` succeeded.
2. No providers may be configured. The user needs to configure at least one
   provider via `opencode.json` or environment variables.
3. The `handleApiKeyFlow()` function falls back to a hardcoded list
   `["anthropic", "openai", "google"]` when no providers are returned.

## OpenCode Zen Model Catalog

**Type**: Cloud service
**Official docs**: [opencode.ai/docs/zen](https://opencode.ai/docs/zen/)
**Endpoint**: `https://opencode.ai/zen/v1/models`
**Used in**: [`src/auth.ts:104`](../../src/auth.ts),
[`src/auth.ts:194-255`](../../src/auth.ts)

### How to access the catalog API

The Zen model catalog is a public REST endpoint. Hem fetches it with the
standard `fetch` API:

```
GET https://opencode.ai/zen/v1/models
```

No authentication is required to list models. The response contains model
metadata including pricing and privacy information.

### Response schema

The endpoint may return models in several formats. `fetchFreeModels()` handles
all three:

| Format | Detection |
|---|---|
| Top-level array | `Array.isArray(data)` |
| Nested under `.models` | `Array.isArray(data.models)` |
| Nested under `.data` | `Array.isArray(data.data)` |

Each model object contains at minimum:

```json
{
  "id": "gpt-5-nano",
  "name": "GPT-5 Nano",
  "pricing": { "input": 0, "output": 0 },
  "privacy": { "zero-retention": true, "note": "..." }
}
```

### How free models are identified

A model is classified as free when `pricing.input === 0 && pricing.output === 0`.
Per the [Zen pricing docs](https://opencode.ai/docs/zen/#pricing), current free
models include:

- GPT-5 Nano
- Big Pickle
- MiniMax M2.5 Free
- GLM 5 Free
- Kimi K2.5 Free

Free model availability is fetched live and may change as providers enter or
leave their free periods.

### Data retention for free models

Per the [Zen privacy docs](https://opencode.ai/docs/zen/#privacy):

- **Big Pickle**: During its free period, collected data may be used to improve
  the model.
- **GLM 5 Free**: During its free period, collected data may be used to improve
  the model.
- **Kimi K2.5 Free**: During its free period, collected data may be used to
  improve the model.
- **MiniMax M2.5 Free**: During its free period, collected data may be used to
  improve the model.
- **GPT-5 Nano**: Free with zero data retention.

Hem's `classifyRetention()` function reads the `privacy` (or `data_policy`)
metadata from each model's catalog entry to determine the classification.

### Billing and usage monitoring

Zen supports pay-as-you-go with auto-reload. For free models, no billing is
required. For paid models accessed through Zen:

- Credits are charged per request based on token count.
- Auto-reload adds $20 when balance drops below $5.
- Monthly limits can be set per workspace and per member.
- Usage is visible in the Zen dashboard at [opencode.ai](https://opencode.ai).

### Catalog availability

When the catalog is unreachable, `fetchFreeModels()` throws a
`ZenCatalogError`. See the
[Zen Catalog Failures TSG](../tsgs/zen-catalog-failures.md) for diagnosis and
fallback options.

## Ink (Terminal UI Framework)

**Type**: UI framework
**Official docs**: [github.com/vadimdemedes/ink](https://github.com/vadimdemedes/ink)
**Used in**: [`src/progress.tsx`](../../src/progress.tsx),
[`src/auth.ts:10`](../../src/auth.ts)

### How Ink's render() works

Ink's `render()` function creates a React rendering context that outputs to
stdout. It returns an object with:

- `unmount()`: Stops rendering and cleans up the terminal.
- `waitUntilExit()`: Returns a Promise that resolves after unmount.
- `rerender()`: Forces a re-render (not used by Hem).

Hem's `renderAndWait()` helper at [`src/auth.ts:614-628`](../../src/auth.ts)
wraps this in a Promise pattern: the component receives a `resolve` callback,
and when the user completes the interaction, the callback triggers unmount and
resolves the promise.

### Lifecycle management

Ink instances should always be unmounted when no longer needed. Hem ensures
this by:

1. Auth prompts: `renderAndWait()` unmounts immediately when the resolve
   callback fires.
2. OAuth waiting: The Ink instance is unmounted in a `finally` block after
   `oauthData.wait()` completes.
3. Dashboard: The orchestrator calls `waitUntilExit()` after the pipeline
   completes.

### Non-TTY behavior

Ink requires a TTY for its interactive rendering mode. In non-TTY environments
(piped output, CI/CD), Ink's `render()` may behave unpredictably or produce
garbled output. Hem avoids this by checking `process.stdout.isTTY` before
choosing the rendering mode. See the
[Terminal UI Issues TSG](../tsgs/terminal-ui-issues.md) for details.

## ink-spinner

**Type**: UI component
**Official docs**: [github.com/vadimdemedes/ink-spinner](https://github.com/vadimdemedes/ink-spinner)
**Used in**: [`src/progress.tsx:21`](../../src/progress.tsx)

Provides the animated spinner component used in `PhaseRow` (active phases) and
`GroupRow` (generating groups). Hem uses the `"dots"` type, which cycles through
braille characters. The spinner uses
[cli-spinners](https://github.com/sindresorhus/cli-spinners) internally.

The dots spinner is chosen for broad terminal compatibility. It renders
correctly in:

- macOS Terminal, iTerm2
- Windows Terminal, PowerShell, cmd.exe (with UTF-8 support)
- Linux terminals (gnome-terminal, Konsole, xterm with UTF-8)

In terminals without Unicode support, the braille characters may render as boxes
or question marks. This is a cosmetic issue only; pipeline functionality is
unaffected.

## Local Filesystem Preferences Store

**Type**: Storage
**Used in**: [`src/auth.ts:30-33`](../../src/auth.ts),
[`src/auth.ts:60-99`](../../src/auth.ts)

### File location

Preferences are stored at `~/.config/hem/preferences.json`. The path is
constructed from `os.homedir()` + `.config/hem/preferences.json`.

The `~/.config/hem/` directory is created automatically with
`mkdir(dir, { recursive: true })` on both read and write operations.

### File format

Human-readable JSON with 2-space indentation:

```json
{
  "model": {
    "providerID": "anthropic",
    "modelID": "claude-sonnet-4"
  },
  "agreedToFreeModelTerms": false,
  "lastUsedAt": "2026-02-21T14:30:00.000Z"
}
```

### How to inspect and manually edit

The file can be viewed with any text editor or `cat`:

```sh
cat ~/.config/hem/preferences.json
```

Manual edits are supported but must maintain valid JSON. Invalid JSON causes
`loadPreferences()` to return `null`, which triggers near-first-run behavior
(see [Auth Troubleshooting TSG](../tsgs/auth-troubleshooting.md)).

### How to reset preferences (re-trigger first-run)

Delete the preferences file:

```sh
rm ~/.config/hem/preferences.json
```

On the next run, if no credentials are detected, `isFirstRun` will be `true`
and the auth prompt will appear.

To also clear credentials:

```sh
rm ~/.config/hem/preferences.json
npx hem auth logout
```

### Directory permission issues

If `~/.config/hem/` cannot be created or written to:

- `loadPreferences()` will return `null` (the catch block handles all
  filesystem errors).
- `savePreferences()` will throw an error that propagates to the caller.
- The user should check directory ownership:
  ```sh
  ls -la ~/.config/hem/
  ```

### File locking and concurrent access

There is **no file locking mechanism**. If multiple Hem instances run
concurrently:

- They may both read stale preferences simultaneously.
- The last write wins, potentially overwriting the other instance's changes.
- This is acceptable for the current use case since preferences are written
  infrequently (only during auth flows) and concurrent Hem invocations are
  uncommon.

## Related pages

- [Overview](./overview.md)
- [Authentication Deep Dive](./authentication.md)
- [Terminal UI & Dashboard](./terminal-ui.md)
- [Auth Troubleshooting TSG](../tsgs/auth-troubleshooting.md)
- [Zen Catalog Failures TSG](../tsgs/zen-catalog-failures.md)
