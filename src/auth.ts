/**
 * Authentication detection, first-run prompt, free model fetch, and preferences I/O.
 * Implements US3 (Smart Authentication with Zero-Friction Onboarding).
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import React from "react";
import { render } from "ink";
import type {
  AuthState,
  ConnectedProvider,
  FreeModelInfo,
  ModelSelection,
  UserPreferences,
} from "./types.js";
import type { AuthChoice, OAuthProviderOption } from "./progress.js";
import {
  AuthPrompt,
  ApiKeyInput,
  FreeModelPicker,
  OAuthProviderSelect,
  OAuthWaiting,
} from "./progress.js";

// ── Constants ──────────────────────────────────────────────────────────

/** Directory where docgen-ai stores user preferences. */
export const CONFIG_DIR = join(homedir(), ".config", "docgen-ai");

/** Full path to the preferences file. */
export const PREFERENCES_PATH = join(CONFIG_DIR, "preferences.json");

// ── Preferences I/O ────────────────────────────────────────────────────

/**
 * Resolve the preferences file path.
 * Uses the provided `configDir` override (for testing) or the default `CONFIG_DIR`.
 */
function resolvePreferencesPath(configDir?: string): {
  dir: string;
  filePath: string;
} {
  const dir = configDir ?? CONFIG_DIR;
  return { dir, filePath: join(dir, "preferences.json") };
}

/**
 * Load user preferences from `~/.config/docgen-ai/preferences.json`.
 *
 * - Returns `null` if the file does not exist.
 * - Auto-creates the `~/.config/docgen-ai/` directory if missing.
 * - Handles JSON parse errors gracefully by returning `null`.
 *
 * @param configDir — Override for the config directory (used in tests).
 *
 * Reference: FR-023, plan.md lines 197-205.
 */
export async function loadPreferences(
  configDir?: string,
): Promise<UserPreferences | null> {
  const { dir, filePath } = resolvePreferencesPath(configDir);

  // Ensure the config directory exists (idempotent).
  await mkdir(dir, { recursive: true });

  try {
    const raw = await readFile(filePath, "utf-8");
    const parsed: UserPreferences = JSON.parse(raw);
    return parsed;
  } catch {
    // File doesn't exist or JSON is malformed — both are non-fatal.
    return null;
  }
}

/**
 * Save user preferences to `~/.config/docgen-ai/preferences.json`.
 *
 * Writes formatted JSON (2-space indent) for human readability.
 * Auto-creates the `~/.config/docgen-ai/` directory if missing.
 *
 * @param prefs — The preferences object to persist.
 * @param configDir — Override for the config directory (used in tests).
 *
 * Reference: FR-023, plan.md lines 197-205.
 */
export async function savePreferences(
  prefs: UserPreferences,
  configDir?: string,
): Promise<void> {
  const { dir, filePath } = resolvePreferencesPath(configDir);

  // Ensure the config directory exists (idempotent).
  await mkdir(dir, { recursive: true });

  await writeFile(filePath, JSON.stringify(prefs, null, 2) + "\n", "utf-8");
}

// ── Free Model Fetching ────────────────────────────────────────────────

/** URL for the OpenCode Zen model catalog. */
export const ZEN_CATALOG_URL = "https://opencode.ai/zen/v1/models";

/** Error message when the Zen catalog is unreachable. */
export const ZEN_FETCH_ERROR =
  "Could not reach OpenCode Zen model catalog. Check your internet connection, or log in with an existing provider: npx docgen-ai auth login";

/**
 * Classify a model's data retention policy from its privacy metadata.
 *
 * - If a "zero-retention" field exists (truthy) → `"zero-retention"`
 * - If "training" is mentioned in any privacy-related string → `"may-train"`
 * - Otherwise → `"unknown"`
 *
 * @internal
 */
