# CLI Entry Point and Pipeline Orchestration

## What it is

This group contains the three modules that form Hem's command-line interface,
full pipeline orchestration, and resource-aware concurrency control:

| File | Role |
|------|------|
| `src/index.ts` | CLI entry point -- Commander.js program definition, argument parsing, auth bootstrapping, and the sequential phase runner that calls every pipeline stage |
| `src/orchestrator.ts` | Parallel documentation generation engine -- streaming exploration/documentation overlap, per-group gate mechanism, relevance scoring, multi-agent partitioning, and retry logic |
| `src/resources.ts` | System resource inspection -- computes safe concurrency ceilings from free memory and CPU cores, with scaling functions for exploration, documentation, and organization phases |

Together they turn a `npx hem` invocation into a complete documentation site by
coordinating auth detection, file discovery, LLM-powered grouping, parallel
exploration, parallel documentation, post-processing (organization,
cross-references, architecture overview, indexing), changelog recording, and
optional git worktree isolation.

## Why these modules exist

Hem's value proposition is zero-friction documentation generation: one command
produces a full documentation site from source code. Delivering on that promise
requires solving three problems simultaneously:

1. **CLI ergonomics** -- sensible defaults, a clear option surface, and
   interactive first-run setup so users never touch config files before their
   first run.
2. **Pipeline coordination** -- eight phases that mix sequential dependencies
   (grouping must finish before exploration can start) with parallelism
   opportunities (exploration and documentation can overlap per group).
3. **Resource safety** -- cloud-hosted LLMs are not CPU/memory-bound, but local
   models and the OpenCode server process are. Hem must detect available
   resources and clamp concurrency to avoid out-of-memory crashes.

These three concerns are separated into three files to keep each module focused
and independently testable. The CLI module (`index.ts`) owns the user-facing
contract; the orchestrator (`orchestrator.ts`) owns parallel execution and
streaming overlap; the resource module (`resources.ts`) owns system probing and
scaling math.

## Commands

Hem exposes three top-level commands via Commander.js:

### `hem` (default -- generate documentation)

Runs the full pipeline. Key options:

| Flag | Default | Description |
|------|---------|-------------|
| `-s, --source <path>` | `./src` | Source directory to scan |
| `-d, --destination <path>` | `./docs` | Output directory for generated docs |
| `-f, --files <glob>` | `**/*` | Glob pattern for source file matching |
| `-c, --concurrency <n>` | auto-detected | Maximum parallel sessions (clamped to system ceiling) |
| `-m, --model <id>` | from config/preferences | LLM model in `provider/model` format |
| `-k, --api-key <key>` | none | API key (requires `--model`) |
| `-n, --name <name>` | auto-detected | Project name for page titles |
| `-v, --verbose` | `false` | Timestamped diagnostic output on stderr |
| `--full` | `false` | Force full re-generation, skipping incremental diff |
| `--worktree` | `false` | Generate docs in an isolated git worktree branch |

### `hem auth [action] [target]`

Manage authentication without running the pipeline. Actions: `login`, `list`,
`logout`. See [Authentication System](../authentication/overview.md) for
details.

### `hem config`

Interactive provider and model selection. Saves to `.hem/config.json` in the
current directory. If no providers are connected, runs the first-run auth flow
first.

## Model resolution precedence

The active model is resolved in strict precedence order:

1. `--model` CLI flag (highest priority)
2. `.hem/config.json` project configuration
3. `~/.config/hem/preferences.json` user preferences
4. Fallback: `opencode/default`

When the stored model references a provider that is no longer connected,
`validateStoredModel()` detects the mismatch and triggers re-authentication.
See [Preferences and Configuration](../authentication/preferences-and-config.md) for details on the configuration files.

## Provider selection

The provider backend is chosen based on the resolved model's `providerID`:

- `github-copilot` or `copilot` -- instantiates `CopilotProvider`
- Everything else -- instantiates `OpenCodeProvider`

This selection happens in `src/index.ts:186-192` via the `createProvider`
dependency. See [LLM Provider Abstraction Layer](../providers/overview.md) for
the provider interface.

## Pipeline overview

The generation pipeline runs as a sequence of numbered steps, with two key
parallelism points. For the full phase-by-phase walkthrough, see
[Pipeline Phases](./pipeline-phases.md).

```mermaid
flowchart LR
    subgraph Startup
        parse["Parse CLI args"]
        auth["Auth & model resolution"]
        paths["Resolve paths"]
    end

    subgraph Core["Core Pipeline"]
        disc["Discovery"]
        diff["Diff scoping"]
        grp["Grouping"]
        expl["Exploration"]
        doc["Documentation"]
    end

    subgraph Post["Post-Processing"]
        org["Organization"]
        xref["Cross-references"]
        arch["Architecture"]
        idx["Indexing"]
    end

    subgraph Finish
        clog["Changelog"]
        wt["Worktree commit"]
    end

    parse --> auth --> paths --> disc --> diff --> grp
    grp --> expl
    grp --> doc
    expl -.->|"streaming gate\n(per-group)"| doc
    doc --> org --> xref --> arch --> idx --> clog --> wt
```

## Related documentation

- [Pipeline Phases](./pipeline-phases.md) -- step-by-step phase walkthrough
  with data flow
- [Orchestrator](./orchestrator.md) -- streaming pipeline, gate mechanism,
  retry strategy, and relevance scoring
- [Resource Management](./resource-management.md) -- concurrency control,
  multi-agent scaling, and system requirements
- [Troubleshooting](./troubleshooting.md) -- exit codes, error handling, auth
  expiration, and worktree crash recovery
- [Integration Reference](./integration-reference.md) -- operational details
  for all external dependencies
- [Architecture Overview](../architecture.md) -- system-wide architecture
- [Authentication System](../authentication/overview.md) -- auth detection,
  first-run flow, and credential management
- [Preferences and Configuration](../authentication/preferences-and-config.md) --
  user preferences and project config files consumed by the CLI
- [Free Model Catalog](../authentication/free-model-catalog.md) -- free model
  selection for zero-configuration usage
- [LLM Provider Abstraction Layer](../providers/overview.md) -- provider
  interface and backend selection
- [Provider Troubleshooting](../providers/troubleshooting.md) -- debugging
  provider startup, session, and SSE issues
- [File Discovery](../discovery-and-grouping/file-discovery.md) -- the discovery
  phase initiated by the CLI
- [Terminal UI & Progress](../terminal-ui-and-progress/overview.md) -- dashboard
  rendering and progress reporting during pipeline execution
- [Incremental Generation](../incremental-generation/overview.md) -- diff-based
  scoping and changelog management for incremental runs
