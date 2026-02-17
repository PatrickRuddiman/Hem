# CLI Interface Contract: hemline

**Branch**: `001-hemline-cli` | **Date**: 2026-02-16

## Commands

### Generate Documentation (default)

```
npx hemline [options]
```

### Auth Management

```
npx hemline auth login        # Interactive provider/method selection
npx hemline auth list         # Show connected providers
npx hemline auth logout       # Remove all credentials
npx hemline auth logout <id>  # Remove credentials for a specific provider
```

## Options

| Flag | Alias | Type | Default | Description |
|------|-------|------|---------|-------------|
| `--source <path>` | `-s` | `string` | `./src` | Source directory to scan for files |
| `--destination <path>` | `-d` | `string` | `./docs` | Output directory for generated documentation |
| `--files <glob>` | `-f` | `string` | `**/*` | Glob pattern to match source files |
| `--concurrency <n>` | `-c` | `number` | `5` | Maximum parallel documentation sessions |
| `--model <id>` | `-m` | `string` | — | Model to use (e.g., `opencode/gpt-5-nano`, `anthropic/claude-sonnet-4`). Overrides stored preferences. |
| `--api-key <key>` | `-k` | `string` | — | API key for the provider specified in `--model`. Bypasses OAuth and interactive prompts. Useful for CI or users who prefer not to use OAuth. |
| `--version` | `-V` | — | — | Display version number |
| `--help` | `-h` | — | — | Display help text |

## Exit Codes

| Code | Meaning |
|------|---------|
| `0` | Success — all documentation generated |
| `1` | Partial success — some sessions failed, partial docs generated |
| `2` | Fatal error — no documentation generated (auth failure, no files found, server error) |

## Output Structure

Given `--destination ./docs`, the tool produces:

```
docs/
├── index.md                  # Table of contents with full navigation
├── architecture.md           # Architecture overview (top-level entry point)
├── topic-index.md            # Alphabetical concept/topic index
├── features/                 # Feature vertical documentation
│   ├── user.md
│   ├── order.md
│   └── product.md
└── layers/                   # Architectural layer documentation
    ├── controllers.md
    ├── services.md
    ├── repositories.md
    └── models.md
```

The exact structure varies based on the source codebase. Subdirectories are created based on detected grouping patterns.

## Documentation Page Template

Each generated documentation page follows this structure:

```markdown
# {Title}

## Overview
Brief description of what this module/feature/layer does and its role in the system.

## Related Files
- `path/to/file1.ts` — description
- `path/to/file2.ts` — description

## Detailed Explanation
In-depth explanation of the code, design decisions, and behavior.

## Usage Examples
```typescript
// Practical usage examples extracted from or inspired by the code
```

## Cross-References
- [Related Page](../path/to/related.md) — how this relates to the other module
```

## Terminal Output

### First-Run Prompt (no credentials detected)

```
hemline v1.0.0

  No LLM provider configured. Choose how to get started:

  ❯ Log in with a provider (recommended)
      Opens your browser to authenticate with Claude, GitHub Copilot, OpenAI, etc.

    Enter an API key
      Manually paste an API key for any supported provider.

    Use free models
      Try free models from OpenCode Zen. No account required to start.

    Exit
      Set up later and come back.
```

### Free Model Selection

```
  Available free models:

  ❯ GPT-5 Nano            Free · Zero data retention ✓
    Kimi K2.5 Free         Free · Data may be used for training ⚠
    MiniMax M2.5 Free      Free · Data may be used for training ⚠
    Big Pickle             Free · Data may be used for training ⚠

  ⚠ Models marked with ⚠ may use your code for model training
    during their free period. For proprietary code, choose a
    zero-retention model or log in with a paid provider.

  Note: Free model availability is fetched live and may change.
```

### Auth Commands Output

```
$ npx hemline auth list

  Connected providers:
    ✓ anthropic    Claude Pro/Max (OAuth)
    ✓ opencode     Zen API Key

  Default model: anthropic/claude-sonnet-4

$ npx hemline auth logout anthropic

  ✓ Removed credentials for anthropic.
```

### Progress Display

The progress display is rendered as an Ink (React for CLI) application with live-updating multi-line dashboard:

```
hemline v1.0.0 · anthropic/claude-sonnet-4

[discovery]  Found 47 files (3 binary skipped)          ✓
[grouping]   12 groups (8 feature, 4 layer)              ✓
[planning]   14 documentation pages planned              ✓

[generation] 7/14 complete

  ✓ features/user.md           UserController, UserService, UserModel
  ✓ features/order.md          OrderController, OrderService
  ✓ features/product.md        ProductController, ProductService
  ◌ features/payment.md        PaymentController, PaymentService
  ◌ layers/controllers.md      All controllers overview
  ⠋ layers/services.md         Generating...
  ⠋ layers/repositories.md     Generating...
  · features/notification.md   Queued
  · features/analytics.md      Queued

[dedup]      Pending
[indexing]   Pending
```

After completion:

```
hemline v1.0.0 · anthropic/claude-sonnet-4

[discovery]  Found 47 files (3 binary skipped)          ✓
[grouping]   12 groups (8 feature, 4 layer)              ✓
[planning]   14 documentation pages planned              ✓
[generation] 14/14 complete                              ✓
[dedup]      5 duplicate concepts consolidated           ✓
[indexing]   index.md, architecture.md, topic-index.md   ✓

✓ Documentation generated in ./docs (14 pages, 2m 34s)
  Warnings: 1 session failed (auth-middleware group - retried and succeeded)
```

Each group row updates in real-time: spinner (⠋) while generating, checkmark (✓) on success, cross (✗) on failure, dot (·) while queued.

### Error Messages

```
✗ No files found matching pattern "**/*.xyz" in ./src
  Check your --source and --files options.

✗ --api-key requires --model to specify which provider to use.
  Example: npx hemline --model anthropic/claude-sonnet-4 --api-key sk-ant-xxx

✗ Source directory ./nonexistent does not exist.

✗ Failed to start OpenCode server: [error details]
  This may be a Node.js version issue (requires 20+) or a network problem.
  Run with DEBUG=1 for detailed logs.

✗ Authentication expired for anthropic.
  Run `npx hemline auth login` to re-authenticate.

✗ Model "opencode/some-removed-model" is no longer available.
  Run `npx hemline` without --model to select a new model.

✗ Could not reach OpenCode Zen model catalog.
  Check your internet connection, or log in with an existing provider:
  npx hemline auth login
```

## npm Package Configuration

```json
{
  "name": "hemline",
  "version": "1.0.0",
  "type": "module",
  "bin": {
    "hemline": "./dist/index.js"
  },
  "engines": {
    "node": ">=20.0.0"
  },
  "files": [
    "dist"
  ],
  "dependencies": {
    "@opencode-ai/sdk": "^1.x",
    "opencode": "^1.x",
    "commander": "^13.x",
    "fast-glob": "^3.x",
    "vectra": "^0.x",
    "p-limit": "^6.x",
    "ink": "^6.x",
    "ink-spinner": "^5.x",
    "react": "^19.x"
  }
}
```
