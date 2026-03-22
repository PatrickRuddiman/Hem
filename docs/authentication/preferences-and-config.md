# Preferences and Configuration

Hem persists authentication choices and model selections across two configuration
files: user-level preferences at `~/.config/hem/preferences.json` and
project-level configuration at `{cwd}/.hem/config.json`. Both files use the same
JSON format conventions and share similar I/O patterns, but serve different
purposes in the model resolution chain.

## Why two configuration layers

User preferences capture a developer's personal default -- the provider and
model they want to use across all projects. Project configuration captures a
team-level or project-specific override that takes precedence over personal
preferences. This separation means a developer can have a preferred model for
personal projects while respecting a team's standardized model for shared
repositories.

### Question: How do ProjectConfig and UserPreferences interact?

The two configuration layers interact through the model resolution precedence
chain (documented in [Model Resolution](./model-resolution.md)). Project config
at `.hem/config.json` takes precedence over user preferences at
`~/.config/hem/preferences.json`. The CLI `--model` flag overrides both.

When the `hem config` command is used to select a model, it writes to project
config (`saveProjectConfig()`). When the first-run auth prompt or `hem auth
login` runs, it writes to user preferences (`savePreferences()`). See the
[CLI entry point](../cli-and-pipeline/overview.md) for how these commands are
defined. The two files
are never automatically synchronized -- they are independent stores read in
precedence order.

Key behavioral differences:

| Aspect | UserPreferences | ProjectConfig |
|---|---|---|
| Location | `~/.config/hem/preferences.json` | `{cwd}/.hem/config.json` |
| Scope | Global (all projects) | Per-project |
| Created by | First-run prompt, `hem auth login` | `hem config` command |
| Fields | `model`, `agreedToFreeModelTerms`, `lastUsedAt` | `model` only |
| Precedence | Level 3 (after project config) | Level 2 (after CLI flag) |
| Checked into source control | No (in home directory) | Typically yes (in project root) |

## UserPreferences

The `UserPreferences` interface (`src/types.ts:38-46`) stores:

| Field | Type | Purpose |
|---|---|---|
| `model` | `ModelSelection \| undefined` | Preferred provider and model |
| `agreedToFreeModelTerms` | `boolean` | Whether the user acknowledged data retention warnings for free models |
| `lastUsedAt` | `string \| undefined` | ISO 8601 timestamp of last successful run |

### File location

The preferences file is stored at `~/.config/hem/preferences.json`. The path is
constructed using `os.homedir()` + `.config/hem/preferences.json` and exported as
the `PREFERENCES_PATH` constant (`src/auth.ts:34`).

### I/O functions

**`loadPreferences(configDir?)`** (`src/auth.ts:61-77`):
- Creates `~/.config/hem/` if it does not exist (`mkdir` with `recursive: true`).
- Reads and parses the JSON file.
- Returns `null` on any error (file missing, JSON parse failure) -- errors are
  non-fatal.

**`savePreferences(prefs, configDir?)`** (`src/auth.ts:90-100`):
- Creates `~/.config/hem/` if it does not exist.
- Writes formatted JSON with 2-space indent and trailing newline.
- Both functions accept an optional `configDir` parameter for test isolation.

### What gets saved on auth

When the user completes authentication (via any of the three paths), the
`runAuthPrompt()` function (`src/auth.ts:1092-1130`) saves:

```json
{
  "model": {
    "providerID": "anthropic",
    "modelID": "default"
  },
  "agreedToFreeModelTerms": false,
  "lastUsedAt": "2026-03-22T10:30:00.000Z"
}
```

The `agreedToFreeModelTerms` field is `true` only when the user chose the "free"
auth path. The `lastUsedAt` timestamp is set at auth time, not at pipeline
completion.

## ProjectConfig

The `ProjectConfig` interface (`src/types.ts:48-52`) stores only a model
selection:

```json
{
  "model": {
    "providerID": "opencode",
    "modelID": "github-copilot/opus-4.6"
  }
}
```

### File location

The project config file is stored at `{cwd}/.hem/config.json`. The path is
constructed using `process.cwd()` + `.hem/config.json` and exported as the
`PROJECT_CONFIG_PATH` constant (`src/auth.ts:108`).

### I/O functions

**`loadProjectConfig(configDir?)`** (`src/auth.ts:131-147`):
- Mirrors `loadPreferences()` behavior: creates directory, reads JSON, returns
  `null` on error.

**`saveProjectConfig(config, configDir?)`** (`src/auth.ts:158-168`):
- Mirrors `savePreferences()` behavior: creates directory, writes formatted JSON.

Both functions accept the same optional `configDir` override for testing.

## Cache file

In addition to the two configuration files, the auth system maintains a model
catalog cache at `~/.config/hem/model-catalog-cache.json`. This cache is managed
by the free model fetching system and documented in
[Free Model Catalog](./free-model-catalog.md). The cache file is not a
configuration file -- it is a performance optimization with a 24-hour TTL.

## File system layout

```
~/.config/hem/
    preferences.json          # User preferences (global)
    model-catalog-cache.json  # Zen catalog cache (24h TTL)

{project-root}/.hem/
    config.json               # Project configuration (per-project)
```

## Error resilience

Both configuration layers are designed to be non-fatal on read errors:

- Missing files return `null` (treated as "not configured").
- Malformed JSON returns `null` (same as missing).
- Missing directories are created automatically on both read and write.
- Write errors propagate to callers (they are not silently swallowed).

This means a user can safely delete any configuration file to reset that layer's
state. Deleting `preferences.json` triggers the first-run flow on the next
invocation. Deleting `.hem/config.json` removes the project-level override.

## Related documentation

- [Model Resolution](./model-resolution.md) -- how the two configuration layers
  feed into the model resolution precedence chain
- [Authentication Overview](./overview.md) -- the auth flow that populates
  preferences
- [Free Model Catalog](./free-model-catalog.md) -- the cache file stored
  alongside preferences
- [Troubleshooting](./troubleshooting.md) -- debugging authentication errors
  and configuration issues
- [CLI Entry Point](../cli-and-pipeline/overview.md) -- the `hem config` and
  `hem auth` commands that write to these configuration files
- [CLI Pipeline Troubleshooting](../cli-and-pipeline/troubleshooting.md) --
  exit codes and error handling for auth-related pipeline failures
