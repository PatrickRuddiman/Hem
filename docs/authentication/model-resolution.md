# Model Resolution

Model resolution determines which LLM provider and model Hem uses for a
documentation generation run. The system follows a strict precedence chain with
four levels, falling through to the next level when the current one does not
provide a selection. The resolved model ultimately determines which [provider implementation](../providers/overview.md) is instantiated (see [Provider Contract](../agent-base-and-lifecycle/provider-contract.md#provider-lifecycle) for the factory pattern).

## Why a precedence chain

Different contexts require different model choices. A CI pipeline might pin a
specific model via `--model` for reproducibility. A team might configure a
project-level default in `.hem/config.json`. An individual developer might have a
personal preference in `~/.config/hem/preferences.json`. And a first-time user
might have none of these. The precedence chain accommodates all cases without
requiring explicit configuration for any of them.

## Resolution precedence

```mermaid
flowchart TD
    start["Resolve model"] --> cliFlag{"--model flag\nprovided?"}
    cliFlag -->|yes| parseFlag["Parse provider/model\nfrom flag value"]
    parseFlag --> hasApiKey{"--api-key flag\nalso provided?"}
    hasApiKey -->|yes| inject["injectApiKey(client, model, apiKey)"]
    hasApiKey -->|no| useCLI["Use CLI model directly"]
    inject --> resolved["Resolved ModelSelection"]
    useCLI --> resolved

    cliFlag -->|no| checkProjectConfig{"Project config\n.hem/config.json\nexists?"}
    checkProjectConfig -->|yes| useProject["Use project config model"]
    useProject --> resolved

    checkProjectConfig -->|no| checkPrefs{"User preferences\n~/.config/hem/preferences.json\nexists?"}
    checkPrefs -->|yes| validateStored["validateStoredModel()"]
    validateStored --> valid{"Model still\navailable?"}
    valid -->|yes| usePrefs["Use preferences model"]
    valid -->|no| warn["Log warning\nprompt re-selection"]
    usePrefs --> resolved
    warn --> firstRunFlow["First-run auth prompt"]

    checkPrefs -->|no| firstRunFlow
    firstRunFlow --> resolved
```

### Level 1: CLI flag (`--model`)

The `--model` flag takes the format `provider/model-name` (e.g.,
`anthropic/claude-sonnet-4`). When provided, it overrides all other sources. If
`--api-key` is also provided, `injectApiKey()` extracts the provider ID from the
model string (everything before the first `/`) and calls `client.auth.set()` to
register the key with the SDK. See the [CLI overview](../cli-and-pipeline/overview.md) for the full list of command-line flags.

The model format requires at least one `/` character. A model string without a
slash (e.g., `claude-sonnet-4` alone) throws an error:
`Invalid model format: "...". Expected "provider/model-name"`.

See `src/auth.ts:663-682`.

### Level 2: Project configuration (`.hem/config.json`)

If no CLI flag is provided, Hem checks for a project-local configuration file at
`{cwd}/.hem/config.json`. This file contains a `model` field with `providerID`
and `modelID`. Project config takes precedence over user preferences, allowing
team-wide model standardization.

See [Preferences and Configuration](./preferences-and-config.md) for the file
format and I/O functions.

### Level 3: User preferences (`~/.config/hem/preferences.json`)

If no project config exists, Hem loads `~/.config/hem/preferences.json` and uses
the stored `model` field. Before using it, `validateStoredModel()` checks that
the provider and model are still available by querying `client.config.providers()`.

If validation fails (provider removed, model deprecated), Hem logs the
`INVALID_MODEL_WARNING` message and falls through to the first-run flow.

See `src/auth.ts:394-453` for validation logic.

### Level 4: First-run prompt

When no model can be resolved from any of the above sources, Hem runs the
interactive first-run auth prompt. The user selects an auth method, authenticates,
and the chosen model is persisted to preferences for future runs.

## The "opencode" meta-provider

### Question: How does the "opencode" meta-provider encode model selection?

The `"opencode"` provider ID is a virtual provider that does not appear in the
SDK's provider list. It serves as a pass-through to the OpenCode catalog's free
models and as a meta-provider that can route to any SDK-registered sub-provider.

When a user selects a model via `hem config` that comes from a sub-provider
(e.g., `github-copilot/opus-4.6`), the model is stored with `providerID:
"opencode"` and `modelID: "github-copilot/opus-4.6"` -- the sub-provider ID is
encoded into the model ID string separated by `/`.

**Validation** handles this encoding specially in `validateStoredModel()`
(`src/auth.ts:413-427`):

1. If `providerID === "opencode"` and `modelID` contains `/` and is not
   `"default"`, the function splits on the first `/`.
2. The left side becomes the sub-provider ID (e.g., `"github-copilot"`).
3. The right side becomes the actual model ID (e.g., `"opus-4.6"`).
4. Validation then checks whether the sub-provider exists in the SDK and whether
   its models map contains the sub-model ID.

**Model listing** for the `"opencode"` meta-provider flattens all models from
all SDK providers into a single list. `listProviderModels()` iterates over every
provider returned by `client.config.providers()`, extracts their models maps,
and returns a combined list with display labels in the format
`"ProviderName -- modelName"` (`src/auth.ts:461-495`).

## Model label resolution

After a model is selected, `resolveActualModel()` (`src/auth.ts:802-864`)
translates the internal `ModelSelection` into human-readable labels for the
terminal dashboard:

- When `modelID === "default"`, it queries `client.provider.list()` to find the
  default model for the provider (or the first connected provider if using
  `"opencode"`).
- When an explicit model is set, it looks up provider and model metadata for
  display names.
- Falls back to capitalized-ID formatting (e.g., `"anthropic"` becomes
  `"Anthropic"`) if the lookup fails.

## The "default" model ID

The special model ID `"default"` defers model selection to the provider. It is
always considered valid by `validateStoredModel()` -- no models-map check is
performed. This is the model ID assigned when a user authenticates via OAuth or
API key without explicitly choosing a specific model (both `handleOAuthFlow()`
and `handleApiKeyFlow()` return `modelID: "default"`).

## Related documentation

- [Authentication Overview](./overview.md) -- the full auth flow including how
  models are selected during first-run
- [Preferences and Configuration](./preferences-and-config.md) -- where model
  selections are persisted
- [Free Model Catalog](./free-model-catalog.md) -- how free models are
  fetched and presented
- [Provider Contract](../agent-base-and-lifecycle/provider-contract.md) -- how
  the resolved model determines which provider factory is called
- [Per-Agent Permission Matrix](../providers/permission-matrix.md) -- agent
  permission profiles that depend on the selected provider