export function classifyRetention(
  model: Record<string, any>,
): { retention: FreeModelInfo["dataRetention"]; note: string } {
  const privacy = model.privacy ?? model.data_policy ?? {};

  // Check for a zero-retention indicator.
  if (
    privacy["zero-retention"] ||
    privacy["zero_retention"] ||
    privacy.zeroRetention
  ) {
    return {
      retention: "zero-retention",
      note:
        typeof privacy.note === "string"
          ? privacy.note
          : "Zero data retention policy.",
    };
  }

  // Check for training mentions in any privacy/policy string values.
  const privacyStr = JSON.stringify(privacy).toLowerCase();
  if (privacyStr.includes("training") || privacyStr.includes("train")) {
    return {
      retention: "may-train",
      note:
        typeof privacy.note === "string"
          ? privacy.note
          : "Data may be used for training.",
    };
  }

  return {
    retention: "unknown",
    note:
      typeof privacy.note === "string"
        ? privacy.note
        : "Data retention policy unknown.",
  };
}

/**
 * Fetch free models from the OpenCode Zen model catalog.
 *
 * 1. Fetches from `https://opencode.ai/zen/v1/models` using the global `fetch` API.
 * 2. Filters models where `pricing.input === 0 && pricing.output === 0`.
 * 3. Classifies each model's data retention from privacy metadata.
 * 4. Maps to `FreeModelInfo[]` with `providerID` always `"opencode"`.
 * 5. Returns sorted with zero-retention models first.
 *
 * @param fetchFn — Override for the fetch function (used in tests).
 *
 * Reference: FR-024, FR-025, plan.md lines 216-233.
 */
