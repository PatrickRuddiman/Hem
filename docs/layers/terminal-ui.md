# Terminal UI & Progress Display

## Overview

The terminal UI layer provides all visual feedback for the hemline documentation pipeline. It is built on **Ink v6** (a React renderer for the terminal) and offers two rendering modes: an interactive, multi-line dashboard for TTY sessions and a plain log-based fallback for piped output and CI environments. The layer also supplies the interactive authentication prompts shown during first-run setup — provider selection, API key entry, OAuth flow, and free model picking. All components consume a shared `ProgressState` type that the pipeline updates incrementally as it moves through discovery, grouping, planning, generation, deduplication, and indexing phases.

## Related Files

| File | Purpose |
|---|---|
| `src/progress.tsx` | All Ink React components: auth prompts (`AuthPrompt`, `ApiKeyInput`, `OAuthProviderSelect`, `OAuthWaiting`, `FreeModelPicker`), pipeline dashboard (`App`, `Header`, `PhaseRow`, `GenerationDashboard`, `GroupRow`, `Summary`), the non-interactive `LogDashboard` class, and the `renderDashboard` factory function. |
| `src/types.ts` | Shared type definitions consumed by the UI — `ProgressState`, `GroupStatus`, `FreeModelInfo`, `AuthState`, `UserPreferences`, `CLIOptions`, and all pipeline data-model interfaces. |

## Detailed Explanation

### Architecture: Two Dashboard Modes

The central design decision is a **dual-mode dashboard** behind a single `DashboardHandle` interface:

```typescript
interface DashboardHandle {
  updateState: (partial: Partial<ProgressState>) => void;
  waitUntilExit: () => Promise<void>;
}
```

The `renderDashboard()` factory inspects `process.stdout.isTTY` and the `verbose` flag to decide which implementation to return:

1. **Interactive (Ink) mode** — When the terminal is a TTY and verbose logging is off, a full React component tree (`App`) is mounted via `inkRender()`. The pipeline pushes partial state updates through a ref-based setter (`onStateRef`), and React re-renders the dashboard in place. This gives the user a live, multi-line view of every phase and every generation slot updating simultaneously.

2. **Log mode (`LogDashboard`)** — When stdout is piped, when running in CI, or when `--verbose` is active, the `LogDashboard` class emits simple `console.log()` lines for phase transitions and generation status changes. This avoids ANSI escape sequences that would corrupt log files and prevents the interactive dashboard from clobbering verbose debug output.

Both modes expose the identical `DashboardHandle`, so the orchestration layer (`orchestrator.ts`, `index.ts`) never needs to know which renderer is active.

### Component Hierarchy

```
App
├── Header               — "hemline v1.0.0 · {model}"
├── PhaseRow × 6          — discovery → grouping → planning → generation → dedup → indexing
├── GenerationDashboard   — shown only during the generation phase
│   └── GroupRow × N      — one row per PlannedTopic with spinner/check/cross/dot
└── Summary               — shown on complete/error with timing and warnings
```

### Phase Ordering and Status Resolution

The six pipeline phases are declared in `PIPELINE_PHASES` with a fixed display order. Each phase carries a `description` function that derives its summary text from the current `ProgressState`. The `App` component computes each phase's visual status (`pending`, `active`, `done`) by comparing its index against the current phase index via `phaseIndex()`. When the pipeline reaches `complete` or `error`, all prior phases are marked `done`.

### Authentication Prompt Components

Five components handle the first-run authentication flow:

| Component | Interaction |
|---|---|
| `AuthPrompt` | Four-option select menu (OAuth, API key, free models, exit). Arrow keys navigate; Enter selects. |
| `OAuthProviderSelect` | Lists OAuth-capable providers; selecting one triggers the browser-based flow. |
| `OAuthWaiting` | Static display while waiting for the browser OAuth callback. Shows the fallback URL. |
| `ApiKeyInput` | Two-phase flow: first select a provider, then type/paste the API key. Keys are masked after the first four characters. |
| `FreeModelPicker` | Lists models from the OpenCode Zen catalog with data-retention annotations (green checkmark for zero-retention, yellow warning for may-train). |

All select-menu components follow the same pattern: `useState` for the selected index, `useInput` for arrow-key and Enter handling, and cyan highlighting for the active row. This gives a consistent keyboard-driven UX across every prompt.

### Data Retention Annotations

`FreeModelPicker` calls the internal `retentionAnnotation()` helper to map each model's `dataRetention` field to a colored label:

- `"zero-retention"` → green text with checkmark
- `"may-train"` → yellow text with warning icon
- `"unknown"` → dim, uncolored text

A footer warning reminds users that models marked with the warning icon may use submitted code for training.

### State Flow

The pipeline communicates with the dashboard through a unidirectional data flow:

1. `renderDashboard(initialState)` is called once at pipeline start.
2. The returned `updateState` function accepts `Partial<ProgressState>`, which is merged into the existing state.
3. In Ink mode, `App` uses `React.useEffect` to expose its internal `setState` via the `onStateRef` callback, which the factory captures into a closure. Each call triggers a React re-render.
4. In log mode, `LogDashboard.updateState()` diffs the previous and new state, emitting log lines only for meaningful transitions (phase changes, group status changes).

