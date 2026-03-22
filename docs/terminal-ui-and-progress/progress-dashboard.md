# Progress Dashboard

The progress dashboard (`src/progress.tsx`) is an Ink-based React component
library that renders Hem's terminal UI. It provides two categories of
components: interactive authentication prompts used during first-run setup, and
a real-time multi-phase pipeline dashboard that visualizes progress during
documentation generation.

## Why it exists

Hem's pipeline can run for several minutes with multiple parallel LLM sessions
(see [Session Management](../exploration-and-documentation/session-management.md) for session lifecycle details).
The dashboard gives operators immediate feedback on which phase is active, which
groups are being processed, and whether any failures occurred. The auth prompt
components provide a polished first-run experience that guides users through
credential setup without leaving the terminal.

## Interactive vs. log mode

### How the rendering mode is selected

The `renderDashboard()` function at `src/progress.tsx:1060` makes a one-time
decision at dashboard creation time:

```
if (verbose || !process.stdout.isTTY) {
    → LogDashboard (plain text log lines)
} else {
    → Ink React tree (interactive, full-screen update)
}
```

The check evaluates two conditions:

1. **`verbose` flag**: When the user passes `--verbose`, log mode is forced
   regardless of TTY status. This ensures verbose output is always
   machine-parseable.
2. **`process.stdout.isTTY`**: Node.js sets this property to `true` when stdout
   is connected to a terminal. It is `false` (actually `undefined`) when output
   is piped to a file or another process, or when running in CI environments
   that do not allocate a pseudo-TTY.

**What happens if `process.stdout.isTTY` changes during execution?** The TTY
check is performed once when `renderDashboard()` is called. If output is
redirected mid-run (e.g., via shell process substitution), the dashboard mode
does not change. This is by design: switching rendering backends mid-stream
would corrupt terminal state. The one-time check ensures consistent behavior
throughout the entire pipeline run.

### DashboardHandle interface

Both modes return the same `DashboardHandle` interface:

| Method | Description |
|---|---|
| `updateState(partial)` | Merge a partial `ProgressState` into the dashboard |
| `waitUntilExit()` | Returns a `Promise` that resolves when the dashboard is unmounted |

This abstraction allows the pipeline orchestrator to drive the dashboard
identically regardless of rendering mode.

## State update mechanism

### How updates flow into the Ink React tree without full re-renders

The pipeline orchestrator holds no reference to React internals. Instead, the
`App` component uses a callback-ref pattern to expose its state setter:

1. `App` creates a `useState<ProgressState>` hook (`src/progress.tsx:820`).
2. A `useCallback`-memoized setter function merges partial updates via spread:
   `setState(prev => ({ ...prev, ...partial }))` (`src/progress.tsx:822-826`).
3. The `onStateRef` prop is called during a `useEffect`, passing the setter
   function out to the caller (`src/progress.tsx:829-831`).
4. `renderDashboard()` captures this setter in a closure and uses it inside the
   `updateState` method of the returned `DashboardHandle`.

This pattern means:

- Only the fields included in the partial update trigger re-computation.
- React's reconciliation algorithm diffs the virtual terminal output and applies
  minimal changes, preventing flickering.
- The orchestrator never imports React or depends on rendering internals.

### React reconciliation in a terminal context

Ink uses React's reconciliation engine with Yoga (Flexbox) for layout. When
state updates arrive, React diffs the component tree and Ink applies only the
changed characters to the terminal via ANSI escape codes. This means:

- **No flickering**: Only changed regions are rewritten.
- **Efficient spinners**: The `Spinner` component updates its own small region
  without repainting the entire dashboard.
- **Stable layout**: Completed phase rows remain in place while active phases
  update below them.

## Pipeline phase state machine

The `ProgressState.phase` field drives which dashboard sections are rendered.
The `PIPELINE_PHASES` constant (`src/progress.tsx:474-540`) defines the ordered
phase sequence. During the `grouping` phase, the dashboard shows statistics from [heuristic grouping](../discovery-and-grouping/heuristic-grouping.md) or the [LLM grouping agent](../discovery-and-grouping/llm-grouping-agent.md). During [incremental runs](../incremental-generation/overview.md), the scoped file set affects which groups appear:

