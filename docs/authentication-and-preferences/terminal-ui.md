# Terminal UI & Dashboard

The `src/progress.tsx` module provides Hem's terminal user interface using
[Ink](https://github.com/vadimdemedes/ink), a React renderer for the command
line. It serves two roles: rendering interactive auth prompts during onboarding,
and displaying the real-time pipeline progress dashboard during documentation
generation.

## Why Ink?

Ink brings React's component model to the terminal, enabling interactive UIs
with keyboard navigation, real-time state updates, and Flexbox-based layout via
Yoga. Hem uses Ink because the pipeline has multiple concurrent operations
(exploration, generation, post-processing) whose status must update in place
rather than scrolling the terminal.

## Dual-mode rendering architecture

The dashboard has two rendering modes, selected automatically at startup:

```mermaid
flowchart TD
    A[renderDashboard called] --> B{process.stdout.isTTY && !verbose?}
    B -->|yes| C[Ink React App]
    B -->|no| D[LogDashboard]

    C --> C1[Interactive multi-line display]
    C1 --> C2[Phase rows with spinners]
    C2 --> C3[Per-group status with live updates]
    C3 --> C4[Final summary with timing]

    D --> D1[Line-by-line log output]
    D1 --> D2[Phase transition messages]
    D2 --> D3[Group start/completion messages]
    D3 --> D4[Final summary line]

    C --> E[Both share: DashboardHandle interface]
    D --> E
    E --> F[updateState + waitUntilExit]
```

### TTY mode (Interactive Ink dashboard)

When `process.stdout.isTTY` is `true` and `verbose` is not set,
`renderDashboard()` at [`src/progress.tsx:1060-1088`](../../src/progress.tsx)
creates an Ink render instance with the `App` component. The orchestrator
receives a `DashboardHandle` with:

- `updateState(partial)`: Merges partial state into the React component's state,
  triggering a re-render.
- `waitUntilExit()`: Returns Ink's built-in promise that resolves when the
  component tree unmounts.

### Non-TTY mode (LogDashboard)

When stdout is piped (e.g., `hem generate | tee log.txt`) or in CI/CD
environments, `process.stdout.isTTY` is falsy. The `LogDashboard` class at
[`src/progress.tsx:899-1046`](../../src/progress.tsx) provides the same
`DashboardHandle` interface but outputs plain log lines via `console.log`.

The `verbose` flag also forces log mode regardless of TTY status.

## How the App component exposes state to the orchestrator

The `App` component at [`src/progress.tsx:819-892`](../../src/progress.tsx) uses
a callback pattern to expose its state setter:

1. `App` receives `onStateRef` as a prop.
2. Inside the component, `useCallback` wraps the state merger:
   ```
   const setterRef = useCallback(
     (partial: Partial<ProgressState>) => {
       setState((prev) => ({ ...prev, ...partial }));
     },
     [],
   );
   ```
3. `useEffect` calls `onStateRef(setterRef)` once on mount, passing the setter
   to the outer scope.
4. `renderDashboard()` captures this setter in a closure variable and exposes it
   through the `DashboardHandle.updateState` method.

This pattern avoids requiring the orchestrator to manage React refs directly.
The `useCallback` with an empty dependency array ensures the setter identity is
stable across re-renders, preventing unnecessary effect re-runs.

### Performance considerations

Frequent `updateState` calls (e.g., during parallel generation sessions) each
trigger a React re-render of the entire component tree. This is acceptable
because:

- The Ink component tree is shallow (Header + PhaseRows + optional dashboard +
  optional Summary).
- Ink uses Yoga for layout, which is fast for simple Flexbox calculations.
- State updates are batched by React's default batching behavior.

For very large codebases with many groups, the generation dashboard may display
20+ `GroupRow` components simultaneously, but this remains within Ink's
performance envelope since each row is a simple text line.

## Auth prompt components

### AuthPrompt

The first-run selector at [`src/progress.tsx:79-125`](../../src/progress.tsx)
renders four options using arrow key navigation:

1. **Log in with a provider (recommended)** -- Opens browser for OAuth
2. **Enter an API key** -- Manual key entry
3. **Use free models** -- Zen catalog, no account needed
4. **Exit** -- Defer setup

Uses Ink's `useInput` hook for keyboard handling (up/down arrows + Enter).

### ApiKeyInput

Two-phase component at [`src/progress.tsx:147-235`](../../src/progress.tsx):

1. **Provider selection**: Arrow key list of available providers.
2. **Key entry**: Character-by-character input with masking.

**API key masking**: The component shows the first 4 characters of the key in
plaintext followed by bullet characters (`•`) for the remainder
([`src/progress.tsx:208-211`](../../src/progress.tsx)). This lets users verify
they're pasting the right key prefix without exposing the full key in terminal
scrollback:

```
  ❯ sk-pr••••••••••••••••••••_
```

### OAuthProviderSelect

Provider picker at [`src/progress.tsx:258-305`](../../src/progress.tsx).
Shows available providers with a note that authentication will open the browser.

### OAuthWaiting

Status display at [`src/progress.tsx:320-346`](../../src/progress.tsx) shown
while waiting for the browser OAuth flow to complete. Displays the authorization
URL as a fallback if the browser doesn't open automatically.

### FreeModelPicker

Model selector at [`src/progress.tsx:383-456`](../../src/progress.tsx) with
data retention annotations:

- **Green** (✓): `"zero-retention"` -- safe for proprietary code
- **Yellow** (⚠): `"may-train"` -- data may be used for training during free
  period
- **No color**: `"unknown"` -- retention policy not determined

Includes a warning banner about training-eligible models and a note that free
model availability is fetched live.

## Pipeline dashboard components

### PhaseRow

Renders a single phase at [`src/progress.tsx:590-614`](../../src/progress.tsx)
with three visual states:

| Status | Indicator | Description |
|---|---|---|
| `"active"` | Cyan spinner (dots type) | Currently executing |
| `"done"` | Green checkmark (✓) | Completed |
| `"pending"` | Dimmed "Pending" text | Not yet started |

### GroupRow

Renders a single file group at
[`src/progress.tsx:629-683`](../../src/progress.tsx) with four states:

| Status | Indicator |
|---|---|
| `"generating"` | Cyan dots spinner + "Generating..." |
| `"completed"` | Green ✓ + group label |
| `"failed"` | Red ✗ + "Failed" |
| `"queued"` | Dimmed dot + "Queued" |

### ExplorationDashboard and GenerationDashboard

Container components that render `GroupRow` entries for their respective phases.
Both appear conditionally only when their phase is active and groups have been
created.

### Summary

Final report at [`src/progress.tsx:770-804`](../../src/progress.tsx) showing:

- Success: "✓ Documentation generated (N pages, elapsed)"
- Partial failure: "⚠ Documentation generated with errors (success/total pages,
  elapsed)"