### LogDashboard Deduplication

`LogDashboard` tracks which generation groups have already been logged via two `Set<string>` instances (`loggedGroupStarts`, `loggedGroupCompletions`). This prevents duplicate log lines when `updateState` is called multiple times with the same group statuses.

### Time Formatting

The exported `formatElapsed()` utility converts a start/end millisecond pair into a human-readable string (`"42s"` or `"3m 12s"`), used by both `Summary` and `LogDashboard` for the final timing report.

## Usage Examples

```typescript
import { renderDashboard } from "./progress.js";
import type { ProgressState } from "./types.js";

// ── Initialize the dashboard ────────────────────────────────────────

const initialState: ProgressState = {
  phase: "discovery",
  modelLabel: "anthropic/claude-sonnet-4",
  totalFiles: 0,
  binaryFilesSkipped: 0,
  totalGroups: 0,
  featureGroups: 0,
  layerGroups: 0,
  totalPages: 0,
  groupStatuses: [],
  dedupResult: undefined,
  indexFiles: [],
  completedSessions: 0,
  failedSessions: 0,
  startedAt: Date.now(),
  completedAt: undefined,
  warnings: [],
};

const { updateState, waitUntilExit } = renderDashboard(initialState);

// ── Push updates as the pipeline progresses ─────────────────────────

// After file discovery completes:
updateState({
  phase: "grouping",
  totalFiles: 47,
  binaryFilesSkipped: 3,
});

// After grouping completes:
updateState({
  phase: "planning",
  totalGroups: 12,
  featureGroups: 8,
  layerGroups: 4,
});

// During generation — update individual group statuses:
updateState({
  phase: "generation",
  totalPages: 12,
  groupStatuses: [
    { topicId: "user-feature", outputPath: "features/user.md",
      label: "user/controller.ts, user/model.ts", status: "generating" },
    { topicId: "auth-feature", outputPath: "features/auth.md",
      label: "auth/handler.ts, auth/middleware.ts", status: "queued" },
  ],
});

// Mark a group as completed:
updateState({
  completedSessions: 1,
  groupStatuses: [
    { topicId: "user-feature", outputPath: "features/user.md",
      label: "user/controller.ts, user/model.ts", status: "completed" },
    { topicId: "auth-feature", outputPath: "features/auth.md",
      label: "auth/handler.ts, auth/middleware.ts", status: "generating" },
  ],
});

// Pipeline complete:
updateState({
  phase: "complete",
  completedAt: Date.now(),
  completedSessions: 12,
  failedSessions: 0,
  warnings: [],
});

await waitUntilExit();

// ── Using auth prompts (rendered by auth.ts) ────────────────────────

import { render } from "ink";
import React from "react";
import { AuthPrompt, FreeModelPicker } from "./progress.js";
import type { AuthChoice } from "./progress.js";
import type { FreeModelInfo } from "./types.js";

// Show the first-run prompt:
render(
  <AuthPrompt onSelect={(choice: AuthChoice) => {
    // "oauth" | "api-key" | "free" | "exit"
    console.log(`User chose: ${choice}`);
  }} />
);

// Show the free model picker:
const models: FreeModelInfo[] = [
  { id: "gpt-5-nano", name: "GPT-5 Nano", providerID: "opencode",
    dataRetention: "zero-retention", retentionNote: "No data stored" },
  { id: "llama-4-scout", name: "Llama 4 Scout", providerID: "opencode",
    dataRetention: "may-train", retentionNote: "Data may be used for training" },
];

render(
  <FreeModelPicker models={models} onSelect={(model) => {
    console.log(`Selected model: ${model.name}`);
  }} />
);
```

## Cross-References

- **CLI Entry Point & Pipeline Orchestration** (`layers/cli-entry-point.md`) — `index.ts` creates the initial `ProgressState`, calls `renderDashboard()`, and pushes `updateState` calls as each pipeline phase completes. `orchestrator.ts` updates `groupStatuses` during parallel generation.
- **Authentication & User Preferences** (`features/authentication.md`) — `auth.ts` renders `AuthPrompt`, `ApiKeyInput`, `OAuthProviderSelect`, `OAuthWaiting`, and `FreeModelPicker` from `progress.tsx` to drive the first-run setup flow. It reads and writes `UserPreferences` from `types.ts`.
- **Shared Types & Utilities** (`layers/shared-types.md`) — `ProgressState`, `GroupStatus`, `FreeModelInfo`, and all other interfaces consumed by the UI layer are defined in `types.ts`.
- **Documentation Generation** (`features/documentation-generation.md`) — The generation phase in `session.ts` and `orchestrator.ts` produces the `GroupStatus` updates that drive `GenerationDashboard` and `GroupRow` rendering.
- **Deduplication & Cross-Reference Indexing** (`features/dedup-cross-reference.md`) — The dedup and indexing phases update `ProgressState.dedupResult` and `ProgressState.indexFiles`, which are reflected in the corresponding `PhaseRow` descriptions.