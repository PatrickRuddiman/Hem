# Free Model Catalog

Hem supports zero-configuration usage through free models fetched from the
OpenCode model catalog (the "Zen catalog"). Users who do not have an LLM provider
account can generate documentation immediately by selecting a free model from the
catalog. The system fetches available models dynamically, classifies their data
retention policies, caches the results locally, and presents them with security
annotations so users can make informed choices.

## Why free models exist

The primary barrier to adopting an AI documentation tool is requiring paid API
credentials before any value is demonstrated. Free models remove this barrier
entirely -- `npx hem` can produce documentation on the first run with no account,
no API key, and no credit card. The trade-off is that some free models may use
submitted code for training, which is why the system classifies and displays data
retention policies prominently.

## Zen catalog API

### API schema

The catalog is fetched from `https://opencode.ai/zen/v1/models` using the global
`fetch` API (Node.js 20+ built-in). The API returns a JSON response containing
model entries. The response format is flexible -- Hem handles three possible
shapes:

1. A top-level JSON array of model objects.
2. An object with a `models` array field.
3. An object with a `data` array field.

Each model object is expected to have:

| Field | Type | Usage |
|---|---|---|
| `id` or `model_id` | `string` | Unique model identifier |
| `name` or `display_name` | `string` | Human-readable model name (falls back to `id`) |
| `pricing.input` | `number` | Input token price (0 = free) |
| `pricing.output` | `number` | Output token price (0 = free) |
| `privacy` or `data_policy` | `object` | Data retention metadata (see below) |

Free models are filtered by `pricing.input === 0 && pricing.output === 0`.
Non-free models are excluded from the free model picker entirely.

See `src/auth.ts:274-363` for the fetch and parsing logic.

## Data retention classification

Each free model's privacy metadata is classified into one of three retention
categories by `classifyRetention()` (`src/auth.ts:220-259`):

| Category | Detection logic | UI annotation |
|---|---|---|
| `"zero-retention"` | Privacy object has a truthy `zero-retention`, `zero_retention`, or `zeroRetention` field | Green: "Free - Zero data retention ✓" |
| `"may-train"` | JSON-serialized privacy object contains "training" or "train" (case-insensitive) | Yellow: "Free - Data may be used for training ⚠" |
| `"unknown"` | Neither condition matches | Dim: "Free - Data retention unknown" |

The classification also extracts a human-readable `note` from `privacy.note` if
present, falling back to a default description.

### "May-train" warning

The "may-train" warning indicates that the model's privacy metadata contains
references to training data usage. This is a heuristic classification, not a
contractual guarantee -- the warning is derived from keyword matching in the
privacy/policy metadata, not from a standardized API field.

The warning is actionable in three ways:

1. **Choose a zero-retention model instead.** The model list is sorted with
   zero-retention models first, making them the default selection. Users
   concerned about proprietary code should select a green-annotated model.
2. **Use a paid provider.** The FreeModelPicker footer explicitly recommends:
   "For proprietary code, choose a zero-retention model or log in with a paid
   provider."
3. **Acknowledge the terms.** When a user selects any free model, the
   `agreedToFreeModelTerms` field in `UserPreferences` is set to `true`,
   recording the acknowledgment.

See `src/progress.tsx:364-458` for the FreeModelPicker component and retention
annotations. The FreeModelPicker is part of the [terminal UI layer](../terminal-ui-and-progress/overview.md).

## Cache behavior

### 24-hour TTL and new model availability

The catalog cache is stored at `~/.config/hem/model-catalog-cache.json` with a
24-hour time-to-live (TTL). The cache structure is:

```json
{
  "ts": 1711100000000,
  "models": [
    {
      "id": "gpt-5-nano",
      "name": "GPT-5 Nano",
      "providerID": "opencode",
      "dataRetention": "zero-retention",
      "retentionNote": "Zero data retention policy."
    }
  ]
}
```

Cache behavior:

1. On each call to `fetchFreeModels()`, the cache file is read and checked.
2. If the cache exists, parses successfully, and `Date.now() - ts <
   CATALOG_CACHE_TTL_MS` (24 hours), the cached models are returned without a
   network request.
3. If the cache is missing, expired, or malformed, a fresh fetch is made.
4. After a successful fetch, the cache is written fire-and-forget (errors are
   silently ignored) to `~/.config/hem/model-catalog-cache.json`.

**New model availability is delayed by up to 24 hours.** If a new free model is
added to the Zen catalog, users with a valid cache will not see it until the
cache expires. There is no manual cache invalidation command -- deleting the
cache file (`rm ~/.config/hem/model-catalog-cache.json`) forces a fresh fetch on
the next run.

**Cache is bypassed during tests.** When a custom `fetchFn` is passed to
`fetchFreeModels()` (i.e., `fetchFn !== globalThis.fetch`), the cache is skipped
entirely to ensure test isolation.

See `src/auth.ts:175-179` for cache constants and `src/auth.ts:277-361` for
cache read/write logic.

## FreeModelInfo type

The `FreeModelInfo` interface (`src/types.ts:54-66`) represents a single free
model after classification:

| Field | Type | Purpose |
|---|---|---|
| `id` | `string` | Model identifier in the Zen catalog |
| `name` | `string` | Display name |
| `providerID` | `string` | Always `"opencode"` for free models |
| `dataRetention` | `"zero-retention" \| "may-train" \| "unknown"` | Security classification |
| `retentionNote` | `string` | Human-readable retention description |

## Sort order

The model list is sorted by data retention quality: zero-retention models appear
first, followed by may-train, then unknown. This ensures the safest models are
the most prominent selection in the FreeModelPicker UI.

See `src/auth.ts:343-352`.

## Error handling

When the Zen catalog is unreachable (network error, timeout, non-200 HTTP status,
or invalid JSON response), `fetchFreeModels()` throws a `ZenCatalogError`. This
error carries the message:

```
Could not reach Opencode model catalog.
  Check your internet connection, or log in with an existing provider:
  npx hem auth login
```

The error is distinguished from general errors by its class name
(`ZenCatalogError`) so that callers in the main pipeline can present the
actionable message rather than a generic failure.

See [Troubleshooting](./troubleshooting.md) for all error classes. See also
[Provider Troubleshooting](../providers/troubleshooting.md) for auth-related
errors during LLM sessions and [CLI Pipeline Troubleshooting](../cli-and-pipeline/troubleshooting.md)
for pipeline-level error handling.

## Related documentation

- [Authentication Overview](./overview.md) -- where free model selection fits in
  the auth flow
- [Preferences and Configuration](./preferences-and-config.md) -- where model
  selections and `agreedToFreeModelTerms` are persisted
- [Model Resolution](./model-resolution.md) -- how the "opencode" provider ID
  is handled in the resolution chain
- [Integration Reference](./integration-reference.md) -- Node.js `fetch` API
  usage for catalog access
- [Troubleshooting](./troubleshooting.md) -- authentication error classes
  including `ZenCatalogError`
- [Terminal UI & Progress](../terminal-ui-and-progress/overview.md) -- the
  FreeModelPicker UI component that displays model selection and retention
  annotations
- [Provider Troubleshooting](../providers/troubleshooting.md) -- debugging LLM
  provider authentication and session errors
- [CLI Pipeline Troubleshooting](../cli-and-pipeline/troubleshooting.md) --
  pipeline-level error handling and exit codes
