# Per-Agent Permission Matrix

## What it is

Hem enforces a per-agent permission model that controls which tools each agent
can use. Every agent is identified by a string name (e.g., `hem-explore`,
`hem-doc`) and receives a distinct permission profile covering file editing,
shell command execution, and URL fetching. The permission system follows the
principle of least privilege: each agent gets only the capabilities it needs
for its specific role. The [Provider Contract](../agent-base-and-lifecycle/provider-contract.md) defines how agents specify their identity via `options.agent` at prompt time.

## Why it exists

Hem's agents serve fundamentally different purposes:

- **Exploration agents** need to read code but must never modify it.
- **Documentation agents** need to write markdown files but should not execute
  arbitrary commands.
- **Organization agents** need to delete files (executing arbiter decisions)
  in addition to writing.
- **Grouping agents** need filesystem inspection but no network access or
  file modification.

Without per-agent permissions, every agent would run with full capabilities,
risking accidental file modification during exploration or unintended network
access during grouping.

## The permission matrix

The following table shows the exact permissions for each agent across both
providers. The OpenCode provider configures these declaratively via the SDK's
config object (`src/providers/opencode.ts:300-335`). The Copilot provider
mirrors them imperatively via helper functions (`src/providers/copilot.ts:148-176`).

| Agent | Edit | Bash | Webfetch | Role |
|---|---|---|---|---|
| `hem-explore` | deny | read-only | allow | Codebase exploration and analysis |
| `hem-doc` | allow | read-only | allow | Documentation page generation |
| `hem-arch` | allow | read-only | allow | Architecture overview generation |
| `hem-index` | allow | read-only | allow | Index page generation |
| `hem-org` | allow | read-only + `rm` | allow | File organization and dedup (see [Decision Queue](../inter-agent-communication/decision-queue.md)) |
| `hem-xref` | allow | read-only | allow | Cross-reference linking (see [Parallel Orchestration](../cross-references/parallel-orchestration.md)) |
| `hem-group` | deny | read-only | deny | File grouping analysis |
| (default) | deny | deny | deny | Unknown agents get nothing |

### Read-only bash commands

The `READ_ONLY_BASH` constant (`src/providers/opencode.ts:40-54`) defines the
exact set of shell commands available to agents with read-only bash access:

| Command Pattern | Purpose |
|---|---|
| `cat *` | Read file contents |
| `head *` | Read file beginning |
| `tail *` | Read file ending |
| `grep *` | Search file contents |
| `find *` | Find files by name/attributes |
| `ls *` | List directory contents |
| `wc *` | Count lines/words/characters |
| `file *` | Detect file type |
| `tree *` | Display directory tree |
| `du *` | Disk usage analysis |
| `git status *` | Check repository status |
| `git diff *` | View uncommitted changes |
| `*` (catch-all) | **deny** -- all other commands blocked |

The catch-all `"*": "deny"` rule blocks any command not explicitly listed.
Pattern matching follows the OpenCode permission system's wildcard rules: `*`
matches zero or more characters.

### Organization agent extended commands

The `ORG_AGENT_BASH` constant (`src/providers/opencode.ts:62-65`) extends
`READ_ONLY_BASH` with one additional command:

| Command Pattern | Purpose |
|---|---|
| `rm *` | Delete files (for arbiter DELETE decisions) |

This allows organization workers to delete files when executing arbiter
decisions, instead of writing empty content as a deletion proxy.

## How permissions are enforced

### OpenCode provider

The OpenCode SDK enforces permissions natively through its configuration system.
The global `permission` block denies all actions:

```
permission: {
  edit: "deny",
  bash: "deny",
  webfetch: "deny"
}
```

Per-agent overrides in the `agent` block selectively re-enable capabilities.
When a prompt includes `{ agent: "hem-doc" }`, the SDK applies the `hem-doc`
permission profile to all tool calls in that session.

