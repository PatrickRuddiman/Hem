# TSG: Authentication Troubleshooting

This guide covers diagnosis and resolution for authentication failures in Hem,
including expired credentials, invalid API keys, failed model validation, and
corrupted preferences.

## Corrupted or invalid preferences file

### Symptom

Hem behaves as if it has never been configured, showing the first-run prompt
even though you have previously authenticated.

### Diagnosis

Check the preferences file:

```sh
cat ~/.config/hem/preferences.json
```

If the file contains invalid JSON (e.g., truncated, manually edited
incorrectly), `loadPreferences()` at [`src/auth.ts:60-76`](../../src/auth.ts)
returns `null`. The catch block at line 72-74 silently handles all parse errors.

### How it works

When `loadPreferences()` returns `null`:

- If credentials also don't exist: `isFirstRun = true` and the full auth prompt
  appears.
- If credentials exist (e.g., environment variables): `isFirstRun = false` but
  `activeModel` is `undefined`. The pipeline will use the provider's default
  model.

### Resolution

1. **Fix the JSON**: Open `~/.config/hem/preferences.json` in an editor and
   correct the syntax.
2. **Delete and re-authenticate**:
   ```sh
   rm ~/.config/hem/preferences.json
   npx hem auth login
   ```
3. **Write fresh preferences manually**:
   ```json
   {
     "model": {
       "providerID": "anthropic",
       "modelID": "claude-sonnet-4"
     },
     "agreedToFreeModelTerms": false,
     "lastUsedAt": null
   }
   ```

## Expired credentials

### Symptom

Documentation generation fails mid-pipeline with an error mentioning
"Authentication expired" or the pipeline receives HTTP 401/403 responses from
the LLM provider.

### Diagnosis

The `isAuthExpired()` function at
[`src/auth.ts:377-436`](../../src/auth.ts) detects expired credentials by
checking multiple error formats:

| Error format | What is checked |
|---|---|
| HTTP status codes | `error.status` or `error.statusCode` equal to 401 or 403 |
| String error codes | `error.code` matching `"unauthorized"`, `"forbidden"`, `"authentication_error"`, `"invalid_api_key"`, `"expired_token"` |
| Error messages | `error.message` containing "401", "403", "unauthorized", "forbidden", "authentication", "expired", or matching `invalid\s*(api[_\s-]?)?key` |
| Primitive errors | String conversion checked for the same keywords |

When detected, Hem throws `AuthExpiredError` with the message:

```
Authentication expired for {providerName}.
  Run `npx hem auth login` to re-authenticate.
```

### Resolution

1. **Re-authenticate with the same provider**:
   ```sh
   npx hem auth login
   ```
2. **If using environment variables**, regenerate and re-export the key:
   ```sh
   export ANTHROPIC_API_KEY="sk-new-key-here"
   ```
3. **Check provider dashboard** for key expiration or revocation.

## Invalid API key rejected by provider

### Symptom

After entering an API key, Hem reports "Authentication failed for provider"
immediately or on first LLM call.

### Diagnosis

The `InvalidApiKeyError` at [`src/auth.ts:462-474`](../../src/auth.ts) is
thrown when the provider rejects the key. The error message:

```
Authentication failed for provider "{providerID}".
  Please verify your API key is correct and has not expired.
```

### Resolution

1. Verify the key is copied correctly (check for trailing whitespace or
   truncation).
2. Confirm the key matches the provider you selected.
3. Ensure the key has the necessary permissions/scopes.
4. Regenerate the key from the provider's dashboard if needed.

## Invalid model format

### Symptom

Error: `Invalid model format: "modelname". Expected "provider/model-name"`.

### Diagnosis

The `injectApiKey()` function at [`src/auth.ts:492-511`](../../src/auth.ts)
requires the `--model` flag value to contain a `/` separator. The format must
be `provider/model-name` (e.g., `"anthropic/claude-sonnet-4"`).

### Resolution

Use the correct format:

```sh
npx hem --model anthropic/claude-sonnet-4 --api-key sk-...
```

## Stored model no longer available

### Symptom

Warning message:

```
Model "anthropic/old-model" is no longer available.
  Run `npx hem` without --model to select a new model.
```

### Diagnosis

The `validateStoredModel()` function at
[`src/auth.ts:286-324`](../../src/auth.ts) queries `client.config.providers()`
and finds either:

- The stored `providerID` no longer exists in the provider list, OR
- The provider has a `models` map and the stored `modelID` is not in it.

Note: If `modelID` is `"default"`, validation always passes. If the provider
has no models map, validation also passes (the provider is assumed to accept
any model).

### Resolution

1. **Clear the stored model**:
   ```sh
   npx hem auth login
   ```
   This runs the auth prompt and saves a new model selection.
2. **Specify a different model on the command line**:
   ```sh
   npx hem --model anthropic/claude-sonnet-4
   ```

## Logout did not clear preferences

### Symptom

After running `npx hem auth logout`, the preferences file still contains the
old model selection.

### Explanation

This is expected behavior. `handleAuthLogout()` at
[`src/auth.ts:1036-1067`](../../src/auth.ts) removes credentials via
`client.auth.remove()` but intentionally does not modify the preferences file.
The stored `model` in preferences persists so that if the user logs back in
with the same provider, their model preference is preserved.

### Resolution

To fully reset:

```sh
npx hem auth logout
rm ~/.config/hem/preferences.json
```

## OAuth flow fails

### Symptom

Error: `OAuth authentication failed for {providerName}: {error}`.

### Diagnosis

This occurs in `handleOAuthFlow()` at
[`src/auth.ts:728-736`](../../src/auth.ts) when
`client.provider.oauth.authorize()` throws. Common causes:

1. **No internet connection**: The SDK cannot reach the provider's OAuth
   endpoint.
2. **Browser did not open**: The system has no default browser configured or
   is running headless.
3. **Timeout**: The user did not complete the browser authentication within
   the SDK's timeout period.

### Resolution

1. Check internet connectivity.
2. If the browser didn't open, copy the URL from the terminal and paste it
   manually.
3. Try API key authentication as an alternative:
   ```sh
   npx hem auth login
   ```
   Then select "Enter an API key".
4. For headless/CI environments, use environment variables instead:
   ```sh
   export ANTHROPIC_API_KEY="sk-..."
   npx hem --model anthropic/claude-sonnet-4
   ```

## Related pages

- [Authentication Deep Dive](../authentication-and-preferences/authentication.md)
- [Integrations](../authentication-and-preferences/integrations.md)
- [Zen Catalog Failures TSG](./zen-catalog-failures.md)
- [Terminal UI Issues TSG](./terminal-ui-issues.md)