export async function fetchFreeModels(
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<FreeModelInfo[]> {
  let response: Response;
  try {
    response = await fetchFn(ZEN_CATALOG_URL);
  } catch {
    throw new Error(ZEN_FETCH_ERROR);
  }

  if (!response.ok) {
    throw new Error(ZEN_FETCH_ERROR);
  }

  let data: any;
  try {
    data = await response.json();
  } catch {
    throw new Error(ZEN_FETCH_ERROR);
  }

  // The API may return models at the top level as an array, or nested under a key.
  const models: any[] = Array.isArray(data)
    ? data
    : Array.isArray(data.models)
      ? data.models
      : Array.isArray(data.data)
        ? data.data
        : [];

  // Filter to free models (pricing.input === 0 && pricing.output === 0).
  const freeModels = models.filter((m: any) => {
    const pricing = m.pricing ?? {};
    return pricing.input === 0 && pricing.output === 0;
  });

  // Map to FreeModelInfo[].
  const result: FreeModelInfo[] = freeModels.map((m: any) => {
    const { retention, note } = classifyRetention(m);
    return {
      id: (m.id ?? m.model_id ?? "") as string,
      name: (m.name ?? m.display_name ?? m.id ?? "") as string,
      providerID: "opencode",
      dataRetention: retention,
      retentionNote: note,
    };
  });

  // Sort: zero-retention first, then may-train, then unknown.
  const retentionOrder: Record<string, number> = {
    "zero-retention": 0,
    "may-train": 1,
    unknown: 2,
  };
  result.sort(
    (a, b) =>
      (retentionOrder[a.dataRetention] ?? 2) -
      (retentionOrder[b.dataRetention] ?? 2),
  );

  return result;
}

// ── API Key Injection ──────────────────────────────────────────────────

/**
 * Inject an API key for a provider into the OpenCode SDK, bypassing OAuth
 * and all interactive prompts.
 *
 * The `model` string must be in `provider/model-name` format (e.g.,
 * `"anthropic/claude-sonnet-4"`). The provider ID is extracted as
 * everything before the first `/`.
 *
 * @param client — OpenCode SDK client instance.
 * @param model  — Model identifier in `provider/model` format.
 * @param apiKey — API key to inject for the provider.
 *
 * Reference: FR-022a, plan.md lines 146-148, spec.md scenario 7.
 */
export async function injectApiKey(
  client: any,
  model: string,
  apiKey: string,
): Promise<void> {
  // Extract the provider ID (everything before the first "/").
  const slashIndex = model.indexOf("/");
  if (slashIndex <= 0) {
    throw new Error(
      `Invalid model format: "${model}". Expected "provider/model-name" (e.g., "anthropic/claude-sonnet-4").`,
    );
  }

  const providerID = model.slice(0, slashIndex);

  await client.auth.set({
    path: { id: providerID },
    body: { type: "api", key: apiKey },
  });
}

// ── Auth Detection ─────────────────────────────────────────────────────

/**
 * Map an OpenCode SDK provider `source` field to a `ConnectedProvider.authMethod`.
 *
 * SDK sources: "env" | "config" | "custom" | "api"
 *   - "env"    → user exported an env var (e.g., ANTHROPIC_API_KEY)
 *   - "api"    → credentials injected via `client.auth.set()` (API key or OAuth)
 *   - "config" → set in opencode.json config file
 *   - "custom" → custom provider configuration
 *
 * We conservatively map "api" → "api-key" and everything else → "env-var",
 * except "config" which also maps to "api-key" (explicit user configuration).
 */
function mapSourceToAuthMethod(
  source: string,
): ConnectedProvider["authMethod"] {
  switch (source) {
    case "api":
    case "config":
      return "api-key";
    case "env":
      return "env-var";
    default:
      // "custom" or any unexpected value
      return "env-var";
  }
}

/**
 * Detect the current authentication state by querying the OpenCode SDK client.
 *
 * - Calls `client.config.providers()` to get the list of connected providers.
 * - Maps them to `ConnectedProvider[]`.
 * - Determines `hasCredentials` (true if any provider is connected).
 * - Loads preferences via `loadPreferences()`.
 * - Sets `isFirstRun` to true if no preferences exist AND no credentials detected.
 * - Returns a complete `AuthState` object.
 *
 * @param client — OpenCode SDK client instance.
 * @param configDir — Override for the config directory (used in tests).
 *
 * Reference: FR-020, plan.md lines 148-151.
 */
export async function detectAuthState(
  client: any,
  configDir?: string,
): Promise<AuthState> {
  // Query the SDK for connected providers.
  const result = await client.config.providers();
  const sdkProviders: any[] = result.providers ?? [];

  // Filter to providers that have credentials (a key or env vars set).
  // A provider with a `key` field populated has active credentials.
  // We also consider providers whose `source` indicates explicit auth.
  const connectedProviders: ConnectedProvider[] = sdkProviders
    .filter(
      (p: any) =>
        p.key !== undefined && p.key !== null && p.key !== "",
    )
    .map((p: any) => ({
      id: p.id as string,
      name: p.name as string,
      authMethod: mapSourceToAuthMethod(p.source ?? "env"),
    }));

  const hasCredentials = connectedProviders.length > 0;

  // Load user preferences.
  const preferences = await loadPreferences(configDir);

  // Determine if this is a first run: no preferences AND no credentials.
  const isFirstRun = preferences === null && !hasCredentials;

  // Resolve the active model from preferences (if available).
  const activeModel = preferences?.model ?? undefined;

  return {
    hasCredentials,
    connectedProviders,
    activeModel,
    isFirstRun,
  };
}

// ── First-Run Flow ─────────────────────────────────────────────────────

/**
 * Render an Ink component and wait for a result via a callback.
 *
 * Wraps Ink's `render()` in a Promise that resolves when the component
 * invokes the callback. The Ink instance is cleaned up automatically.
 *
 * @param createComponent — A function that receives a `resolve` callback
 *   and returns a React element to render.
 * @returns The value passed to the callback by the component.
 *
 * @internal
 */
export function renderAndWait<T>(
  createComponent: (resolve: (value: T) => void) => React.ReactElement,
): Promise<T> {
  return new Promise<T>((resolve) => {
    let instance: ReturnType<typeof render> | undefined;

    const handleResolve = (value: T): void => {
      // Unmount Ink once we have a result.
      instance?.unmount();
      resolve(value);
    };

    instance = render(createComponent(handleResolve));
  });
}

/**
 * Handle the "api-key" sub-flow of the first-run prompt.
 *
 * Renders the `ApiKeyInput` component to collect a provider ID and API key,
 * then injects the key into the OpenCode SDK via `client.auth.set()`.
 *
 * @param client — OpenCode SDK client instance.
 * @returns A `ModelSelection` with the chosen provider and a placeholder model ID.
 *
 * @internal
 */
export async function handleApiKeyFlow(
  client: any,
): Promise<ModelSelection> {
  // Get the list of available providers for the selection menu.
  const result = await client.config.providers();
  const sdkProviders: any[] = result.providers ?? [];
  const providerIds: string[] = sdkProviders.map(
    (p: any) => p.id as string,
  );

  // If no providers are available, fall back to a default set.
  const availableProviders =
    providerIds.length > 0
      ? providerIds
      : ["anthropic", "openai", "google"];

  // Render the ApiKeyInput component and wait for user submission.
  const { providerId, key } = await renderAndWait<{
    providerId: string;
    key: string;
  }>((resolve) =>
    React.createElement(ApiKeyInput, {
      providers: availableProviders,
      onSubmit: (providerId: string, key: string) =>
        resolve({ providerId, key }),
    }),
  );

  // Inject the API key into the SDK.
  await client.auth.set({
    path: { id: providerId },
    body: { type: "api", key },
  });

  return {
    providerID: providerId,
    modelID: "default",
  };
}

/**
 * Handle the OAuth sub-flow of the first-run prompt.
 *
 * 1. Calls `client.config.providers()` to get a list of available OAuth providers.
 * 2. Renders a provider selection prompt using Ink (list provider names,
 *    let user pick one) via the `OAuthProviderSelect` component.
 * 3. Initiates OAuth by calling `client.provider.auth({ path: { id } })`
 *    (the SDK's OAuth authorize endpoint for the selected provider).
 * 4. Waits for the callback/completion.
 * 5. Returns a `ModelSelection` with the provider's default model.
 *
 * @param client — OpenCode SDK client instance.
 * @returns A `ModelSelection` with the provider's default model.
 *
 * Reference: FR-018, plan.md lines 176-178.
 */
export async function handleOAuthFlow(
  client: any,
): Promise<ModelSelection> {
  // Step 1: Get available providers from the SDK.
  const result = await client.config.providers();
  const sdkProviders: any[] = result.providers ?? [];

  if (sdkProviders.length === 0) {
    throw new Error("No OAuth providers available. Use an API key or free models instead.");
  }

  // Map SDK providers to OAuthProviderOption[].
  const providerOptions: OAuthProviderOption[] = sdkProviders.map(
    (p: any) => ({
      id: p.id as string,
      name: (p.name ?? p.id) as string,
    }),
  );

  // Step 2: Render provider selection prompt and wait for user's choice.
  const selectedProvider = await renderAndWait<OAuthProviderOption>(
    (resolve) =>
      React.createElement(OAuthProviderSelect, {
        providers: providerOptions,
        onSelect: resolve,
      }),
  );

  // Step 3: Initiate OAuth for the selected provider.
  // The SDK returns an authorization URL and handles the callback.
  let oauthResult: any;
  try {
    oauthResult = await client.provider.auth({
      path: { id: selectedProvider.id },
    });
  } catch (err: any) {
    throw new Error(
      `OAuth authentication failed for ${selectedProvider.name}: ${err?.message ?? "Unknown error"}`,
    );
  }

  // Step 4: If the SDK returns a URL, show the waiting UI.
  // The SDK's provider.auth() may return immediately (success) or with a URL.
  if (oauthResult?.url) {
    // Render a waiting indicator while OAuth completes in the browser.
    // The SDK call itself waits for completion, so this is purely informational.
    const waitInstance = render(
      React.createElement(OAuthWaiting, {
        providerName: selectedProvider.name,
        url: oauthResult.url,
      }),
    );

    // If the SDK provides a wait/callback mechanism, wait for it.
    if (typeof oauthResult.wait === "function") {
      try {
        await oauthResult.wait();
      } finally {
        waitInstance.unmount();
      }
    } else {
      // The OAuth flow completed synchronously or the SDK handles it internally.
      waitInstance.unmount();
    }
  }

  // Step 5: Return a ModelSelection with the provider's default model.
  return {
    providerID: selectedProvider.id,
    modelID: "default",
  };
}

/**
 * Handle the "free models" sub-flow of the first-run prompt.
 *
 * Fetches free models from the OpenCode Zen catalog via `fetchFreeModels()`,
 * renders the `FreeModelPicker` with the results, and returns the user's
 * selection as a `ModelSelection`.
 *
 * @param client — OpenCode SDK client instance (unused; models are fetched
 *   from the public Zen catalog).
 * @param models — Optional list of free models (used for testing to skip
 *   the network fetch).
 * @returns A `ModelSelection` with the chosen free model.
 *
 * Reference: FR-024, FR-025, plan.md lines 180-195.
 */
export async function handleFreeModelSelection(
  _client: any,
  models?: FreeModelInfo[],
): Promise<ModelSelection> {
  // Use provided models (for testing) or fetch dynamically from the Zen catalog.
  const availableModels: FreeModelInfo[] = models ?? await fetchFreeModels();

  const selectedModel = await renderAndWait<FreeModelInfo>((resolve) =>
    React.createElement(FreeModelPicker, {
      models: availableModels,
      onSelect: resolve,
    }),
  );

  return {
    providerID: selectedModel.providerID,
    modelID: selectedModel.id,
  };
}

/**
 * Orchestrate the first-run authentication flow.
 *
 * Renders the `AuthPrompt` component, waits for the user's choice, and
 * dispatches to the appropriate sub-flow:
 *   - "oauth"   → `handleOAuthFlow(client)`
 *   - "api-key" → renders `ApiKeyInput` and calls `client.auth.set()`
 *   - "free"    → `handleFreeModelSelection(client)`
 *   - "exit"    → returns null
 *
 * After successful authentication, saves the chosen model to preferences
 * via `savePreferences()`.
 *
 * @param client — OpenCode SDK client instance.
 * @param configDir — Override for the config directory (used in tests).
 * @returns The chosen `ModelSelection`, or `null` if the user chose to exit.
 *
 * Reference: FR-018, FR-020, plan.md lines 140-196.
 */
export async function handleFirstRun(
  client: any,
  configDir?: string,
): Promise<ModelSelection | null> {
  // Step 1: Show the auth prompt and get the user's choice.
  const choice = await renderAndWait<AuthChoice>((resolve) =>
    React.createElement(AuthPrompt, { onSelect: resolve }),
  );

  // Step 2: Dispatch based on choice.
  let modelSelection: ModelSelection | null = null;

  switch (choice) {
    case "oauth":
      modelSelection = await handleOAuthFlow(client);
      break;
    case "api-key":
      modelSelection = await handleApiKeyFlow(client);
      break;
    case "free":
      modelSelection = await handleFreeModelSelection(client);
      break;
    case "exit":
      return null;
  }

  // Step 3: Save preferences with the chosen model.
  if (modelSelection !== null) {
    const prefs: UserPreferences = {
      model: modelSelection,
      agreedToFreeModelTerms: choice === "free",
      lastUsedAt: new Date().toISOString(),
    };
    await savePreferences(prefs, configDir);
  }

  // Step 4: Return the model selection.
  return modelSelection;
}
