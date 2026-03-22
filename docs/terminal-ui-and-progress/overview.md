# Terminal UI & Progress Reporting

The terminal UI and progress reporting layer provides two capabilities that every
Hem run depends on: real-time visual feedback during pipeline execution, and safe
filesystem output management for the generated documentation.

## Why this layer exists

Hem's documentation pipeline runs eight sequential phases, several of which
launch parallel LLM sessions (managed via the [session management module](../exploration-and-documentation/session-management.md)) that can take minutes to complete. Without a
dedicated UI layer, operators would have no visibility into what is happening,
which groups have finished, or whether errors occurred. The output management
module, in turn, exists because LLM agents write files directly to disk and the
pipeline must guarantee that those writes never escape the destination directory.

## Modules

| Module | Purpose | Source |
|---|---|---|
| `progress.tsx` | Ink-based React component library for interactive and non-interactive terminal output | `src/progress.tsx` |
| `output.ts` | Destination directory management, path safety, TOC generation, and cleanup | `src/output.ts` |
| `types.ts` | Shared type definitions underpinning UI state, pipeline data, and exploration findings | `src/types.ts` |

## Architecture overview

```mermaid
flowchart TD
    subgraph Pipeline["Pipeline Orchestrator"]
        ORCH["orchestrator.ts"]
    end

    subgraph UI["Terminal UI Layer"]
        direction TB
        RD["renderDashboard()"]
        RD -->|TTY detected| INK["Ink React Tree<br/>(App component)"]
        RD -->|non-TTY or verbose| LOG["LogDashboard<br/>(plain log lines)"]
    end

    subgraph Output["Output Management"]
        direction TB
        PATH["resolveOutputPath()<br/>Path safety"]
        SCAN["scanDocFiles()<br/>fast-glob scan"]
        TOC["generateTableOfContents()<br/>Procedural TOC"]
        CLEAN["removeEmptyDirs()<br/>Cleanup"]
    end

    subgraph Types["Shared Types"]
        PS["ProgressState"]
        GS["GroupStatus"]
        EF["ExplorationFindings"]
    end

    ORCH -->|"updateState(partial)"| RD
    ORCH --> PATH
    ORCH --> SCAN
    ORCH --> TOC
    ORCH --> CLEAN
    INK -.->|renders| PS
    INK -.->|renders| GS
    LOG -.->|reads| PS
    SCAN -->|file list| TOC
```

## Data flow: state updates

The pipeline orchestrator pushes state into the dashboard through a
unidirectional data flow:

1. `renderDashboard()` creates either an Ink React tree or a `LogDashboard`
   instance based on TTY detection.
2. It returns a `DashboardHandle` with an `updateState()` method.
3. The orchestrator calls `updateState()` with partial `ProgressState` objects
   as each phase progresses.
4. In Ink mode, the partial state is merged via React's `useState` setter
   (exposed through the `onStateRef` callback pattern). In log mode, the
   `LogDashboard` class merges state and emits log lines for significant
   transitions.

See [Progress Dashboard](./progress-dashboard.md) for full details on the
component architecture and state machine.

## Pipeline phases

The pipeline executes these phases in order:

| # | Phase | Dashboard label | Description |
|---|---|---|---|
| 1 | `discovery` | `[discovery]` | Scan source files ([File Discovery](../discovery-and-grouping/file-discovery.md)) |
| 2 | `grouping` | `[grouping]` | Cluster files into feature/layer groups ([Heuristic Grouping](../discovery-and-grouping/heuristic-grouping.md), [LLM Grouping](../discovery-and-grouping/llm-grouping-agent.md)) |
| 3 | `exploration` | `[exploration]` | LLM reads code, discovers questions and integrations ([Exploration Agent](../exploration-and-documentation/exploration-agent.md)) |
| 4 | `generation` | `[generation]` | LLM writes documentation files ([Documentation Agent](../exploration-and-documentation/documentation-agent.md)) |
| 5 | `organization` | `[organization]` | Deduplication and restructuring ([Organization Agent](../inter-agent-communication/organization-agent.md)) |
| 6 | `crossref` | `[cross-references]` | Inter-document link injection |
| 7 | `architecture` | `[architecture]` | Architecture overview generation |
| 8 | `indexing` | `[indexing]` | Landing page and TOC generation ([Index Agent](../post-processing/index-agent.md)) |

Two terminal states also exist: `complete` and `error`.

See [Shared Type Definitions](./shared-types.md) for the full `ProgressState`
interface and [Progress Dashboard](./progress-dashboard.md) for how the phase
field drives conditional rendering.

## Related documentation

- [Progress Dashboard](./progress-dashboard.md) -- Ink components, auth prompts,
  interactive vs. log mode, and the state machine
- [Output Management](./output-management.md) -- Path safety, TOC generation,
  file scanning, and cleanup
- [Shared Type Definitions](./shared-types.md) -- `ProgressState`, `GroupStatus`,
  `ExplorationFindings`, and the full data model
- [Integration Reference](./integration-reference.md) -- Ink, ink-spinner, React,
  fast-glob, and Node.js fs details
- [Pipeline Overview (Exploration & Documentation)](../exploration-and-documentation/overview.md) -- end-to-end pipeline architecture that drives UI state updates
- [Session Management](../exploration-and-documentation/session-management.md) -- `SessionTracker` and `promptAndWait` whose lifecycle drives `GroupStatus` transitions
- [File Discovery](../discovery-and-grouping/file-discovery.md) -- discovery phase that populates `totalFiles` in `ProgressState`
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- the `organization` phase that the dashboard renders
- [Incremental Generation](../incremental-generation/overview.md) -- how the pipeline decides which files to process, affecting what the dashboard displays
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- debugging the parallel organization pass visible in the dashboard
- [Authentication Overview](../authentication/overview.md) -- auth flow that includes the FreeModelPicker UI component rendered by `progress.tsx`
- [Free Model Catalog](../authentication/free-model-catalog.md) -- FreeModelPicker data retention annotations displayed in the terminal UI
- [CLI Entry Point](../cli-and-pipeline/overview.md) -- CLI flags (`--verbose`) that control dashboard mode selection (Ink vs. log)
- [CLI Pipeline Troubleshooting](../cli-and-pipeline/troubleshooting.md) -- error handling and exit codes reflected in the dashboard's error state
- [Path Validation](../helpers/path-validation.md) -- `resolveOutputPath()` used by the output management module
- [Index Agent](../post-processing/index-agent.md) -- the `indexing` phase rendered in the dashboard
- [Provider Troubleshooting](../providers/troubleshooting.md) -- debugging SSE and session issues that affect dashboard updates
