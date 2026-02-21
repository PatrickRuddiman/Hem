# TSG: Terminal UI Issues

This guide covers diagnosis and resolution for terminal rendering problems in
Hem's Ink-based dashboard, including non-TTY environments, garbled output, and
performance issues.

## No interactive dashboard in CI/CD or piped output

### Symptom

When running Hem in a CI/CD pipeline or piping output (e.g.,
`hem generate | tee log.txt`), the interactive dashboard does not appear.
Instead, plain log lines are printed.

### Explanation

This is expected behavior. The `renderDashboard()` function at
[`src/progress.tsx:1060-1088`](../../src/progress.tsx) checks
`process.stdout.isTTY` at line 1061. When stdout is not a TTY (piped,
redirected, or in most CI environments), Hem automatically falls back to the
`LogDashboard` class.

The `LogDashboard` produces sequential log lines:

```
[discovery] Found 42 files (3 binary skipped)
[grouping] 8 groups (5 feature, 3 layer)
[exploration] Starting Authentication & Preferences...
[exploration] Completed Authentication & Preferences
[generation] Starting Authentication & Preferences...
[generation] Completed Authentication & Preferences
Done: 8 pages generated in 2m 15s
```

### When this is a problem

If you are running in a terminal that Hem doesn't recognize as a TTY, you can
verify:

```sh
node -e "console.log(process.stdout.isTTY)"
# Expected in real terminal: true
# Expected when piped: undefined
```

Some terminal emulators or multiplexers (tmux, screen) may not properly
advertise TTY status.

### Force log mode

The `verbose` flag forces log mode regardless of TTY status:

```sh
npx hem --verbose
```

## Garbled output with interactive auth prompts in non-TTY

### Symptom

Auth prompts (rendered via Ink) produce escape sequences or garbled text when
not running in a real terminal.

### Diagnosis

Auth prompts use `renderAndWait()` at
[`src/auth.ts:614-628`](../../src/auth.ts), which always creates an Ink render
instance regardless of TTY status. Unlike the dashboard (which has a log
fallback), auth prompts require interactive input and have no non-TTY
alternative.

### Resolution

For non-interactive environments, bypass the auth prompt entirely by using
environment variables and the `--model` flag:

```sh
export ANTHROPIC_API_KEY="sk-..."
npx hem --model anthropic/claude-sonnet-4
```

Or pre-configure by running the auth flow interactively once:

```sh
# Run once in an interactive terminal
npx hem auth login
# Subsequent runs in CI use the saved preferences
npx hem
```

## Spinner rendering issues

### Symptom

The spinner shows as boxes, question marks, or garbled characters instead of the
animated dots pattern.

### Diagnosis

Hem uses the `"dots"` spinner type from ink-spinner, which renders braille
characters (⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏). These require Unicode support in the terminal.

### Resolution

1. **Ensure UTF-8 locale**:
   ```sh
   echo $LANG
   # Should contain "UTF-8", e.g., "en_US.UTF-8"
   ```

2. **Use a Unicode-capable terminal**: Windows Terminal, iTerm2,
   gnome-terminal, and most modern terminals support Unicode. Legacy terminals
   (e.g., PuTTY with default settings) may need configuration.

3. **Check font support**: The terminal font must include braille characters.
   Monospace fonts like "Cascadia Code", "JetBrains Mono", "Fira Code", and
   "Menlo" all support them.

This is a cosmetic issue only. The pipeline runs correctly regardless of
spinner rendering.

## Slow dashboard updates during parallel generation

### Symptom

The dashboard feels sluggish or lags when many groups are being generated
simultaneously.

### Diagnosis

Each `updateState()` call triggers a React re-render of the entire `App`
component tree. With many groups (20+), the Ink renderer must re-layout and
redraw all `GroupRow` components on every update.

### Resolution

1. **Reduce concurrency**: Use a lower `--concurrency` value to limit parallel
   sessions:
   ```sh
   npx hem --concurrency 3
   ```

2. **Use verbose mode**: The `LogDashboard` has no rendering overhead:
   ```sh
   npx hem --verbose
   ```

3. **This is rarely an actual issue**: Ink uses Yoga for layout, which handles
   dozens of simple text rows efficiently. Perceived slowness is more likely
   from the LLM API response times than the UI rendering.

## Dashboard state not updating

### Symptom

The dashboard appears frozen, showing the same phase status indefinitely.

### Diagnosis

The `App` component exposes its state setter via the `onStateRef` callback
pattern at [`src/progress.tsx:822-827`](../../src/progress.tsx). If the
callback was not properly captured, `updateState()` calls become no-ops.

Check whether:

1. The `stateUpdater` variable in `renderDashboard()` was assigned (line 1069).
2. The Ink instance rendered successfully (no errors from `inkRender()`).

### Resolution

1. Check stderr for React rendering errors.
2. Try running with `--verbose` to use the `LogDashboard` instead, which does
   not depend on the React render lifecycle.
3. If the issue persists, it may indicate a pipeline hang rather than a UI
   issue. Check for stuck LLM API calls or exhausted concurrency limits.

## Duplicate log messages in LogDashboard

### Symptom

In verbose/piped mode, some group status changes appear to be logged more than
once.

### Diagnosis

The `LogDashboard` uses `Set<string>` objects to track logged events:

- `loggedGroupStarts` / `loggedGroupCompletions` for generation
- `loggedExplorationStarts` / `loggedExplorationCompletions` for exploration

Each group ID is added to the Set after its first log, preventing duplicates.
If duplicates appear, it may indicate:

1. Two groups have the same `groupId` (a grouping bug).
2. The `updateState()` call is creating new `GroupStatus` objects with different
   identity but the same content.

### Resolution

Check that group IDs are unique in the pipeline output. This is typically a
data issue rather than a UI issue.

## Related pages

- [Terminal UI & Dashboard](../authentication-and-preferences/terminal-ui.md)
- [Auth Troubleshooting TSG](./auth-troubleshooting.md)
- [Zen Catalog Failures TSG](./zen-catalog-failures.md)
