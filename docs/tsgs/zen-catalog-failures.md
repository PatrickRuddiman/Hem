# TSG: Zen Catalog Failures

This guide covers diagnosis and resolution for failures when Hem cannot fetch
free models from the OpenCode Zen model catalog.

## ZenCatalogError: Could not reach OpenCode Zen model catalog

### Symptom

Error message:

```
Could not reach OpenCode Zen model catalog.
  Check your internet connection, or log in with an existing provider:
  npx hem auth login
```

### Diagnosis

The `fetchFreeModels()` function at
[`src/auth.ts:194-255`](../../src/auth.ts) throws a `ZenCatalogError` (defined
at [`src/auth.ts:121-129`](../../src/auth.ts)) in three scenarios:

| Scenario | Trigger | Error cause |
|---|---|---|
| **Network error** | `fetch(ZEN_CATALOG_URL)` throws | DNS resolution failure, no internet, firewall blocking, timeout |
| **Non-200 response** | `response.ok` is false | Zen service is down, rate limited, or returning errors |
| **Invalid JSON** | `response.json()` throws | Service returned non-JSON content (e.g., HTML error page) |

The `ZenCatalogError` wraps the original error as `this.cause` when available.

### Does the pipeline fail entirely?

**Yes, if free models were the only authentication path.** The
`ZenCatalogError` propagates up to the CLI handler. The pipeline cannot proceed
without a model selection.

**No, if the user has other credentials available.** The error only occurs in
the free model sub-flow. If the user chooses OAuth or API key instead, the Zen
catalog is never contacted.

### Resolution

1. **Check internet connectivity**:
   ```sh
   curl -s https://opencode.ai/zen/v1/models | head -c 200
   ```
   If this returns JSON, the catalog is reachable.

2. **Check for proxy or firewall issues**:
   ```sh
   curl -v https://opencode.ai/zen/v1/models 2>&1 | grep -E "(HTTP|connect)"
   ```

3. **Fall back to a different authentication method**:
   ```sh
   npx hem auth login
   ```
   Select "Log in with a provider" (OAuth) or "Enter an API key" instead.

4. **Use the --model and --api-key flags** to bypass the interactive prompt
   entirely:
   ```sh
   npx hem --model anthropic/claude-sonnet-4 --api-key sk-...
   ```

5. **Use environment variables**:
   ```sh
   export ANTHROPIC_API_KEY="sk-..."
   npx hem --model anthropic/claude-sonnet-4
   ```

### Checking catalog operational status

The Zen catalog is hosted at `https://opencode.ai/zen/v1/models`. To verify it
is operational:

```sh
# Check HTTP status
curl -s -o /dev/null -w "%{http_code}" https://opencode.ai/zen/v1/models

# Expected: 200
```

If the response is not 200, the Zen service may be experiencing an outage.
Check the [OpenCode community Discord](https://opencode.ai/discord) for
status updates.

## Empty free model list

### Symptom

`FreeModelPicker` renders with no models, or `fetchFreeModels()` returns an
empty array without throwing.

### Diagnosis

The catalog responded successfully but no models matched the free criteria
(`pricing.input === 0 && pricing.output === 0`). This can happen if:

1. All free models have exited their free period.
2. The catalog schema changed and pricing data is in an unexpected format.

### Resolution

1. **Check the raw catalog response**:
   ```sh
   curl -s https://opencode.ai/zen/v1/models | python3 -m json.tool | grep -A3 '"pricing"'
   ```

2. If no free models are available, use a paid provider:
   ```sh
   npx hem auth login
   ```

## Unexpected response format

### Symptom

The catalog returns data but `fetchFreeModels()` produces models with empty IDs
or names.

### Diagnosis

`fetchFreeModels()` at [`src/auth.ts:231-239`](../../src/auth.ts) tries
multiple field names:

| Field | Fallbacks tried |
|---|---|
| ID | `m.id`, `m.model_id`, empty string |
| Name | `m.name`, `m.display_name`, `m.id`, empty string |

If the catalog changes its schema, some fields may resolve to empty strings.

### Resolution

This likely indicates a Zen API change. Check the
[Zen documentation](https://opencode.ai/docs/zen/) for updates. In the
meantime, use a different authentication method.

## Related pages

- [Authentication Deep Dive](../authentication-and-preferences/authentication.md)
- [Integrations](../authentication-and-preferences/integrations.md)
- [Auth Troubleshooting TSG](./auth-troubleshooting.md)
