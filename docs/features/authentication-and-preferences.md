# Authentication & User Preferences

## Overview

The Authentication & User Preferences subsystem handles every aspect of LLM provider credential management in hemline — from first-run onboarding through ongoing credential lifecycle. It implements a zero-friction authentication flow (US3) that detects existing credentials, guides new users through provider selection (OAuth, API key, or free models), persists preferences to disk, and validates stored credentials before each documentation run. The subsystem also provides the `hemline auth` CLI subcommands (`login`, `list`, `logout`) and exposes error classes for auth expiry and invalid API keys that the pipeline uses to surface actionable messages.

## Related Files

- **`src/auth.ts`** — Core authentication logic: credential detection (`detectAuthState`), first-run flow orchestration (`handleFirstRun`), free model fetching from the OpenCode Zen catalog (`fetchFreeModels`), preferences I/O (`loadPreferences` / `savePreferences`), stored model validation, auth expiry detection, API key injection, and `hemline auth` subcommand handlers (`handleAuthLogin`, `handleAuthList`, `handleAuthLogout`).
- **`src/progress.tsx`** — Ink React terminal UI components used by the auth flows: `AuthPrompt` (4-option first-run menu), `ApiKeyInput` (provider select + masked key entry), `FreeModelPicker` (model list with data-retention annotations), `OAuthProviderSelect` (provider chooser for OAuth), and `OAuthWaiting` (browser-open indicator).
- **`src/types.ts`** — Shared type definitions consumed by the auth subsystem: `AuthState`, `ConnectedProvider`, `ModelSelection`, `UserPreferences`, and `FreeModelInfo`.

## Detailed Explanation

### Authentication State Detection

The entry point for understanding a user's credential situation is `detectAuthState()` (`auth.ts`). It queries the OpenCode SDK via `client.config.providers()` to enumerate all providers with active credentials (API keys set via environment variables, config files, or the SDK's `auth.set()` endpoint). Each provider is mapped to a `ConnectedProvider` object carrying its `id`, `name`, and `authMethod` (`"oauth"`, `"api-key"`, or `"env-var"`). The function also loads persisted preferences from disk and sets `isFirstRun = true` when both the preferences file and credentials are absent — triggering the onboarding flow.

The internal helper `mapSourceToAuthMethod()` translates SDK-level `source` strings (`"env"`, `"api"`, `"config"`, `"custom"`) into the three canonical auth method categories.

### First-Run Onboarding Flow

When `isFirstRun` is true, the pipeline calls `handleFirstRun()`, which delegates to `runAuthPrompt()`. This shared function:

1. **Renders the `AuthPrompt` component** — an Ink-based interactive 4-option menu (OAuth, API Key, Free Models, Exit) navigated with arrow keys and Enter.
2. **Dispatches to the chosen sub-flow:**
   - **`handleOAuthFlow()`** — Lists SDK providers via `OAuthProviderSelect`, initiates browser-based OAuth via `client.provider.oauth.authorize()`, shows `OAuthWaiting` while the browser callback completes, and returns a `ModelSelection` with `modelID: "default"`.
   - **`handleApiKeyFlow()`** — Renders `ApiKeyInput` for provider selection and masked key entry, then injects the key via `client.auth.set()`.
   - **`handleFreeModelSelection()`** — Fetches models from the Zen catalog with `fetchFreeModels()`, renders `FreeModelPicker` with data-retention annotations, and returns the user's pick.
   - **Exit** — Returns `null`, aborting the pipeline gracefully.
3. **Persists the result** by calling `savePreferences()` with the chosen `ModelSelection`, a `lastUsedAt` timestamp, and whether the user agreed to free-model data terms.

All interactive rendering uses the `renderAndWait<T>()` utility, which wraps Ink's `render()` in a Promise that resolves when the component invokes its callback, then unmounts the Ink instance automatically.

### Preferences Persistence

User preferences live at `~/.config/hemline/preferences.json` (overridable via `configDir` for testing). The `UserPreferences` interface stores:

- `model` — The `ModelSelection` (provider + model ID) to use by default.
- `agreedToFreeModelTerms` — Whether the user acknowledged data-retention warnings.
- `lastUsedAt` — ISO 8601 timestamp of the last successful run.

`loadPreferences()` auto-creates the config directory, reads and parses the JSON file, and returns `null` on any error (missing file or malformed JSON — both non-fatal). `savePreferences()` writes formatted JSON with a 2-space indent for human readability.

### Free Model Discovery

`fetchFreeModels()` queries the OpenCode Zen catalog at `https://opencode.ai/zen/v1/models`, filters to models with zero-cost pricing (`pricing.input === 0 && pricing.output === 0`), classifies each model's data retention via `classifyRetention()`, and returns a sorted `FreeModelInfo[]` with zero-retention models listed first. The classifier inspects privacy metadata for `zero-retention` flags or `training` keywords, falling back to `"unknown"`.

Network or parsing failures throw a `ZenCatalogError` with an actionable message directing the user to check connectivity or use `npx hemline auth login`.

### Stored Model Validation

