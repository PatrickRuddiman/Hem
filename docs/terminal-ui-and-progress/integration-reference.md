# Integration Reference

This page documents the external libraries and Node.js APIs used by Hem's
terminal UI and output management layer, with operational guidance for each.

## Ink (Terminal UI Framework)

- **Source locations**: `src/progress.tsx:20`, `src/progress.tsx:1071`
- **Official docs**: [github.com/vadimdemedes/ink](https://github.com/vadimdemedes/ink)
- **Version**: Ink 5.x (React-based CLI renderer)

### What Ink does in Hem

Ink is React for the terminal. It uses [Yoga](https://github.com/facebook/yoga)
(Facebook's Flexbox engine) to compute layout, and renders components as ANSI
escape sequences. Hem uses Ink to render:

- Interactive [auth prompts](../authentication/overview.md) (arrow-key navigation, text input)
- The [pipeline progress dashboard](./progress-dashboard.md) (phase rows, group status, spinners)
- The final summary

### How to debug Ink rendering issues

If terminal output looks garbled or truncated:

1. **Run with `--verbose`**: This bypasses Ink entirely and uses the
   [`LogDashboard`](./progress-dashboard.md#logdashboard-non-tty-fallback) fallback, which outputs plain text log lines. If verbose mode
   works correctly, the issue is Ink-specific.

2. **Check your `TERM` variable**: Ink relies on ANSI escape codes. Ensure
   `TERM` is set to a value that supports them (e.g., `xterm-256color`,
   `screen-256color`). Run `echo $TERM` to check.

3. **Check terminal width**: Ink uses Yoga for Flexbox layout. If the terminal
   is very narrow (< 40 columns), component text may be truncated. Resize the
   terminal or use verbose mode.

4. **Look for concurrent stdout writes**: Ink manages the entire stdout stream.
   If other code calls `console.log()` while Ink is rendering, it will corrupt
   the display. Hem prevents this by routing all agent output through [OpenCode
   sessions](../exploration-and-documentation/session-management.md), but custom modifications should avoid direct stdout writes during
   dashboard rendering.

5. **Check for stale Ink processes**: If a previous Hem run was killed
   (Ctrl+C during rendering), the terminal may be left in a bad state. Run
   `reset` or `tput reset` to restore normal terminal behavior.

### Supported terminal environments

Ink works in any environment that supports ANSI escape codes:

| Environment | Status | Notes |
|---|---|---|
| macOS Terminal | Supported | Full color and Unicode support |
| iTerm2 | Supported | Best experience with 256-color |
| Linux terminal emulators | Supported | GNOME Terminal, Konsole, Alacritty, kitty |
| Windows Terminal | Supported | Full ANSI support since Windows 10 |
| PowerShell | Supported | With Windows Terminal or ConEmu |
| tmux | Supported | Set `TERM=screen-256color` |
| screen | Supported | Set `TERM=screen-256color` |
| CI runners | Fallback to LogDashboard | Non-TTY detected automatically |
| Piped output | Fallback to LogDashboard | Non-TTY detected automatically |
| cmd.exe (legacy) | Limited | ANSI support depends on Windows version |

### How to test Ink components without a real TTY

Ink provides `ink-testing-library` for automated testing:

```typescript
import { render } from "ink-testing-library";
import { PhaseRow } from "./progress.js";

const { lastFrame } = render(
    <PhaseRow label="discovery" description="Found 42 files" status="done" />
);

// lastFrame() returns the rendered terminal output as a string
expect(lastFrame()).toContain("[discovery]");
expect(lastFrame()).toContain("Found 42 files");
```

The [`LogDashboard`](./progress-dashboard.md#logdashboard-non-tty-fallback) class is testable without any TTY — inject a mock `log`
function:

```typescript
const messages: string[] = [];
const dashboard = new LogDashboard(initialState, (msg) => messages.push(msg));
dashboard.updateState({ phase: "grouping" });
expect(messages).toContain("[discovery] Found 42 files");
```

### What happens if Ink conflicts with other stdout writes

Ink takes exclusive control of stdout during rendering. If `console.log()` is
called while an Ink instance is active, the output will appear in the Ink render
area and be overwritten on the next render cycle, causing text to flash briefly
and disappear.

Hem avoids this by:

1. Never calling `console.log()` during dashboard rendering.
2. Routing all agent output through OpenCode sessions (separate processes).
3. Using the `LogDashboard` fallback in verbose mode, which does not use Ink.

If you need to log debug information during development, write to stderr instead:
`console.error("debug:", data)`.

## ink-spinner

- **Source locations**: `src/progress.tsx:21`, `src/progress.tsx:607`,
  `src/progress.tsx:636`
- **Official docs**: [github.com/vadimdemedes/ink-spinner](https://github.com/vadimdemedes/ink-spinner)
- **Version**: ink-spinner 5.x

### What ink-spinner does in Hem

The [`Spinner`](./progress-dashboard.md#grouprow) component provides animated loading indicators in the dashboard.
Hem uses the `dots` spinner type, which cycles through `⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏`.

### Available spinner types

ink-spinner uses [cli-spinners](https://github.com/sindresorhus/cli-spinners)
for its animation collection. To change the spinner style, modify the `type`
prop on `<Spinner>` components in `src/progress.tsx`. Available types include:

| Type | Animation | Interval |
|---|---|---|
| `dots` (default) | `⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏` | 80ms |
| `line` | `-\|/` | 130ms |
| `arc` | `◜◠◝◞◡◟` | 100ms |
| `bouncingBar` | `[    ] [=   ] [==  ]...` | 80ms |
| `clock` | `🕐🕑🕒...` | 100ms |

See the full list at [cli-spinners](https://github.com/sindresorhus/cli-spinners).

### Performance impact

The `dots` spinner updates every 80ms, which means approximately 12 terminal
writes per second per spinner. With Ink's differential rendering (only changed
characters are rewritten), this has negligible performance impact even in
long-running pipelines. Ink batches multiple spinner updates into single terminal
writes when they occur within the same React render cycle.

For pipelines with many concurrent groups (10+), each active group shows a
spinner. Even with 10 simultaneous spinners, the terminal write overhead is
minimal because:

1. Ink's Yoga layout engine only recomputes affected rows.
2. ANSI cursor positioning allows updating individual characters.
3. The spinner text itself is only 1-2 characters wide.

## React (Ink's rendering engine)

- **Source location**: `src/progress.tsx:19`
- **Official docs**: [react.dev](https://react.dev/)
- **Version**: React 18.x

### Version compatibility with Ink

Ink 5.x requires React 18.x. The key compatibility constraint is that Ink
uses React's reconciler API (`react-reconciler`), which is version-locked to the
React major version. Using React 19.x or higher with Ink 5.x will cause runtime
errors.

Hem's `package.json` pins React 18 as a dependency to prevent accidental
upgrades.

### How React reconciliation works in a terminal

React's reconciliation algorithm operates identically in the terminal as in the
browser, but the "DOM" being updated is a terminal character grid instead of
HTML elements:

1. **Virtual tree diffing**: When `setState` is called, React diffs the previous
   and next virtual component trees (see [state update mechanism](./progress-dashboard.md#state-update-mechanism)).
2. **Yoga layout**: Changed components trigger Yoga layout recomputation for
   affected branches.
3. **Terminal patch**: Ink translates layout changes into ANSI escape sequences
   that move the cursor and write only the changed characters.

**Does reconciliation cause flickering?** No. Because Ink writes only changed
characters (not the entire screen), updates are imperceptible to the human eye.
The Yoga layout engine ensures that component positions remain stable even as
content changes (e.g., a group status transitioning from "Generating..." to a
checkmark).

## fast-glob

- **Source location**: `src/output.ts:25`
- **Official docs**: [github.com/mrmlnc/fast-glob](https://github.com/mrmlnc/fast-glob)
- **Version**: fast-glob 3.x

### What fast-glob does in Hem

fast-glob is used by `scanDocFiles()` in `src/output.ts:123-141` to discover
all `.md` files in the destination directory. This file list feeds the [TOC
generator](./output-management.md#table-of-contents-generation) and post-processing agents (see [Architecture and Index Generation](../post-processing/overview.md) and [Organization Agent](../inter-agent-communication/organization-agent.md)). The [string transformations](../helpers/string-transformations.md) module converts discovered file paths to display titles for the TOC.

### How fast-glob handles symlinks

By default, fast-glob follows symbolic links (`followSymbolicLinks: true`).
In Hem's `scanDocFiles()` usage:

- **Symlinked `.md` files**: Included in results (resolved to their target).
- **Symlinked directories**: Traversed recursively.
- **Broken symlinks**: Silently skipped — fast-glob suppresses `ENOENT` errors
  by default.
- **Circular symlinks**: fast-glob detects and avoids circular references.

### Performance characteristics

fast-glob uses `@nodelib/fs.walk` for filesystem traversal with these
performance characteristics:

| Directory size | Expected scan time | Notes |
|---|---|---|
| < 100 files | < 5ms | Typical Hem output |
| 100-1000 files | 5-50ms | Large documentation sets |
| 1000+ files | 50-500ms | Unusual for documentation |

The scan is I/O-bound, not CPU-bound. SSD storage makes the operation
effectively instant for typical documentation outputs.

### How to exclude specific patterns

Hem's `scanDocFiles()` does not currently expose an exclude mechanism. To add
exclusions, modify the `fg()` call in `src/output.ts:129` (see [Output Management -- File Scanning](./output-management.md#file-scanning)) to include an
`ignore` option:

```typescript
const files = await fg("**/*.md", {
    cwd: absoluteDestination,
    absolute: false,
    onlyFiles: true,
    dot: false,
    ignore: ["**/draft-*.md", "**/wip/**"],
});
```

fast-glob's `ignore` option accepts the same glob patterns as the main pattern
parameter.

## Node.js fs (filesystem operations)

- **Source location**: `src/output.ts:24`
- **Official docs**: [nodejs.org/api/fs.html](https://nodejs.org/api/fs.html)

### What Node.js fs does in Hem

The output module imports these specific functions from `node:fs/promises`:

| Function | Usage | Location |
|---|---|---|
| `mkdir` | Create destination directory | `src/output.ts:55` |
| `writeFile` | Write `index.md` and `architecture.md` | `src/output.ts:365`, `src/output.ts:382` |
| `readdir` | List directory contents during cleanup | `src/output.ts:406` |
| `rmdir` | Remove empty directories | `src/output.ts:422` |

### Filesystem permissions required

| Operation | Required permission | Error on failure |
|---|---|---|
| `mkdir({ recursive: true })` | Write + execute on parent | `EACCES` or `EROFS` |
| `writeFile(path, content, "utf-8")` | Write on directory | `EACCES` or `EROFS` |
| `readdir(dir)` | Read + execute on directory | `EACCES` |
| `rmdir(dir)` | Write on parent directory | `EACCES` or `ENOTEMPTY` |

### Behavior on read-only filesystems

If the destination is on a read-only filesystem:

- `mkdir` throws `EROFS` (Read-only file system). This error propagates to the
  CLI entry point, which reports it and exits.
- The pipeline cannot proceed without write access to the destination.

### File encoding

All documentation files are written with explicit `"utf-8"` encoding. This is
specified in the `writeFile()` call at `src/output.ts:365`. Node.js defaults to
`"utf-8"` for string writes, but Hem specifies it explicitly for clarity and
to prevent issues if the Node.js default changes in a future version.

## Related documentation

- [Overview](./overview.md) -- Layer architecture and module summary
- [Progress Dashboard](./progress-dashboard.md) -- Ink component details
- [Output Management](./output-management.md) -- fast-glob and fs usage in
  context
- [Shared Type Definitions](./shared-types.md) -- Types consumed by the
  integrations documented here
- [File Discovery](../discovery-and-grouping/file-discovery.md) -- Also uses
  fast-glob for source file scanning with similar configuration
- [Discovery Integration Reference](../discovery-and-grouping/integration-reference.md) --
  Integration details for the discovery layer (fast-glob, p-limit, OpenCode SDK)
- [String Transformations](../helpers/string-transformations.md) -- `dirToHeading` and
  `fileToTitle` used to convert scanned file paths into TOC entries
- [Post-Processing Overview](../post-processing/overview.md) -- Architecture and
  index agents that consume the scanned file list
- [Session Management](../exploration-and-documentation/session-management.md) --
  `promptAndWait()` and SSE subscription used by agents whose output Ink renders
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- debugging
  broadcast and SSE relay issues that surface during Ink-rendered pipeline phases