```mermaid
stateDiagram-v2
    [*] --> discovery
    discovery --> grouping
    grouping --> exploration
    exploration --> generation
    generation --> organization
    organization --> crossref
    crossref --> architecture
    architecture --> indexing
    indexing --> complete
    
    discovery --> error
    grouping --> error
    exploration --> error
    generation --> error
    organization --> error
    crossref --> error
    architecture --> error
    indexing --> error
    
    complete --> [*]
    error --> [*]
```

### How `phase` drives rendering

The `App` component (`src/progress.tsx:833-891`) uses the `phaseIndex()` helper
to determine each phase row's status:

| Condition | Phase row status | Visual indicator |
|---|---|---|
| Phase index < current phase index | `done` | Green checkmark |
| Phase index = current phase index | `active` | Cyan spinner |
| Phase index > current phase index | `pending` | Dim "Pending" text |
| `phase === "complete"` or `"error"` | All phases up to current shown as `done` | Summary rendered |

Conditional sub-dashboards appear based on the current phase:

- **`phase === "exploration"`**: The `ExplorationDashboard` component renders,
  showing per-group exploration progress with spinners for active groups and
  checkmarks for completed ones. See [Exploration Agent](../exploration-and-documentation/exploration-agent.md) for how these sessions are driven.
- **`phase === "generation"`**: The `GenerationDashboard` component renders,
  showing per-group generation progress. See [Documentation Agent](../exploration-and-documentation/documentation-agent.md) for the agents producing this output.
- **`phase === "complete"` or `"error"`**: The `Summary` component renders,
  showing total pages, failure count, elapsed time, and warnings.

## Component reference

### Auth prompt components

These components are rendered during the authentication flow.

#### AuthPrompt

First-run 4-option interactive select menu. Navigated with arrow keys + Enter.

| Option | Value | Description |
|---|---|---|
| Log in with a provider | `"oauth"` | Opens browser for OAuth flow |
| Enter an API key | `"api-key"` | Manual API key entry |
| Use free models | `"free"` | Select from OpenCode catalog |
| Exit | `"exit"` | Defer setup to later |

#### ApiKeyInput

Two-phase component for API key entry:

1. **Provider selection**: Arrow key navigation through available provider IDs.
2. **Key entry**: Text input with masking.

**How API key masking works** (`src/progress.tsx:208-211`): The component
maintains the full key in a `keyBuffer` state variable. For display, it shows
the first 4 characters in cleartext and replaces all subsequent characters with
bullet characters (`\u2022`). This allows the user to verify they are entering
the correct key (the prefix is typically a provider-specific identifier like
`sk-`) while keeping the sensitive portion hidden from shoulder-surfing or
terminal recordings.

The masking is implemented purely in the render path — the actual key value
stored in state is never modified. When the user presses Enter, the unmasked
`keyBuffer` is passed to the `onSubmit` callback.

#### OAuthProviderSelect

Arrow-key select menu for choosing an OAuth provider. Displays provider names
and triggers browser-based authentication on selection.

#### OAuthWaiting

Non-interactive waiting indicator shown after the browser opens for OAuth. It
displays the provider name, a fallback URL for manual navigation, and a waiting
message.

#### FreeModelPicker