The SDK uses a "last matching rule wins" evaluation order for bash patterns.
Since the catch-all `"*": "deny"` appears last in the `READ_ONLY_BASH` object,
it blocks everything not explicitly allowed. This follows the OpenCode
permission system documented at [opencode.ai/docs/permissions](https://opencode.ai/docs/permissions).

### Copilot provider

The Copilot SDK uses an `onPermissionRequest` callback for runtime permission
decisions. The callback receives a `PermissionRequest` with a `kind` field
(`shell`, `write`, `url`, `mcp`, `read`, `custom-tool`) and returns either
`{ kind: "approved" }` or `{ kind: "denied-by-rules" }`.

Three helper functions map agent names to permission decisions:

- **`agentAllowsEdit(name)`** (`src/providers/copilot.ts:148-155`):
  Returns `true` for `hem-doc`, `hem-arch`, `hem-index`, `hem-org`, `hem-xref`.
  Returns `false` for `hem-explore`, `hem-group`, and unknown agents.

- **`agentAllowsShell(name, command)`** (`src/providers/copilot.ts:161-167`):
  Checks `isReadOnlyCommand(cmd)` first (returns `true` if the command base
  matches the read-only set). For `hem-org`, additionally allows `rm`.
  Returns `false` for all other commands.

- **`agentAllowsWebfetch(name)`** (`src/providers/copilot.ts:173-175`):
  Returns `false` for `hem-group`. Returns `true` for all others.

### Parity guarantees

Both implementations must produce identical permission decisions for the same
agent and tool combination. Any drift between them would create security or
behavioral inconsistencies. The parity is maintained by:

1. Both derive from the same conceptual permission matrix (documented above).
2. The Copilot provider's helper functions explicitly reference OpenCode's
   permission constants in their JSDoc comments.
3. The `isReadOnlyCommand()` function in the Copilot provider mirrors the
   exact command set from `READ_ONLY_BASH`.

There is currently no automated test that verifies parity between the two
implementations. If new agents are added or existing permissions change, both
files must be updated in lockstep.

## How agents specify their identity

Agents pass their name via the `options.agent` parameter when calling
`provider.prompt()`:

```ts
const result = await provider.prompt(sessionId, promptText, { agent: "hem-doc" });
```

For the OpenCode provider, this agent name is forwarded to the SDK's
`promptAsync()` body as the `agent` field, which activates the corresponding
permission profile.

For the Copilot provider, the agent name is stored in the session's
`AgentContext` before the prompt is sent. The permission handler reads this
context for every subsequent tool permission request within that session.

The agent name is set once per session (the first `prompt()` call that includes
an agent name). Subsequent calls to the same session do not change the agent
context -- the `if (!meta.agentContext.name)` guard prevents overwriting.

## External directory access

Both providers grant `external_directory: "allow"` to writing agents (hem-doc,
hem-arch, hem-index, hem-org, hem-xref) via the `writingAgentPermission` and
`orgAgentPermission` objects in `src/providers/opencode.ts:257-271`. This allows
these agents to write to the documentation destination directory, which may be
outside the project root. The Copilot provider handles this implicitly through
the `workingDirectory` session config.

## Related documentation

- [Provider Abstraction Overview](./overview.md) -- Architecture and interface design
- [Provider Contract](../agent-base-and-lifecycle/provider-contract.md) -- the `Provider` interface that agents depend on
- [OpenCode Provider](./opencode-provider.md) -- How permissions are configured declaratively
- [Copilot Provider](./copilot-provider.md) -- How permissions are enforced imperatively
- [SSE Events and Broadcast Relay](./sse-events.md) -- Inter-agent communication
- [Model Resolution](../authentication/model-resolution.md) -- how the resolved model determines which provider (and permission enforcement) is used
- [Shared Type Definitions](../terminal-ui-and-progress/shared-types.md) -- `AgentPermissionConfig` type definition
- [Troubleshooting](./troubleshooting.md) -- Permission-related issues
