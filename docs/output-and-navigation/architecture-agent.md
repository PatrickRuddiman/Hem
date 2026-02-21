# Architecture Agent

The `ArchitectureAgent` is an LLM-driven post-processing agent that generates
`architecture.md` — a system-wide overview document with Mermaid diagrams that
synthesizes exploration findings from all file groups into a single mental model
of the entire project.

## Why it exists

After individual documentation pages have been generated for each file group,
readers need a high-level entry point that explains what the system is, how
components relate to each other, and what cross-cutting concerns exist. The
architecture overview serves this purpose by reading all generated documentation
and exploration findings, then producing a synthesized document that links to
detail pages rather than duplicating their content.

## How it works

### Session lifecycle

1. **Prompt construction**: `ArchitectureAgent.buildPrompt()` assembles a
   detailed prompt containing the project name, source root, destination path,
   all exploration findings, all file group summaries, and the paths of all
   previously generated documentation files.

2. **Session creation**: The agent creates a new OpenCode session via
   `client.session.create()` with the title `"Hem: architecture overview"`.

3. **Prompt dispatch**: The prompt is sent via `promptAndWait()` using the
   `hem-arch` agent identifier. The agent writes `architecture.md` directly
   using the OpenCode edit tool — there is no return value to parse.

4. **Completion**: The pipeline discovers what was written by re-scanning the
   destination directory with `scanDocFiles()` after the agent completes.

### Prompt structure

The prompt instructs the LLM to:

- Synthesize operational questions from all exploration groups into a
  system-wide view
- Identify cross-cutting patterns (shared monitoring, common databases,
  error handling, auth)
- Generate a system topology Mermaid diagram (always) plus additional diagrams
  based on complexity signals
- Reference source files by path only (no verbatim code)
- Link to detail pages using relative paths

The document structure requested in the prompt follows this outline:

- `# {projectName} — Architecture Overview`
- What is {projectName}?
- Why does it exist?
- System Architecture (with Mermaid diagram)
- Data Flow (with diagram if applicable)
- Infrastructure
- Key Design Decisions
- Cross-Cutting Concerns
- Component Index (links to generated pages)

### Question filtering

The architecture agent intentionally filters exploration questions to only
include `architectural` and `operational` categories. This is by design:
conceptual and troubleshooting questions are better answered in the individual
feature documentation pages and [troubleshooting guides](../tsgs/), while the
architecture overview focuses on system-level structure and operational patterns
that span multiple components.

The filtering occurs in `formatAllFindings()` at
`src/agents/architecture-agent.ts:331-332`:

```
findings.questions.filter(q => q.category === "architectural" || q.category === "operational")
```

This means the architecture overview addresses questions like "How do components
communicate?" and "How do I monitor the system?" while deferring questions like
"What is X?" and "What happens when Y fails?" to the appropriate module pages
and TSGs.

## Prompt size and context limits

The prompt size is logged before sending (at `src/agents/architecture-agent.ts:77`):

```
[arch-agent] Prompt: 45,230 chars
```

For very large projects with many file groups and extensive exploration findings,
the prompt could approach or exceed the LLM's context window limit. The current
implementation does not truncate or summarize the prompt — it sends the full
content. If a project has dozens of file groups with extensive findings, the
prompt can grow to hundreds of thousands of characters.

**Mitigation strategies if this becomes an issue:**

- The model's context window is the primary constraint (varies by provider —
  typically 128K-200K tokens for modern models)
- The `allDocFiles` list only contains relative paths, not file contents — the
  agent reads files on demand via tools
- Exploration findings are the largest prompt component; reducing finding
  verbosity would be the most effective optimization
- Monitor the logged prompt size to detect when projects approach limits

## Error handling

The architecture agent runs inside a try/catch block in the pipeline
(`src/index.ts:521-553`). If it fails:

- **`AuthExpiredError`**: Re-thrown immediately, causing the entire pipeline to
  abort. This is the only fatal error class.
- **Any other error**: Logged as a warning and the pipeline continues. The
  documentation set will lack an `architecture.md` but all other pages remain
  intact.

The agent itself does **not** retry on failure. There is no retry logic in
`promptAndWait()` either — it fires the prompt once and waits for the session
to complete or time out.

See [Agent Failures and Fallback Handling](../tsgs/agent-failures-and-fallbacks.md)
for detailed troubleshooting.

## The `hem-arch` agent identifier

The `ArchitectureAgent` uses the `hem-arch` agent identifier when calling
`promptAndWait()`. This identifier maps to an OpenCode custom agent
configuration that grants the agent specific permissions — primarily the ability
to use the `edit` tool to write files in the destination directory. The `hem-arch`
agent is configured in the OpenCode server instance managed by the orchestrator,
with scoped edit and read permissions.

Both the `ArchitectureAgent` and the [IndexAgent](./index-agent.md) reuse this
same `hem-arch` agent identifier (see the IndexAgent documentation for why).

## Integration: OpenCode SDK session management

The agent interacts with the OpenCode SDK through the `SessionClient` interface
defined in `src/session.ts`. Key integration points:

| Operation | SDK method | Error handling |
|---|---|---|
| Create session | `client.session.create()` | Catches `AuthExpiredError`; throws on other failures |
| Send prompt | `promptAndWait()` | Uses `promptAsync` + `SessionTracker` polling |
| Monitor status | `SessionTracker.track()` | Returns `"timeout"` or `"done"` |

### Monitoring sessions

Sessions created by the architecture agent can be monitored through:

- **Verbose logging**: Pass a `verbose` callback to `run()` to receive status
  messages on stderr (session creation, prompt size, completion)
- **SessionTracker**: The centralized tracker polls all active sessions and
  reports status changes; it is shared across all pipeline stages

### Server connectivity failures

If the OpenCode server is unreachable during session creation, the
`client.session.create()` call throws immediately (no retry). The error
propagates to the pipeline's try/catch block, which logs a warning and continues
without `architecture.md`.

## Related documentation

- [Output & Navigation Overview](./overview.md)
- [Index Agent](./index-agent.md) — The next agent in the pipeline
- [Output Module](./output-module.md) — Scanning and TOC utilities
- [Session Utilities](../exploration-and-documentation/session-infrastructure.md) — Session infrastructure
- [Agent Failures and Fallback Handling](../tsgs/agent-failures-and-fallbacks.md)