Displays available free models from the OpenCode catalog with data retention
annotations. See [Shared Type Definitions -- FreeModelInfo](./shared-types.md#auth-types) for the underlying type. See also [Shared Type Definitions -- CLIOptions](./shared-types.md#clioptions) for the `--verbose` flag that controls log mode.

**Data retention classifications** (`src/progress.tsx:362-378`): Each free model
carries a `dataRetention` field (defined in `FreeModelInfo` at
`src/types.ts:57`). The `retentionAnnotation()` helper maps this to a
user-facing label and color:

| Classification | Display text | Color | Meaning |
|---|---|---|---|
| `"zero-retention"` | "Free · Zero data retention ✓" | Green | Provider does not retain submitted code |
| `"may-train"` | "Free · Data may be used for training ⚠" | Yellow | Provider may use code for model training |
| `"unknown"` | "Free · Data retention unknown" | Default | No retention policy information available |

The component also shows a prominent yellow warning about the `may-train`
classification and recommends zero-retention or paid providers for proprietary
code.

**How the auth prompt components are cleaned up**: The auth flow in `auth.ts`
renders these components using Ink's `render()` function, which returns an
`Instance` with an `unmount()` method. After the user makes a selection and the
callback fires, the calling code unmounts the Ink instance, which removes the
component tree and releases the stdin listener. This ensures no lingering input
handlers interfere with the subsequent pipeline dashboard.

### Dashboard components

#### Header

Displays `Hem v1.0.0 · {modelLabel}` at the top of the dashboard.

#### PhaseRow

Renders a single pipeline phase row with a status indicator:
- **Active**: Cyan `[label]` text with a spinning `dots` animation
- **Done**: Green `[label]` text with a checkmark
- **Pending**: Dim `[label]` text with "Pending"

#### GroupRow

Renders a single file group within the exploration or generation dashboard:
- **Generating**: Cyan spinner + group ID + "Generating..."
- **Completed**: Green checkmark + group ID + label
- **Failed**: Red cross + group ID + "Failed"
- **Queued**: Dim dot + dim group ID + "Queued"

#### ExplorationDashboard

Renders during the `exploration` phase. Shows a `GroupRow` for each entry in
`ProgressState.explorationStatuses`.

#### GenerationDashboard

Renders during the `generation` phase. Shows a `GroupRow` for each entry in
`ProgressState.groupStatuses`.

#### Summary

Renders after pipeline completion. Shows:
- Green message with page count and elapsed time on success
- Yellow message with success/total counts on partial failure
- Warning list if any warnings were recorded

## LogDashboard (non-TTY fallback)

The `LogDashboard` class (`src/progress.tsx:899-1046`) provides a non-interactive
alternative for piped output and CI environments.

### How it avoids duplicate log messages

The class maintains four `Set<string>` instances:

| Set | Purpose |
|---|---|
| `loggedGroupStarts` | Tracks groups that have been logged as "Starting" |
| `loggedGroupCompletions` | Tracks groups that have been logged as "Completed" or "Failed" |
| `loggedExplorationStarts` | Tracks explorations that have been logged as "Starting" |
| `loggedExplorationCompletions` | Tracks explorations that have been logged as "Completed" or "Failed" |

When `updateState()` is called with new `groupStatuses` or
`explorationStatuses`, the `logGroupChanges()` and `logExplorationChanges()`
methods iterate over the statuses and only emit a log line if the group ID is
not already in the corresponding Set. After logging, the ID is added to the Set.

This means:
- Each group's "Starting" message appears at most once.
- Each group's "Completed" or "Failed" message appears at most once.
- Rapid repeated `updateState()` calls with the same data produce no output.

### Phase transition logging

In non-verbose mode, phase transitions log a summary of the *previous* phase's
results (e.g., file counts after discovery, group counts after grouping). The
final `complete` or `error` state always logs a summary with page count and
elapsed time.

## Error handling

### What happens if Ink's render throws

If `inkRender()` at `src/progress.tsx:1071` throws (e.g., due to an unsupported
terminal), the error propagates to the caller (`renderDashboard()`), which is
invoked by the pipeline orchestrator. The orchestrator should catch this error
and either fall back to `LogDashboard` or abort with a clear error message.

Ink itself requires a terminal that supports ANSI escape codes. Common
environments where Ink works:
- macOS Terminal, iTerm2
- Linux terminal emulators (GNOME Terminal, Konsole, Alacritty, etc.)
- Windows Terminal, PowerShell
- tmux and screen sessions (with appropriate `TERM` settings)

Environments where Ink falls back to LogDashboard (non-TTY):
- CI runners (GitHub Actions, GitLab CI, Jenkins)
- Piped output (`hem | tee output.log`)
- Non-interactive SSH sessions without pseudo-TTY allocation

### Debugging Ink rendering issues

If terminal output appears garbled or truncated:

1. **Check `TERM` environment variable**: Ensure it is set correctly (e.g.,
   `xterm-256color`).
2. **Try verbose mode**: Run with `--verbose` to bypass Ink entirely and use
   plain log output.
3. **Check terminal width**: Very narrow terminals may cause layout overflow.
   Ink uses Yoga for Flexbox layout, which clips content at terminal boundaries.
4. **Verify no concurrent stdout writes**: If other code (e.g., `console.log`
   from agents) writes to stdout during Ink rendering, it can corrupt the
   display. Hem's architecture prevents this by confining agent output to
   OpenCode sessions (via the [session management layer](../exploration-and-documentation/session-management.md)), but custom modifications should avoid direct stdout writes.

### Testing Ink components without a TTY

Ink provides a `render()` function that can accept custom `stdout` and `stdin`
streams for testing. The recommended approach:

1. Use `ink-testing-library` which provides `render()` with captured output.
2. Assert on `lastFrame()` to check the rendered terminal output as a string.
3. Fire input events via the testing library's `stdin.write()` method.

The `LogDashboard` class is inherently testable without any TTY since it accepts
a `log` function parameter (defaulting to `console.log`) that can be replaced
with a mock.

## Related documentation

- [Overview](./overview.md) -- Layer architecture and module summary
- [Output Management](./output-management.md) -- File writing and TOC generation
- [Shared Type Definitions](./shared-types.md) -- `ProgressState`, `GroupStatus`,
  and other types consumed by the dashboard
- [Integration Reference](./integration-reference.md) -- Ink, ink-spinner,
  and React details
- [Authentication Overview](../authentication/overview.md) -- the auth flow that
  renders the `AuthPrompt`, `ApiKeyInput`, and `FreeModelPicker` components
- [Authentication Integration Reference](../authentication/integration-reference.md) --
  Ink component details and `renderAndWait` helper used by auth prompts
- [Cross-Reference Linking](../cross-references/overview.md) -- the `crossref`
  pipeline phase visualized as a phase row in the dashboard
- [Provider Abstraction Layer](../providers/overview.md) -- per-agent permission
  profiles that determine what agents can do during dashboard-visible phases
- [Pipeline Phases](../cli-and-pipeline/pipeline-phases.md) -- the numbered
  pipeline steps that drive the `phase` state machine in the dashboard
- [Search Index](../search-index/overview.md) -- search index used during the
  `grouping` phase, visible through dashboard progress updates
- [Session Management](../exploration-and-documentation/session-management.md) -- `SessionTracker` whose events drive `GroupStatus` transitions displayed in the dashboard
- [Exploration Agent](../exploration-and-documentation/exploration-agent.md) -- agent whose per-group progress is rendered by `ExplorationDashboard`
- [Documentation Agent](../exploration-and-documentation/documentation-agent.md) -- agent whose per-group progress is rendered by `GenerationDashboard`
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- agent driving the `organization` phase row
- [Index Agent](../post-processing/index-agent.md) -- agent driving the `indexing` phase row
- [Arbiter Agent](../inter-agent-communication/arbiter-agent.md) -- coordination agent active during the `organization` phase
- [Decision Queue](../inter-agent-communication/decision-queue.md) -- sequencing layer visible through timeout logs during organization
- [Heuristic Grouping](../discovery-and-grouping/heuristic-grouping.md) -- grouping module whose output populates the `grouping` phase statistics
- [File Discovery](../discovery-and-grouping/file-discovery.md) -- discovery phase that populates `totalFiles` in `ProgressState`
- [Incremental Generation](../incremental-generation/overview.md) -- how diff-scoping narrows the file set, affecting which groups appear in the dashboard
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- debugging issues visible during the `organization` phase in the dashboard
