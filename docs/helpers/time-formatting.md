# Time Formatting

The `src/helpers/format.ts` module exports a single function for converting
elapsed time into a human-readable string. It is used by the terminal UI
dashboard to display how long pipeline phases and individual sessions have
been running.

## Function

### `formatElapsed(startMs, endMs)`

Formats the difference between two timestamps as a compact human-readable
string.

**Source**: `src/helpers/format.ts:5`

**Signature**: `formatElapsed(startMs: number, endMs: number): string`

**How it works**:

1. Compute `totalSeconds = Math.round((endMs - startMs) / 1000)`
2. If under 60 seconds, return `"Ns"` (e.g., `"42s"`)
3. Otherwise, return `"Nm Ns"` (e.g., `"3m 12s"`)

**Examples**:

| `endMs - startMs` | Output |
|---|---|
| 5000 | `"5s"` |
| 42000 | `"42s"` |
| 90000 | `"1m 30s"` |
| 192000 | `"3m 12s"` |

**Consumer**: `src/progress.tsx:24` -- imported and used at
`progress.tsx:980` and `progress.tsx:1194` to display elapsed time for
completed pipeline phases and individual group sessions.

## Relationship to `formatElapsedCompact` in `session.ts`

A near-identical function named `formatElapsedCompact` exists at
`src/session.ts:190`. The two functions differ only in their API:

| | `formatElapsed` | `formatElapsedCompact` |
|---|---|---|
| **Location** | `helpers/format.ts:5` | `session.ts:190` |
| **Parameters** | `(startMs, endMs)` | `(ms)` |
| **Input** | Two timestamps | Single duration in ms |
| **Scope** | Exported (public) | Module-private (not exported) |
| **Output format** | Identical | Identical |

The core formatting logic is the same in both:

- `formatElapsed` computes `(endMs - startMs) / 1000` and rounds
- `formatElapsedCompact` computes `ms / 1000` and rounds

**Why the duplication exists**: The API difference explains the duplication.
`formatElapsed` takes a start/end timestamp pair, which is the natural API
for the progress dashboard (which tracks `startedAt` and `completedAt`
timestamps). `formatElapsedCompact` takes a single millisecond duration,
which is the natural API for the session tracker (which computes
`now - entry.startedAt` inline).

**Could one wrap the other?** Yes. `formatElapsedCompact(ms)` is equivalent
to `formatElapsed(0, ms)`. Alternatively, `formatElapsed` could be
refactored to accept either a duration or a timestamp pair via overloading.
This is a minor code hygiene issue rather than a functional problem. The
duplication does not create divergence risk because both implementations are
trivial (under 10 lines each).

## Related documentation

- [Shared Helpers Overview](shared-helpers-overview.md)
- [String Transformations](string-transformations.md)
- [Path Validation and Resolution](path-validation.md)
- [LLM Response Parsing](llm-response-parsing.md)
- [Session Tracker](../agent-base-and-lifecycle/session-tracker.md) -- defines
  the `formatElapsedCompact` function that duplicates this module's logic
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) --
  primary consumer of `formatElapsed()` for displaying pipeline phase durations