Before generation, `validateStoredModel()` checks that the provider/model combination saved in preferences still exists in the SDK's provider list. The special `modelID: "default"` always passes validation since it defers to whatever model the provider considers default. If the provider exposes a `models` map, the stored model ID must be present in it; if no map exists, validation passes conservatively.

### Auth Expiry and Error Detection

Two custom error classes provide structured error handling:

- **`AuthExpiredError`** — Thrown when the pipeline encounters an expired OAuth token or invalid credentials mid-run. Carries the `providerName` for the error message template.
- **`InvalidApiKeyError`** — Thrown when a provider rejects an API key. Carries the `providerID`.

The `isAuthExpired()` function inspects arbitrary error objects for signals of auth failure: HTTP 401/403 status codes (in `status`, `statusCode`, or `code` fields), and keyword matching in error messages (`"unauthorized"`, `"forbidden"`, `"expired"`, `"authentication"`, `"invalid key"`). It handles primitives, objects, and nested error shapes uniformly.

### API Key Injection

`injectApiKey()` supports the `--api-key` CLI flag. It parses the `provider/model-name` format string, extracts the provider ID, and calls `client.auth.set()` to register the key — bypassing OAuth and interactive prompts entirely.

### Auth Subcommands

The `hemline auth` command group exposes three actions:

- **`handleAuthLogin()`** — Runs the same interactive prompt as first-run (via `runAuthPrompt()`), saving preferences on success.
- **`handleAuthList()`** — Queries connected providers, formats them with checkmarks and auth method annotations (e.g., `✓ anthropic    Claude Pro/Max (OAuth)`), and displays the default model from preferences.
- **`handleAuthLogout()`** — Removes credentials for a specific provider or all providers via `client.auth.remove()`.

### Terminal UI Components

The auth-related Ink components in `progress.tsx` follow a consistent pattern: each maintains a `selectedIndex` state, responds to arrow key and Enter input via `useInput()`, and invokes its callback prop on selection. `ApiKeyInput` has a two-phase flow (provider select, then masked key entry with backspace support). `FreeModelPicker` aligns model names and appends color-coded retention annotations (green checkmark for zero-retention, yellow warning for may-train).

## Usage Examples
```typescript
import { detectAuthState, handleFirstRun, loadPreferences, savePreferences } from "./auth.js";
import { fetchFreeModels, validateStoredModel, injectApiKey } from "./auth.js";
import { isAuthExpired, AuthExpiredError, InvalidApiKeyError } from "./auth.js";
import type { UserPreferences, ModelSelection } from "./types.js";

// ── Detect auth state at startup ────────────────────────────────────
const authState = await detectAuthState(client);
if (authState.isFirstRun) {
  const model = await handleFirstRun(client);
  if (!model) {
    process.exit(0); // User chose "exit"
  }
}

// ── Load and save preferences ───────────────────────────────────────
const prefs = await loadPreferences();
if (prefs?.model) {
  console.log(`Using ${prefs.model.providerID}/${prefs.model.modelID}`);
}

await savePreferences({
  model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
  agreedToFreeModelTerms: false,
  lastUsedAt: new Date().toISOString(),
});

// ── Validate a stored model before generation ───────────────────────
if (prefs && !(await validateStoredModel(client, prefs))) {
  console.warn("Stored model is no longer available. Please re-select.");
}

// ── Inject an API key from CLI flags ────────────────────────────────
await injectApiKey(client, "anthropic/claude-sonnet-4", "sk-ant-...");

// ── Fetch and display free models ───────────────────────────────────
const freeModels = await fetchFreeModels();
for (const m of freeModels) {
  console.log(`${m.name} [${m.dataRetention}]`);
}

// ── Handle auth errors during generation ────────────────────────────
try {
  await generateDocumentation(session);
} catch (err) {
  if (isAuthExpired(err)) {
    throw new AuthExpiredError("anthropic", err);
  }
  throw err;
}
```

## Cross-References

- **CLI Entry Point & Pipeline Orchestration** (`index.ts`, `orchestrator.ts`) — The CLI entry point calls `detectAuthState()` and `handleFirstRun()` during startup, resolves the `--model` / `--api-key` flags via `injectApiKey()`, and dispatches `hemline auth` subcommands to `handleAuthLogin()`, `handleAuthList()`, and `handleAuthLogout()`.
- **Terminal UI & Progress Display** (`progress.tsx`, `types.ts`) — Auth prompt components (`AuthPrompt`, `ApiKeyInput`, `FreeModelPicker`, `OAuthProviderSelect`, `OAuthWaiting`) are defined in `progress.tsx` and consumed by the auth flow functions in `auth.ts`.
- **Shared Types & Utilities** (`types.ts`) — All auth-related interfaces (`AuthState`, `ConnectedProvider`, `ModelSelection`, `UserPreferences`, `FreeModelInfo`, `CLIOptions`) are defined here and shared across the auth subsystem and pipeline.
- **Documentation Generation** (`session.ts`, `planner.ts`) — The generation pipeline catches `AuthExpiredError` and `InvalidApiKeyError` to provide actionable error messages when credentials expire mid-run.