- Any accumulated warnings

### Spinner behavior

Hem uses the `"dots"` spinner type from
[ink-spinner](https://github.com/vadimdemedes/ink-spinner), which uses the
[cli-spinners](https://github.com/sindresorhus/cli-spinners) library. The dots
spinner renders a cycling sequence of braille characters (⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏) that
works well across most terminal emulators including macOS Terminal, iTerm2,
Windows Terminal, and common Linux terminals. The animation cycle runs at ~80ms
intervals.

For long-running phases (e.g., generation with many groups), the spinner
provides visual feedback that the process is alive without producing scrolling
output. Since Ink redraws in place, the spinner has negligible performance
impact.

## How LogDashboard ensures exactly-once logging

The `LogDashboard` at [`src/progress.tsx:899-1046`](../../src/progress.tsx)
tracks which events have already been logged using `Set<string>` objects:

- `loggedGroupStarts`: Group IDs that have transitioned to `"generating"`.
- `loggedGroupCompletions`: Group IDs that have transitioned to `"completed"` or
  `"failed"`.
- `loggedExplorationStarts`: Exploration group IDs that started.
- `loggedExplorationCompletions`: Exploration group IDs that finished.

On each `updateState()` call, the dashboard iterates through the current status
arrays and logs a message only if the group ID is not already in the relevant
Set. After logging, the ID is added to the Set. This guarantees each status
change is logged exactly once, even if `updateState()` is called multiple times
with the same group in the same state (which happens because partial state
merging preserves previous entries).

Phase transitions are logged by comparing `partial.phase` against the previous
phase and outputting a summary line (e.g., file count for discovery, group
count for grouping).

## Related pages

- [Overview](./overview.md)
- [Authentication Deep Dive](./authentication.md)
- [Type Reference](./type-reference.md)
- [Terminal UI Issues TSG](../tsgs/terminal-ui-issues.md)
